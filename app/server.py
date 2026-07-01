"""PiScope backend.

Responsibilities:
  * Serve the viewer + admin UI.
  * Own the camera list (persisted to /data/cameras.json) as the source of truth.
  * Translate each camera into a go2rtc source string and register it with the
    go2rtc feed engine over its internal API.
  * Reverse-proxy go2rtc's MJPEG / frame / WebRTC endpoints so the browser only
    ever talks to this one appliance IP — go2rtc itself stays off the LAN.
"""

import json
import os
import re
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
DISPLAY_DEFAULTS = {"auto_advance": False, "interval": 10, "grid": False}

# Camera types whose streams arrive as H264. go2rtc's /api/stream.mjpeg can't
# serve raw H264 (it needs a JPEG codec), so for these types `register` adds a
# companion `{id}_mjpeg` ffmpeg transcode and the proxy serves that instead.
H264_TYPES = {"bambu_x1", "bambu_p1", "prusa_buddy", "rtsp", "custom"}

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
app = Flask(__name__, static_folder=None)

_lock = threading.Lock()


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
        return f["url"].strip()

    if t == "rtsp":
        # Plain RTSP or RTSPS. Creds can be embedded in the URL.
        return f["url"].strip()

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
        code = f["access_code"].strip()
        return f"rtspx://bblp:{code}@{ip}:322/streaming/live/1"

    if t == "custom":
        # Power users: any valid go2rtc source (rtsp://, ffmpeg:, exec:, ...).
        return f["source"].strip()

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
    key = (sc.get("api_key") or "").strip()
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
                r = ent["reading"]
                if "mc_percent" in p:
                    r["progress"] = p["mc_percent"]
                if "mc_remaining_time" in p:
                    rt = p["mc_remaining_time"]
                    r["time_left"] = rt * 60 if rt is not None else None  # min -> s
                if "gcode_state" in p:
                    r["state"] = p["gcode_state"]
                if "bed_temper" in p:
                    r["bed_temp"] = p["bed_temper"]
                if "chamber_temper" in p:
                    r["chamber_temp"] = p["chamber_temper"]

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
    code = (sc.get("access_code") or fields.get("access_code") or "").strip()
    if not host or not code:
        return {"error": True}
    ent = _bambu_ensure(cam["id"], host, code)
    reading = (ent or {}).get("reading") or {}
    if not reading:
        return {"error": True}  # connected but no report received yet
    printing = reading.get("state") in ("RUNNING", "PAUSE")
    return {
        "progress": reading.get("progress") if printing else None,
        "time_left": reading.get("time_left") if printing else None,
        "state": reading.get("state"),
        "bed_temp": reading.get("bed_temp"),
        "chamber_temp": reading.get("chamber_temp"),
    }


def fetch_klipper(cam, sc):
    """Read Moonraker /printer/objects/query -> progress (%), time_left (s), state."""
    host = (sc.get("host") or cam.get("fields", {}).get("ip") or "").strip()
    if not host:
        return {"error": True}
    if ":" not in host:
        host = f"{host}:7125"          # Moonraker's default port
    key = (sc.get("api_key") or "").strip()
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
    return jsonify(load_cameras())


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
    return jsonify(cam), 201


@app.route("/api/cameras/<cam_id>", methods=["PUT"])
def edit_camera(cam_id):
    body = request.get_json(force=True)
    with _lock:
        cams = load_cameras()
        for cam in cams:
            if cam["id"] == cam_id:
                cam["name"] = (body.get("name") or cam["name"]).strip()
                cam["type"] = body.get("type", cam["type"])
                cam["fields"] = body.get("fields", cam["fields"])
                if "keep_warm" in body:
                    cam["keep_warm"] = bool(body["keep_warm"])
                if "remote_quality" in body:
                    cam["remote_quality"] = (
                        "low" if body["remote_quality"] == "low" else "full"
                    )
                if "show_badge" in body:
                    cam["show_badge"] = bool(body["show_badge"])
                if isinstance(body.get("stats"), dict):
                    cam["stats"] = body["stats"]
                try:
                    build_source(cam)
                except (KeyError, ValueError) as exc:
                    abort(400, f"invalid camera definition: {exc}")
                save_cameras(cams)
                register(cam)
                reconcile_warmers()
                return jsonify(cam)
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
    return jsonify(reordered)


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
    threading.Thread(target=sync_all, daemon=True).start()
    threading.Thread(target=_stats_loop, daemon=True).start()
    app.run(host="0.0.0.0", port=APP_PORT, threaded=True)
