"""PiScope backend.

Responsibilities:
  * Serve the viewer + admin UI.
  * Own the camera list (persisted to /data/cameras.json) as the source of truth.
  * Translate each camera into a go2rtc source string and register it with the
    go2rtc feed engine over its internal API.
  * Reverse-proxy go2rtc's MJPEG / frame / WebRTC endpoints so the browser only
    ever talks to this one appliance IP — go2rtc itself stays off the LAN.
"""

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import ssl
import threading
import time
import uuid

try:
    import paho.mqtt.client as mqtt
except Exception:  # pragma: no cover - Bambu stats degrade gracefully if missing
    mqtt = None

try:
    import qrcode
except Exception:  # pragma: no cover - QR endpoint degrades if missing
    qrcode = None

try:
    from cryptography.fernet import Fernet
except Exception:  # pragma: no cover - secrets stay plaintext if missing
    Fernet = None

import requests

try:  # PrusaLink often serves the API over self-signed HTTPS; quiet the warning
    requests.packages.urllib3.disable_warnings()
except Exception:
    pass

from flask import (
    Flask,
    Response,
    abort,
    jsonify,
    request,
    send_from_directory,
    stream_with_context,
)

GO2RTC_URL = os.environ.get("GO2RTC_URL", "http://piscope-go2rtc:1984").rstrip("/")
APP_PORT = int(os.environ.get("APP_PORT", "80"))
# WebRTC is only usable when go2rtc has a reachable ICE candidate to advertise,
# which on this appliance is the Pi's Tailscale IP (start.sh injects it). So the
# feature is "on" only when both the flag is set AND a tailnet IP is present.
TAILSCALE_IP = os.environ.get("TAILSCALE_IP", "").strip()
WEBRTC_ENABLED = (
    os.environ.get("WEBRTC_ENABLED", "false").lower() == "true" and bool(TAILSCALE_IP)
)
DATA_DIR = os.environ.get("DATA_DIR", "/data")
STORE = os.path.join(DATA_DIR, "cameras.json")
REMOTE_STORE = os.path.join(DATA_DIR, "remote.json")
DISPLAY_STORE = os.path.join(DATA_DIR, "display.json")
AUTH_STORE = os.path.join(DATA_DIR, "auth.json")
KEY_FILE = os.path.join(DATA_DIR, ".secret_key")
DISPLAY_DEFAULTS = {"auto_advance": False, "interval": 10, "grid": False}

# Camera types whose streams arrive as H264. go2rtc's /api/stream.mjpeg can't
# serve raw H264 (it needs a JPEG codec), so for these types `register` adds a
# companion `{id}_mjpeg` ffmpeg transcode and the proxy serves that instead.
H264_TYPES = {"bambu_x1", "bambu_p1", "prusa_buddy", "rtsp", "custom"}

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
app = Flask(__name__, static_folder=None)

_lock = threading.Lock()


# --------------------------------------------------------------------------- #
# Secrets at rest. A random master key is generated on first boot and kept in
# /data (0600). Credential fields in cameras.json are stored Fernet-encrypted
# as "enc:<token>" and decrypted only at the point of use — API responses give
# them back redacted, never in the clear.
# --------------------------------------------------------------------------- #
ENC_PREFIX = "enc:"
CRED_MASK = "•••••"

_master = None


def master_key():
    global _master
    if _master is None:
        try:
            with open(KEY_FILE, "rb") as fh:
                _master = fh.read()
        except FileNotFoundError:
            _master = secrets.token_bytes(32)
            os.makedirs(DATA_DIR, exist_ok=True)
            fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(_master)
    return _master


def _fernet():
    if Fernet is None:
        return None
    return Fernet(base64.urlsafe_b64encode(master_key()))


def enc_secret(value):
    """Encrypt a credential string for storage (idempotent; '' passes through)."""
    f = _fernet()
    if not value or not isinstance(value, str) or value.startswith(ENC_PREFIX) or f is None:
        return value
    return ENC_PREFIX + f.encrypt(value.encode()).decode()


def dec_secret(value):
    """Decrypt a stored credential; plaintext (pre-migration) passes through."""
    if not (isinstance(value, str) and value.startswith(ENC_PREFIX)):
        return value
    f = _fernet()
    if f is None:
        return ""
    try:
        return f.decrypt(value[len(ENC_PREFIX):].encode()).decode()
    except Exception:
        return ""


def _url_has_creds(url):
    return bool(re.search(r"://[^/@\s]+:[^/@\s]+@", url or ""))


def _mask_url_creds(url):
    """rtsp://user:secret@host -> rtsp://user:•••••@host for API responses."""
    return re.sub(r"(://[^:/@\s]+:)[^@/\s]+(@)", r"\g<1>" + CRED_MASK + r"\g<2>", url or "")


def encrypt_cam(cam):
    """Encrypt credential values in place before persisting."""
    f = cam.get("fields") or {}
    if f.get("access_code"):
        f["access_code"] = enc_secret(f["access_code"])
    for k in ("url", "source"):
        if f.get(k) and _url_has_creds(dec_secret(f[k])):
            f[k] = enc_secret(f[k])
    sc = cam.get("stats") or {}
    for k in ("api_key", "access_code"):
        if sc.get(k):
            sc[k] = enc_secret(sc[k])
    return cam


