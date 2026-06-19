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
import threading
import time
import uuid

import requests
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
WEBRTC_ENABLED = os.environ.get("WEBRTC_ENABLED", "false").lower() == "true"
DATA_DIR = os.environ.get("DATA_DIR", "/data")
STORE = os.path.join(DATA_DIR, "cameras.json")

# Camera types whose streams arrive as H264. go2rtc can snapshot these via
# /api/frame.jpeg but cannot serve them via /api/stream.mjpeg (requires JPEG
# codec). The proxy polls frame.jpeg for these types instead.
H264_TYPES = {"bambu_x1", "bambu_p1", "rtsp", "custom"}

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
def register(cam):
    src = build_source(cam)
    try:
        # Delete first so a changed source URL fully replaces the old one.
        requests.delete(f"{GO2RTC_URL}/api/streams", params={"src": cam["id"]}, timeout=5)
        requests.put(
            f"{GO2RTC_URL}/api/streams",
            params={"name": cam["id"], "src": src},
            timeout=5,
        )
        return True
    except requests.RequestException:
        return False


def unregister(cam_id):
    try:
        requests.delete(
            f"{GO2RTC_URL}/api/streams", params={"src": cam_id}, timeout=5
        )
    except requests.RequestException:
        pass


def sync_all(retries=30, delay=2):
    """Push every stored camera into go2rtc, retrying until it's reachable."""
    cams = load_cameras()
    for _ in range(retries):
        ok = all(register(c) for c in cams) if cams else _go2rtc_up()
        if ok:
            return
        time.sleep(delay)


def _go2rtc_up():
    try:
        requests.get(f"{GO2RTC_URL}/api/streams", timeout=3)
        return True
    except requests.RequestException:
        return False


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


@app.route("/api/config")
def config():
    return jsonify({"webrtc_enabled": WEBRTC_ENABLED})


# --------------------------------------------------------------------------- #
# Camera CRUD
# --------------------------------------------------------------------------- #
@app.route("/api/cameras", methods=["GET"])
def list_cameras():
    return jsonify(load_cameras())


@app.route("/api/cameras", methods=["POST"])
def add_camera():
    body = request.get_json(force=True)
    name = (body.get("name") or "").strip()
    ctype = body.get("type")
    fields = body.get("fields", {})
    if not name or not ctype:
        abort(400, "name and type are required")

    cam = {"id": slugify(name), "name": name, "type": ctype, "fields": fields}
    try:
        build_source(cam)  # validate before saving
    except (KeyError, ValueError) as exc:
        abort(400, f"invalid camera definition: {exc}")

    with _lock:
        cams = load_cameras()
        cams.append(cam)
        save_cameras(cams)
    register(cam)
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
                try:
                    build_source(cam)
                except (KeyError, ValueError) as exc:
                    abort(400, f"invalid camera definition: {exc}")
                save_cameras(cams)
                register(cam)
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

    if _camera_type(src) in H264_TYPES:
        # H264 cameras: go2rtc's stream.mjpeg endpoint requires JPEG codec.
        # Poll frame.jpeg instead and assemble a multipart stream ourselves.
        def generate_polled():
            while True:
                try:
                    r = requests.get(
                        f"{GO2RTC_URL}/api/frame.jpeg",
                        params={"src": src},
                        timeout=5,
                    )
                    if r.status_code == 200:
                        frame = r.content
                        yield (
                            b"--frame\r\nContent-Type: image/jpeg\r\n"
                            + f"Content-Length: {len(frame)}\r\n\r\n".encode()
                        )
                        yield frame
                        yield b"\r\n"
                except Exception:
                    pass
                time.sleep(0.1)  # ~10 fps

        return Response(
            stream_with_context(generate_polled()),
            content_type="multipart/x-mixed-replace;boundary=frame",
        )

    upstream = requests.get(
        f"{GO2RTC_URL}/api/stream.mjpeg", params={"src": src}, stream=True, timeout=10
    )
    ctype = upstream.headers.get("Content-Type", "multipart/x-mixed-replace")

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
    app.run(host="0.0.0.0", port=APP_PORT, threaded=True)
