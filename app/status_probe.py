# Camera online check: a cheap TCP connect per camera, polled on a timer into status_cache.
# Serving the cached answer keeps viewers from waking idle go2rtc transcodes just to test reachability.

import re
import socket
import threading
import time

from camera_store import load_cameras
from go2rtc_source import build_source
from settings import STATUS_POLL_INTERVAL

_DEFAULT_PORTS = {"http": 80, "https": 443, "rtsp": 554, "rtsps": 322, "rtspx": 322}
_URL_RE = re.compile(
    r"([a-z][a-z0-9+.-]*)://(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/\s#?]+)(?::(\d+))?", re.I
)

status_cache = {}


def probe_target(cam):
    t = cam.get("type")
    f = cam.get("fields") or {}
    try:
        if t == "prusa_buddy":
            return f["ip"].strip(), 554
        if t in ("bambu_x1", "bambu_p1"):
            return f["ip"].strip(), 322
        src = build_source(cam)
    except (KeyError, ValueError):
        return None
    m = _URL_RE.search(src)
    if not m:
        return None
    scheme, host, port = m.groups()
    port = int(port) if port else _DEFAULT_PORTS.get(scheme.lower())
    return (host.strip("[]"), port) if port else None


def tcp_up(target, timeout=2.0):
    try:
        with socket.create_connection(target, timeout=timeout):
            return True
    except OSError:
        return False


def probe_all(cams):
    results = {}
    threads = []
    for cam in cams:
        target = probe_target(cam)
        if target is None:
            results[cam["id"]] = None
            continue

        def run(cid=cam["id"], tgt=target):
            results[cid] = tcp_up(tgt)

        th = threading.Thread(target=run, daemon=True)
        th.start()
        threads.append(th)
    for th in threads:
        th.join(3)
    return results


def status_loop():
    while True:
        results = probe_all(load_cameras())
        status_cache.clear()
        status_cache.update(results)
        time.sleep(STATUS_POLL_INTERVAL)