def redact_cam(cam):
    """Deep-copied public view: secrets blanked (+ *_set flags), URL passwords masked."""
    out = json.loads(json.dumps(cam))
    f = out.get("fields") or {}
    if f.get("access_code"):
        f["access_code"] = ""
        f["access_code_set"] = True
    for k in ("url", "source"):
        if f.get(k):
            f[k] = _mask_url_creds(dec_secret(f[k]))
    sc = out.get("stats") or {}
    for k in ("api_key", "access_code"):
        if sc.get(k):
            sc[k] = ""
            sc[k + "_set"] = True
    return out


def _merge_secret(new_map, old_map, key):
    """An edit that leaves a credential blank keeps the stored one."""
    if not (new_map.get(key) or "").strip() and old_map.get(key):
        new_map[key] = old_map[key]


def _merge_url(new_map, old_map, key):
    """Keep the stored URL when the client sends back its masked form unchanged."""
    new_val = (new_map.get(key) or "").strip()
    if not new_val or CRED_MASK not in new_val:
        return
    if new_val == _mask_url_creds(dec_secret(old_map.get(key) or "")):
        new_map[key] = old_map.get(key)
    else:
        abort(400, "the URL still contains the hidden-password placeholder — "
                   "retype the full URL, including the password")


# --------------------------------------------------------------------------- #
# Persistence
# --------------------------------------------------------------------------- #
def load_cameras():
    try:
        with open(STORE, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save_cameras(cams):
    for cam in cams:
        encrypt_cam(cam)
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = STORE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cams, fh, indent=2)
    os.replace(tmp, STORE)


def slugify(name):
    base = re.sub(r"[^a-zA-Z0-9_-]+", "_", name).strip("_").lower() or "cam"
    return f"{base}_{uuid.uuid4().hex[:6]}"


def _camera_type(cam_id):
    for cam in load_cameras():
        if cam["id"] == cam_id:
            return cam.get("type")
    return None


# --------------------------------------------------------------------------- #
# Camera type -> go2rtc source string
# --------------------------------------------------------------------------- #
def build_source(cam):
    """Return the go2rtc 'src' string for a camera definition."""
    t = cam.get("type")
    f = cam.get("fields", {})

    if t == "ip":
        # Any HTTP MJPEG / snapshot / FLV URL the camera exposes.
        return dec_secret(f["url"]).strip()

    if t == "rtsp":
        # Plain RTSP or RTSPS. Creds can be embedded in the URL.
        return dec_secret(f["url"]).strip()

    if t == "prusa_buddy":
        # Prusa Buddy on-board camera (Core One, XL, MK4, MINI): an
        # unauthenticated H264 RTSP stream at rtsp://<buddy-cam-ip>/live. The
        # camera has its own IP, separate from the printer/PrusaLink IP.
        ip = f["ip"].strip()
        return f"rtsp://{ip}/live"

    if t in ("bambu_x1", "bambu_p1"):
        # All Bambu models: RTSP-over-TLS on :322 via go2rtc's rtspx scheme.
        # P-series requires LAN Mode + LAN Liveview (Developer Mode on newer firmware).
        ip = f["ip"].strip()
        code = dec_secret(f["access_code"]).strip()
        return f"rtspx://bblp:{code}@{ip}:322/streaming/live/1"

    if t == "custom":
        # Power users: any valid go2rtc source (rtsp://, ffmpeg:, exec:, ...).
        return dec_secret(f["source"]).strip()

    raise ValueError(f"unknown camera type: {t}")


# --------------------------------------------------------------------------- #
# go2rtc sync
# --------------------------------------------------------------------------- #
def mjpeg_stream_name(cam_id):
    """go2rtc stream that serves cam_id as MJPEG (transcode for H264 sources)."""
    return f"{cam_id}_mjpeg"


def lo_stream_name(cam_id):
    """go2rtc stream that serves cam_id downscaled to ~480p H264 for remote use."""
    return f"{cam_id}_lo"


def _wants_lo(cam):
    """A downscaled remote stream is built only for opted-in H264 cameras."""
    return cam.get("remote_quality") == "low" and cam.get("type") in H264_TYPES


def register(cam):
    src = build_source(cam)
    try:
        # PUT replaces the producer for an existing name, so a changed
        # source URL fully overwrites the old one — no delete needed.
        requests.put(
            f"{GO2RTC_URL}/api/streams",
            params={"name": cam["id"], "src": src},
            timeout=5,
        )
        if cam.get("type") in H264_TYPES:
            # H264 sources expose no MJPEG track. Add a self-referencing
            # ffmpeg transcode stream that go2rtc serves at full framerate.
            # (go2rtc returns a cosmetic 400 on the '#' fragment but still
            # creates the stream, so the response status is ignored here.)
            requests.put(
                f"{GO2RTC_URL}/api/streams",
                params={
                    "name": mjpeg_stream_name(cam["id"]),
                    "src": f"ffmpeg:{cam['id']}#video=mjpeg",
                },
                timeout=5,
            )
        if _wants_lo(cam):
            # Downscaled ~480p H264 for remote (cellular) viewing — fewer bytes so
            # the DERP-relayed tailnet path can actually carry it. Re-encodes the
            # source, so it costs CPU only while a remote viewer is watching it.
            requests.put(
                f"{GO2RTC_URL}/api/streams",
                params={
                    "name": lo_stream_name(cam["id"]),
                    "src": f"ffmpeg:{cam['id']}#video=h264#width=854#height=480",
                },
                timeout=5,
            )
        else:
            # Quality was turned back to full — drop any stale low stream.
            try:
                requests.delete(
                    f"{GO2RTC_URL}/api/streams",
                    params={"src": lo_stream_name(cam["id"])},
                    timeout=5,
                )
            except requests.RequestException:
                pass
        return True
    except requests.RequestException:
        return False


