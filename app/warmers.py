# Keep-warm consumers that hold a camera's go2rtc transcode open for instant switching.
# reconcile_warmers starts or stops one thread per camera to match its keep_warm flag.

import threading

import requests

import status_probe
from camera_store import load_cameras
from settings import GO2RTC_URL
from stream_profile import H264_TYPES, h264_stream_name, mjpeg_stream_name, transcoded_ip

_warmers = {}
_warm_lock = threading.Lock()


def warm_target(cam):
    if cam.get("type") in H264_TYPES:
        return "stream.mjpeg", mjpeg_stream_name(cam["id"])
    if transcoded_ip(cam):
        return "stream.mp4", h264_stream_name(cam["id"])
    return None


def _hold_stream(endpoint, stream, stop):
    try:
        resp = requests.get(
            f"{GO2RTC_URL}/api/{endpoint}",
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


def _warm_loop(endpoint, stream, stop):
    cam_id = stream.rsplit("_", 1)[0]
    while not stop.is_set():
        if status_probe.status_cache.get(cam_id) is False:
            stop.wait(10)
            continue
        _hold_stream(endpoint, stream, stop)
        stop.wait(2)


def _wanted(cam):
    return warm_target(cam) if cam and cam.get("keep_warm") else None


def _stop_stale(cams):
    for cam_id in list(_warmers):
        want = _wanted(cams.get(cam_id))
        if not want or want[1] != _warmers[cam_id][1]:
            _warmers.pop(cam_id)[0].set()


def _start_missing(cams):
    for cam in cams.values():
        want = _wanted(cam)
        if want and cam["id"] not in _warmers:
            stop = threading.Event()
            _warmers[cam["id"]] = (stop, want[1])
            threading.Thread(
                target=_warm_loop, args=(want[0], want[1], stop), daemon=True
            ).start()


def reconcile_warmers():
    cams = {c["id"]: c for c in load_cameras()}
    with _warm_lock:
        _stop_stale(cams)
        _start_missing(cams)
