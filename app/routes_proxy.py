# Fallback reverse proxy from /proxy/* to go2rtc for running the app without nginx.
# In the shipped stack nginx serves these paths directly, so no video normally crosses Python.

import requests
from flask import Blueprint, Response, abort, request, stream_with_context

from camera_store import camera_type
from settings import GO2RTC_URL
from stream_profile import H264_TYPES, mjpeg_stream_name

bp = Blueprint("proxy", __name__)


def _relay_stream(endpoint, src, timeout, default_ctype):
    try:
        upstream = requests.get(
            f"{GO2RTC_URL}/api/{endpoint}", params={"src": src}, stream=True, timeout=timeout
        )
    except requests.RequestException:
        abort(502)
    ctype = upstream.headers.get("Content-Type", default_ctype)

    def generate():
        try:
            for chunk in upstream.iter_content(chunk_size=65536):
                yield chunk
        finally:
            upstream.close()

    return Response(stream_with_context(generate()), content_type=ctype)


@bp.route("/proxy/stream.mjpeg")
def proxy_mjpeg():
    src = request.args.get("src", "")
    stream = mjpeg_stream_name(src) if camera_type(src) in H264_TYPES else src
    return _relay_stream("stream.mjpeg", stream, 10, "multipart/x-mixed-replace")


@bp.route("/proxy/stream.mp4")
def proxy_mp4():
    return _relay_stream("stream.mp4", request.args.get("src", ""), 15, "video/mp4")


@bp.route("/proxy/frame.jpeg")
def proxy_frame():
    src = request.args.get("src", "")
    try:
        upstream = requests.get(f"{GO2RTC_URL}/api/frame.jpeg", params={"src": src}, timeout=8)
    except requests.RequestException:
        abort(502)
    return Response(upstream.content, content_type="image/jpeg", status=upstream.status_code)


@bp.route("/proxy/webrtc", methods=["POST"])
def proxy_webrtc():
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
    return Response(
        upstream.content,
        content_type=upstream.headers.get("Content-Type", "application/json"),
    )