def unregister(cam_id):
    for name in (cam_id, mjpeg_stream_name(cam_id), lo_stream_name(cam_id)):
        try:
            requests.delete(f"{GO2RTC_URL}/api/streams", params={"src": name}, timeout=5)
        except requests.RequestException:
            pass


def sync_all(retries=30, delay=2):
    """Push every stored camera into go2rtc, retrying until it's reachable."""
    cams = load_cameras()
    for _ in range(retries):
        ok = all(register(c) for c in cams) if cams else _go2rtc_up()
        if ok:
            reconcile_warmers()
            return
        time.sleep(delay)


def _go2rtc_up():
    try:
        requests.get(f"{GO2RTC_URL}/api/streams", timeout=3)
        return True
    except requests.RequestException:
        return False


# --------------------------------------------------------------------------- #
# Keep-warm: hold a persistent consumer on a camera's MJPEG transcode so
# go2rtc never tears it down. Switching to that feed is then instant, at the
# cost of running its ffmpeg transcode continuously (~1 core per H264 cam).
# Opt-in per camera via the `keep_warm` flag; only meaningful for H264 types
# (ip cams are native MJPEG and already switch instantly).
# --------------------------------------------------------------------------- #
_warmers = {}  # cam_id -> threading.Event used to stop its warmer thread
_warm_lock = threading.Lock()


def _warm_loop(cam_id, stop):
    """Hold an open MJPEG consumer on the transcode, reconnecting if dropped."""
    stream = mjpeg_stream_name(cam_id)
    while not stop.is_set():
        try:
            resp = requests.get(
                f"{GO2RTC_URL}/api/stream.mjpeg",
                params={"src": stream},
                stream=True,
                timeout=10,
            )
            for _chunk in resp.iter_content(chunk_size=65536):
                if stop.is_set():
                    break
            resp.close()
        except requests.RequestException:
            pass
        stop.wait(2)  # brief backoff before reconnecting


def reconcile_warmers():
    """Start/stop warmer threads so they match each camera's keep_warm flag."""
    cams = {c["id"]: c for c in load_cameras()}
    with _warm_lock:
        # Stop warmers whose camera is gone or no longer wants to stay warm.
        for cam_id in list(_warmers):
            cam = cams.get(cam_id)
            if not (cam and cam.get("keep_warm") and cam.get("type") in H264_TYPES):
                _warmers.pop(cam_id).set()
        # Start warmers for cameras that opted in.
        for cam in cams.values():
            if (
                cam.get("keep_warm")
                and cam.get("type") in H264_TYPES
                and cam["id"] not in _warmers
            ):
                stop = threading.Event()
                _warmers[cam["id"]] = stop
                threading.Thread(
                    target=_warm_loop, args=(cam["id"], stop), daemon=True
                ).start()


# --------------------------------------------------------------------------- #
# Print stats: poll each camera's printer API (read-only) and cache the latest
# reading for the viewer overlays. Provider-based so Bambu (MQTT) and Klipper
# (Moonraker) can drop in later behind the same {progress, time_left, state}
# interface.
# --------------------------------------------------------------------------- #
STATS_POLL_INTERVAL = float(os.environ.get("STATS_POLL_INTERVAL", "5"))
_stats_cache = {}  # cam_id -> {progress, time_left, state, ts} | {error, ts}


def fetch_prusa(cam, sc):
    """Read PrusaLink /api/v1/status -> progress (%), time_left (s), state."""
    host = (sc.get("host") or cam.get("fields", {}).get("ip") or "").strip()
    key = dec_secret(sc.get("api_key") or "").strip()
    if not host:
        return {"error": True}
    headers = {"X-Api-Key": key} if key else {}
    for scheme in ("http", "https"):
        try:
            r = requests.get(
                f"{scheme}://{host}/api/v1/status",
                headers=headers, timeout=4, verify=False,
            )
        except requests.RequestException:
            continue
        if r.status_code == 200:
            data = r.json()
            job = data.get("job") or {}
            printer = data.get("printer") or {}
            reading = {
                "progress": job.get("progress"),
                "time_left": job.get("time_remaining"),
                "elapsed": job.get("time_printing"),
                "state": printer.get("state"),
                "bed_temp": printer.get("temp_bed"),
                "bed_target": printer.get("target_bed"),
                "nozzle_temp": printer.get("temp_nozzle"),
                "nozzle_target": printer.get("target_nozzle"),
                "z_height": printer.get("axis_z"),
                "flow": printer.get("flow"),
                "speed": printer.get("speed"),
                "fan_hotend": printer.get("fan_hotend"),
                "fan_print": printer.get("fan_print"),
                "chamber_temp": printer.get("temp_chamber"),
            }
            # Material only comes from the legacy OctoPrint-style endpoint.
            try:
                lr = requests.get(
                    f"{scheme}://{host}/api/printer",
                    headers=headers, timeout=4, verify=False,
                )
                if lr.status_code == 200:
                    mat = ((lr.json() or {}).get("telemetry") or {}).get("material")
                    if mat:
                        reading["material"] = mat
            except requests.RequestException:
                pass
            return reading
    return {"error": True}


