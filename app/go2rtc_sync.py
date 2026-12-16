# Pipeline stage that mirrors the stored camera list into go2rtc's streams.
# Each camera gets its base stream plus whichever companion transcodes its profile asks for.

import time

import requests

from camera_store import load_cameras
from go2rtc_api import delete_stream, go2rtc_up, put_stream
from go2rtc_source import build_source
from stream_profile import (
    H264_TYPES,
    all_stream_names,
    h264_stream_name,
    lo_stream_name,
    mjpeg_stream_name,
    norm_transcode,
    transcoded_ip,
    wants_lo,
)


def _sync_mjpeg(cam):
    if cam.get("type") in H264_TYPES:
        put_stream(mjpeg_stream_name(cam["id"]), f"ffmpeg:{cam['id']}#video=mjpeg")


def _sync_h264(cam, src):
    if not transcoded_ip(cam):
        delete_stream(h264_stream_name(cam["id"]))
        return
    src_h264 = f"ffmpeg:{src}#input=mjpeg_wallclock#video=h264"
    if norm_transcode(cam.get("transcode")) == "720":
        src_h264 += "#width=1280"
    put_stream(h264_stream_name(cam["id"]), src_h264)


def _sync_lo(cam, src):
    if not wants_lo(cam):
        delete_stream(lo_stream_name(cam["id"]))
        return
    lo_in = f"{src}#input=mjpeg_wallclock" if transcoded_ip(cam) else cam["id"]
    put_stream(lo_stream_name(cam["id"]), f"ffmpeg:{lo_in}#video=h264#width=854#height=480")


def register(cam):
    src = build_source(cam)
    try:
        put_stream(cam["id"], src)
        _sync_mjpeg(cam)
        _sync_h264(cam, src)
        _sync_lo(cam, src)
        return True
    except requests.RequestException:
        return False


def unregister(cam_id):
    for name in all_stream_names(cam_id):
        delete_stream(name)


def sync_all(on_synced=None, retries=30, delay=2):
    cams = load_cameras()
    for _ in range(retries):
        ok = all(register(c) for c in cams) if cams else go2rtc_up()
        if ok:
            if on_synced:
                on_synced()
            return
        time.sleep(delay)