# Bambu printers expose status only over MQTT (TLS, port 8883). We keep one
# persistent client per camera that tracks the latest report; fetch_bambu just
# reads the cached value. The serial is auto-discovered from the report topic
# (device/<serial>/report), then a full snapshot is requested via `pushall`.
_bambu = {}        # cam_id -> {client, host, code, serial, reading}
_bambu_lock = threading.Lock()


def _b_num(v):
    """Bambu reports many numbers as strings; coerce to float or None."""
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _b_fan(v):
    """Bambu fan speeds are a 0-15 PWM level (string); express as a percent."""
    n = _b_num(v)
    return round(n / 15 * 100) if n is not None else None


def _bambu_material(ams):
    """Filament type of the currently-loaded AMS tray (or external spool)."""
    if not isinstance(ams, dict):
        return None
    try:
        now = int(ams.get("tray_now"))
    except (TypeError, ValueError):
        return None
    if now in (254, 255):                       # external spool / nothing loaded
        vt = ams.get("vt_tray") or {}
        return (vt.get("tray_type") or "").strip() or None
    for unit in ams.get("ams") or []:
        try:
            base = int(unit.get("id")) * 4
        except (TypeError, ValueError):
            continue
        for tray in unit.get("tray") or []:
            try:
                if base + int(tray.get("id")) == now:
                    return (tray.get("tray_type") or "").strip() or None
            except (TypeError, ValueError):
                continue
    return None


def _bambu_merge(r, p):
    """Merge a Bambu `print` report (often a partial delta) into reading `r`."""
    if "mc_percent" in p:
        r["progress"] = p["mc_percent"]
    if "mc_remaining_time" in p:
        rt = p["mc_remaining_time"]
        r["time_left"] = rt * 60 if rt is not None else None  # min -> s
    if "gcode_state" in p:
        r["state"] = p["gcode_state"]
    if "layer_num" in p:
        r["layer_num"] = p["layer_num"]
    if "total_layer_num" in p:
        r["total_layer_num"] = p["total_layer_num"]
    if "bed_temper" in p:
        r["bed_temp"] = p["bed_temper"]
    if "bed_target_temper" in p:
        r["bed_target"] = p["bed_target_temper"]
    if "nozzle_temper" in p:
        r["nozzle_temp"] = p["nozzle_temper"]
    if "nozzle_target_temper" in p:
        r["nozzle_target"] = p["nozzle_target_temper"]
    if "chamber_temper" in p:
        r["chamber_temp"] = p["chamber_temper"]
    if "spd_mag" in p:
        r["speed"] = _b_num(p["spd_mag"])
    if "cooling_fan_speed" in p:
        r["fan_part"] = _b_fan(p["cooling_fan_speed"])
    if "big_fan1_speed" in p:
        r["fan_aux"] = _b_fan(p["big_fan1_speed"])
    if "big_fan2_speed" in p:
        r["fan_chamber"] = _b_fan(p["big_fan2_speed"])
    if "ams" in p:
        mat = _bambu_material(p["ams"])
        if mat:
            r["material"] = mat


def _bambu_stop(cam_id):
    """Tear down a camera's MQTT client. Caller must hold _bambu_lock."""
    ent = _bambu.pop(cam_id, None)
    if ent and ent.get("client"):
        try:
            ent["client"].disconnect()
            ent["client"].loop_stop()
        except Exception:
            pass


def _bambu_ensure(cam_id, host, code):
    """Start (once) a persistent MQTT client tracking this printer's status."""
    if mqtt is None:
        return None
    with _bambu_lock:
        ent = _bambu.get(cam_id)
        if ent and ent["host"] == host and ent["code"] == code:
            return ent
        if ent:  # host/access-code changed — replace the client
            _bambu_stop(cam_id)
        ent = {"host": host, "code": code, "serial": None, "reading": {}}

        def on_connect(client, userdata, flags, rc):
            client.subscribe("device/+/report")

        def on_message(client, userdata, msg):
            try:
                payload = json.loads(msg.payload.decode("utf-8", "ignore"))
            except Exception:
                return
            serial = msg.topic.split("/")[1] if "/" in msg.topic else None
            if serial and ent["serial"] != serial:
                ent["serial"] = serial
                try:  # ask for a full status snapshot
                    client.publish(
                        f"device/{serial}/request",
                        json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}),
                    )
                except Exception:
                    pass
            p = payload.get("print")
            if isinstance(p, dict):
                _bambu_merge(ent["reading"], p)

        client = mqtt.Client()
        client.username_pw_set("bblp", code)
        client.tls_set(cert_reqs=ssl.CERT_NONE)
        client.tls_insecure_set(True)
        client.on_connect = on_connect
        client.on_message = on_message
        try:
            client.connect_async(host, 8883, keepalive=60)
            client.loop_start()
        except Exception:
            return None
        ent["client"] = client
        _bambu[cam_id] = ent
        return ent


def _bambu_cleanup(keep):
    """Stop MQTT clients for cameras no longer using Bambu stats."""
    with _bambu_lock:
        for cam_id in list(_bambu):
            if cam_id not in keep:
                _bambu_stop(cam_id)


def fetch_bambu(cam, sc):
    """Latest Bambu MQTT report -> progress (%), time_left (s), state."""
    fields = cam.get("fields", {})
    host = (sc.get("host") or fields.get("ip") or "").strip()
    code = dec_secret(sc.get("access_code") or fields.get("access_code") or "").strip()
    if not host or not code:
        return {"error": True}
    ent = _bambu_ensure(cam["id"], host, code)
    reading = (ent or {}).get("reading") or {}
    if not reading:
        return {"error": True}  # connected but no report received yet
    printing = reading.get("state") in ("RUNNING", "PAUSE")
    layer = None
    if printing and reading.get("total_layer_num"):
        layer = f"{reading.get('layer_num', 0)} / {reading['total_layer_num']}"
    return {
        # progress-gated values only make sense during an active print
        "progress": reading.get("progress") if printing else None,
        "time_left": reading.get("time_left") if printing else None,
        "layer": layer,
        "state": reading.get("state"),
        # always-available telemetry while the printer is reachable
        "nozzle_temp": reading.get("nozzle_temp"),
        "nozzle_target": reading.get("nozzle_target"),
        "bed_temp": reading.get("bed_temp"),
        "bed_target": reading.get("bed_target"),
        "chamber_temp": reading.get("chamber_temp"),
        "speed": reading.get("speed"),
        "fan_part": reading.get("fan_part"),
        "fan_aux": reading.get("fan_aux"),
        "fan_chamber": reading.get("fan_chamber"),
        "material": reading.get("material"),
    }


def fetch_klipper(cam, sc):
    """Read Moonraker /printer/objects/query -> progress (%), time_left (s), state."""
    host = (sc.get("host") or cam.get("fields", {}).get("ip") or "").strip()
    if not host:
        return {"error": True}
    if ":" not in host:
        host = f"{host}:7125"          # Moonraker's default port
    key = dec_secret(sc.get("api_key") or "").strip()
    headers = {"X-Api-Key": key} if key else {}
    url = (f"http://{host}/printer/objects/query?print_stats&display_status"
           f"&virtual_sdcard&heater_bed&temperature_sensor%20chamber")
    try:
        r = requests.get(url, headers=headers, timeout=4)
    except requests.RequestException:
        return {"error": True}
    if r.status_code != 200:
        return {"error": True}
    status = ((r.json() or {}).get("result") or {}).get("status") or {}
    ps = status.get("print_stats") or {}
    progress = (status.get("display_status") or {}).get("progress")
    if progress is None:
        progress = (status.get("virtual_sdcard") or {}).get("progress")
    state = ps.get("state")            # printing | paused | complete | standby | error
    bed = (status.get("heater_bed") or {}).get("temperature")
    bed_temp = round(bed, 1) if bed is not None else None
    chamber = (status.get("temperature_sensor chamber") or {}).get("temperature")
    chamber_temp = round(chamber, 1) if chamber is not None else None
    active = state in ("printing", "paused")
    if not (active and progress is not None):
        return {"progress": None, "time_left": None, "state": state,
                "bed_temp": bed_temp, "chamber_temp": chamber_temp}
    # Moonraker has no native ETA; estimate from elapsed time and file progress.
    pd = ps.get("print_duration") or 0
    time_left = int(pd * (1 - progress) / progress) if progress > 0.01 else None
    return {"progress": round(progress * 100, 1), "time_left": time_left,
            "state": state, "bed_temp": bed_temp, "chamber_temp": chamber_temp}


STATS_PROVIDERS = {"prusa": fetch_prusa, "bambu": fetch_bambu, "klipper": fetch_klipper}


def stats_active(sc):
    """True if this camera's stats config should be polled."""
    if not (isinstance(sc, dict) and sc.get("source") in STATS_PROVIDERS):
        return False
    fields = sc.get("fields")
    return bool(
        sc.get("show_progress")
        or (isinstance(fields, list) and fields)
        # legacy boolean shape, still honoured until the camera is re-saved
        or sc.get("show_eta") or sc.get("show_bed") or sc.get("show_chamber")
    )


def _stats_loop():
    while True:
        keep_bambu = set()
        for cam in load_cameras():
            sc = cam.get("stats")
            if not stats_active(sc):
                _stats_cache.pop(cam["id"], None)
                continue
            if sc.get("source") == "bambu":
                keep_bambu.add(cam["id"])
            try:
                reading = STATS_PROVIDERS[sc["source"]](cam, sc)
            except Exception:
                reading = {"error": True}
            reading["ts"] = time.time()
            _stats_cache[cam["id"]] = reading
        _bambu_cleanup(keep_bambu)
        time.sleep(STATS_POLL_INTERVAL)


# --------------------------------------------------------------------------- #
# Authentication (optional). A single console password, stored as a salted
# scrypt hash in /data/auth.json — enabled from the Security tab or the
# first-run prompt. Sessions are HMAC-signed cookies (no server state); the
# signature includes a nonce that rotates whenever the password changes, so a
# change or disable signs every device out.
# --------------------------------------------------------------------------- #
SESSION_COOKIE = "piscope_auth"
SESSION_TTL = 30 * 24 * 3600  # 30 days

_login_fails = {}  # ip -> (count, last_ts) for login backoff


def _load_auth():
    try:
        with open(AUTH_STORE, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _save_auth(data):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = AUTH_STORE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    os.replace(tmp, AUTH_STORE)


def _hash_password(pw):
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(pw.encode(), salt=salt, n=16384, r=8, p=1, dklen=32)
    return {"kdf": "scrypt", "salt": salt.hex(), "hash": digest.hex(),
            "n": 16384, "r": 8, "p": 1}


def _check_password(pw, rec):
    try:
        digest = hashlib.scrypt(
            pw.encode(), salt=bytes.fromhex(rec["salt"]),
            n=rec.get("n", 16384), r=rec.get("r", 8), p=rec.get("p", 1), dklen=32,
        )
        return hmac.compare_digest(digest.hex(), rec["hash"])
    except (KeyError, TypeError, ValueError):
        return False


def auth_enabled():
    a = _load_auth()
    return bool(a.get("enabled") and a.get("password"))


def _sign_session(exp, gen):
    key = hashlib.sha256(master_key() + b"piscope-session").digest()
    return hmac.new(key, f"{exp}:{gen}".encode(), hashlib.sha256).hexdigest()


def _issue_session():
    exp = int(time.time()) + SESSION_TTL
    gen = _load_auth().get("gen", "")
    return f"{exp}.{_sign_session(exp, gen)}"


def _session_ok(token):
    try:
        exp, sig = token.split(".", 1)
        gen = _load_auth().get("gen", "")
        return hmac.compare_digest(sig, _sign_session(int(exp), gen)) and int(exp) > time.time()
    except (AttributeError, ValueError):
        return False


def _request_authed():
    return _session_ok(request.cookies.get(SESSION_COOKIE, ""))


def _set_session_cookie(resp):
    resp.set_cookie(
        SESSION_COOKIE, _issue_session(),
        max_age=SESSION_TTL, httponly=True, samesite="Lax", path="/",
    )


# Paths that stay reachable while locked: the app shells (no data in them, and
# the PWA needs them cacheable), static assets, and the auth API itself. All
# data — /api/* and every /proxy/* stream — requires a session.
AUTH_PUBLIC = {"/", "/admin", "/remote", "/display", "/sw.js", "/manifest.webmanifest"}


@app.before_request
def auth_gate():
    if not auth_enabled():
        return None
    p = request.path
    if p in AUTH_PUBLIC or p.startswith("/static/") or p.startswith("/api/auth/"):
        return None
    if _request_authed():
        return None
    return jsonify({"error": "auth_required"}), 401


@app.route("/api/auth/status")
def auth_status():
    a = _load_auth()
    enabled = bool(a.get("enabled") and a.get("password"))
    return jsonify({
        "enabled": enabled,
        "authed": (not enabled) or _request_authed(),
        # a set password counts as prompted even if the flag predates it
        "prompted": bool(a.get("prompted") or a.get("password")),
    })


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    if not auth_enabled():
        return jsonify({"ok": True})
    ip = request.remote_addr or "?"
    count, last = _login_fails.get(ip, (0, 0.0))
    if time.time() - last > 900:
        count = 0
    if count >= 3:  # backoff after repeated failures: 2s, 4s, 8s ... capped at 15s
        time.sleep(min(2 ** (count - 2), 15))
    pw = (request.get_json(force=True, silent=True) or {}).get("password") or ""
    if not _check_password(pw, _load_auth().get("password") or {}):
        _login_fails[ip] = (count + 1, time.time())
        return jsonify({"error": "bad_password"}), 401
    _login_fails.pop(ip, None)
    resp = jsonify({"ok": True})
    _set_session_cookie(resp)
    return resp


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    resp = jsonify({"ok": True})
    resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@app.route("/api/auth/config", methods=["POST"])
def auth_config():
    """Enable/disable protection or change the password (Security tab + first run)."""
    body = request.get_json(force=True, silent=True) or {}
    a = _load_auth()
    # Changing an existing setup needs a valid session or the current password.
    if auth_enabled() and not (
        _request_authed()
        or _check_password(body.get("current_password") or "", a.get("password") or {})
    ):
        return jsonify({"error": "auth_required"}), 401
    if body.get("enabled"):
        pw = body.get("password") or ""
        if pw:
            if len(pw) < 4:
                return jsonify({"error": "password_too_short"}), 400
            a["password"] = _hash_password(pw)
        if not a.get("password"):
            return jsonify({"error": "password_required"}), 400
        a["enabled"] = True
    else:
        a["enabled"] = False
    a["gen"] = secrets.token_hex(8)  # rotates -> every existing session is signed out
    a["prompted"] = True
    _save_auth(a)
    resp = jsonify({"enabled": a["enabled"]})
    if a["enabled"]:
        _set_session_cookie(resp)  # keep the device that set the password signed in
    return resp


@app.route("/api/auth/skip", methods=["POST"])
def auth_skip():
    """First-run prompt answered 'not now' — remember so it doesn't nag."""
    a = _load_auth()
    if not a.get("prompted"):
        a["prompted"] = True
        _save_auth(a)
    return jsonify({"ok": True})


# --------------------------------------------------------------------------- #
# UI + static
# --------------------------------------------------------------------------- #
@app.route("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.route("/admin")
def admin():
    return send_from_directory(STATIC_DIR, "admin.html")


@app.route("/static/<path:path>")
def static_files(path):
    return send_from_directory(STATIC_DIR, path)


# PWA: the service worker is served from the root so it can control the whole
# app (a worker under /static/ would only scope to /static/).
@app.route("/sw.js")
def service_worker():
    resp = send_from_directory(STATIC_DIR, "sw.js")
    resp.headers["Service-Worker-Allowed"] = "/"
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/manifest.webmanifest")
def manifest():
    return send_from_directory(
        STATIC_DIR, "manifest.webmanifest", mimetype="application/manifest+json"
    )


# --------------------------------------------------------------------------- #
# Remote access guide (Tailscale setup + the tailnet URL as a scannable QR)
# --------------------------------------------------------------------------- #
@app.route("/remote")
def remote_page():
    # Remote Access is now a tab in the unified Manage page; admin.js opens it
    # from the path. Kept as a route so existing bookmarks / QR links still work.
    return send_from_directory(STATIC_DIR, "admin.html")


def _load_remote():
    try:
        with open(REMOTE_STORE, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


@app.route("/api/remote", methods=["GET"])
def get_remote():
    return jsonify(_load_remote())


@app.route("/api/remote", methods=["POST"])
def set_remote():
    url = (request.get_json(force=True).get("url") or "").strip()
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = REMOTE_STORE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"url": url}, fh)
    os.replace(tmp, REMOTE_STORE)
    return jsonify({"url": url})


@app.route("/remote/qr.svg")
def remote_qr():
    data = request.args.get("data", "").strip()
    if not data or qrcode is None:
        abort(404)
    qr = qrcode.QRCode(border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(data)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    n = len(matrix)
    cells = "".join(
        f'<rect x="{x}" y="{y}" width="1" height="1"/>'
        for y, row in enumerate(matrix)
        for x, on in enumerate(row)
        if on
    )
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" '
        f'width="100%" height="100%" shape-rendering="crispEdges">'
        f'<rect width="{n}" height="{n}" fill="#ffffff"/>'
        f'<g fill="#111111">{cells}</g></svg>'
    )
    return Response(svg, mimetype="image/svg+xml")


@app.route("/api/config")
def config():
    return jsonify({"webrtc_enabled": WEBRTC_ENABLED})


# --------------------------------------------------------------------------- #
# Display preferences (console view options: auto-advance + grid)
# --------------------------------------------------------------------------- #
@app.route("/display")
def display_page():
    # Display is now a tab in the unified Manage page (admin.js opens it from the
    # path). Kept as a route so the old link / bookmark still lands on it.
    return send_from_directory(STATIC_DIR, "admin.html")


def _load_display():
    data = dict(DISPLAY_DEFAULTS)
    try:
        with open(DISPLAY_STORE, "r", encoding="utf-8") as fh:
            stored = json.load(fh)
        if isinstance(stored, dict):
            data.update(stored)
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    return data


@app.route("/api/display", methods=["GET"])
def get_display():
    return jsonify(_load_display())


@app.route("/api/display", methods=["POST"])
def set_display():
    body = request.get_json(force=True) or {}
    cur = _load_display()
    if "auto_advance" in body:
        cur["auto_advance"] = bool(body["auto_advance"])
    if "grid" in body:
        cur["grid"] = bool(body["grid"])
    if "interval" in body:
        try:
            cur["interval"] = max(5, min(60, int(body["interval"])))
        except (TypeError, ValueError):
            pass
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = DISPLAY_STORE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cur, fh)
    os.replace(tmp, DISPLAY_STORE)
    return jsonify(cur)


# --------------------------------------------------------------------------- #
# Camera CRUD
# --------------------------------------------------------------------------- #
@app.route("/api/cameras", methods=["GET"])
def list_cameras():
    return jsonify([redact_cam(c) for c in load_cameras()])


@app.route("/api/cameras/<cam_id>/stats", methods=["GET"])
def camera_stats(cam_id):
    """Latest cached printer reading for the viewer overlays ({} if none)."""
    return jsonify(_stats_cache.get(cam_id, {}))


@app.route("/api/cameras", methods=["POST"])
def add_camera():
    body = request.get_json(force=True)
    name = (body.get("name") or "").strip()
    ctype = body.get("type")
    fields = body.get("fields", {})
    if not name or not ctype:
        abort(400, "name and type are required")

    cam = {
        "id": slugify(name),
        "name": name,
        "type": ctype,
        "fields": fields,
        "keep_warm": bool(body.get("keep_warm", False)),
        "remote_quality": "low" if body.get("remote_quality") == "low" else "full",
        "show_badge": bool(body.get("show_badge", True)),
        "stats": body.get("stats") if isinstance(body.get("stats"), dict) else {},
    }
    try:
        build_source(cam)  # validate before saving
    except (KeyError, ValueError) as exc:
        abort(400, f"invalid camera definition: {exc}")

    with _lock:
        cams = load_cameras()
        cams.append(cam)
        save_cameras(cams)
    register(cam)
    reconcile_warmers()
    return jsonify(redact_cam(cam)), 201


@app.route("/api/cameras/<cam_id>", methods=["PUT"])
def edit_camera(cam_id):
    body = request.get_json(force=True)
    with _lock:
        cams = load_cameras()
        for cam in cams:
            if cam["id"] == cam_id:
                cam["name"] = (body.get("name") or cam["name"]).strip()
                cam["type"] = body.get("type", cam["type"])
                new_fields = body.get("fields", cam["fields"])
                if isinstance(new_fields, dict) and new_fields is not cam["fields"]:
                    # blank credential = keep the stored one; masked URL = unchanged
                    _merge_secret(new_fields, cam["fields"], "access_code")
                    for k in ("url", "source"):
                        _merge_url(new_fields, cam["fields"], k)
                cam["fields"] = new_fields
                if "keep_warm" in body:
                    cam["keep_warm"] = bool(body["keep_warm"])
                if "remote_quality" in body:
                    cam["remote_quality"] = (
                        "low" if body["remote_quality"] == "low" else "full"
                    )
                if "show_badge" in body:
                    cam["show_badge"] = bool(body["show_badge"])
                if isinstance(body.get("stats"), dict):
                    new_stats = body["stats"]
                    old_stats = cam.get("stats") or {}
                    _merge_secret(new_stats, old_stats, "api_key")
                    _merge_secret(new_stats, old_stats, "access_code")
                    cam["stats"] = new_stats
                try:
                    build_source(cam)
                except (KeyError, ValueError) as exc:
                    abort(400, f"invalid camera definition: {exc}")
                save_cameras(cams)
                register(cam)
                reconcile_warmers()
                return jsonify(redact_cam(cam))
    abort(404)


@app.route("/api/cameras/<cam_id>", methods=["DELETE"])
def delete_camera(cam_id):
    with _lock:
        cams = load_cameras()
        remaining = [c for c in cams if c["id"] != cam_id]
        if len(remaining) == len(cams):
            abort(404)
        save_cameras(remaining)
    unregister(cam_id)
    reconcile_warmers()
    return "", 204


@app.route("/api/cameras/reorder", methods=["POST"])
def reorder():
    order = request.get_json(force=True).get("order", [])
    with _lock:
        cams = load_cameras()
        index = {c["id"]: c for c in cams}
        reordered = [index[i] for i in order if i in index]
        # keep any not mentioned, appended at the end
        reordered += [c for c in cams if c["id"] not in order]
        save_cameras(reordered)
    return jsonify([redact_cam(c) for c in reordered])


# --------------------------------------------------------------------------- #
# Reverse proxy to go2rtc (keeps everything on the single appliance IP)
# --------------------------------------------------------------------------- #
@app.route("/proxy/stream.mjpeg")
def proxy_mjpeg():
    src = request.args.get("src", "")

    # H264 cameras have no MJPEG track — serve their transcode stream instead.
    # IP cameras (native MJPEG) stream straight from their base stream.
    stream = mjpeg_stream_name(src) if _camera_type(src) in H264_TYPES else src

    try:
        upstream = requests.get(
            f"{GO2RTC_URL}/api/stream.mjpeg", params={"src": stream}, stream=True, timeout=10
        )
    except requests.RequestException:
        abort(502)
    ctype = upstream.headers.get("Content-Type", "multipart/x-mixed-replace")

    def generate():
        try:
            for chunk in upstream.iter_content(chunk_size=8192):
                yield chunk
        finally:
            upstream.close()

    return Response(stream_with_context(generate()), content_type=ctype)


@app.route("/proxy/stream.mp4")
def proxy_mp4():
    """Fragmented-MP4 (H264) stream for the browser's Media Source player.

    go2rtc *remuxes* the camera's native H264 into fMP4 here — no transcode —
    so this carries ~5-10x less data than the MJPEG path and far lower latency
    over a remote link. Used for H264 sources; native-MJPEG cameras and browsers
    without MSE fall back to /proxy/stream.mjpeg on the client side. Same
    chunked-passthrough shape as the MJPEG proxy, keeping go2rtc on the internal
    network behind the single app port."""
    src = request.args.get("src", "")
    try:
        upstream = requests.get(
            f"{GO2RTC_URL}/api/stream.mp4", params={"src": src}, stream=True, timeout=15
        )
    except requests.RequestException:
        abort(502)
    ctype = upstream.headers.get("Content-Type", "video/mp4")

    def generate():
        try:
            for chunk in upstream.iter_content(chunk_size=8192):
                yield chunk
        finally:
            upstream.close()

    return Response(stream_with_context(generate()), content_type=ctype)


@app.route("/proxy/frame.jpeg")
def proxy_frame():
    src = request.args.get("src", "")
    try:
        upstream = requests.get(
            f"{GO2RTC_URL}/api/frame.jpeg", params={"src": src}, timeout=8
        )
    except requests.RequestException:
        abort(502)
    return Response(upstream.content, content_type="image/jpeg", status=upstream.status_code)


@app.route("/proxy/webrtc", methods=["POST"])
def proxy_webrtc():
    """SDP signaling passthrough for the optional low-latency mode."""
    src = request.args.get("src", "")
    try:
        upstream = requests.post(
            f"{GO2RTC_URL}/api/webrtc",
            params={"src": src},
            data=request.get_data(),
            headers={"Content-Type": request.headers.get("Content-Type", "application/json")},
            timeout=10,
        )
    except requests.RequestException:
        abort(502)
    return Response(upstream.content, content_type=upstream.headers.get("Content-Type", "application/json"))


if __name__ == "__main__":
    cams = load_cameras()
    if cams:
        save_cameras(cams)  # one-time migration: encrypts any plaintext credentials
    threading.Thread(target=sync_all, daemon=True).start()
    threading.Thread(target=_stats_loop, daemon=True).start()
    app.run(host="0.0.0.0", port=APP_PORT, threaded=True)
