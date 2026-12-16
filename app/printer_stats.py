# Print-stats poller that reads each camera's printer API into stats_cache for the overlays.
# Providers share one fetch(cam, stats_config) interface keyed by the config's source.

import time

from camera_store import load_cameras
from printer_bambu import bambu_cleanup, fetch_bambu
from printer_klipper import fetch_klipper
from printer_prusa import fetch_prusa
from settings import STATS_POLL_INTERVAL

STATS_PROVIDERS = {"prusa": fetch_prusa, "bambu": fetch_bambu, "klipper": fetch_klipper}

stats_cache = {}


def stats_active(sc):
    if not (isinstance(sc, dict) and sc.get("source") in STATS_PROVIDERS):
        return False
    fields = sc.get("fields")
    return bool(
        sc.get("show_progress")
        or (isinstance(fields, list) and fields)
        or sc.get("show_eta") or sc.get("show_bed") or sc.get("show_chamber")
    )


def _read(cam, sc):
    try:
        reading = STATS_PROVIDERS[sc["source"]](cam, sc)
    except Exception:
        reading = {"error": True}
    reading["ts"] = time.time()
    return reading


def poll_once():
    keep_bambu = set()
    for cam in load_cameras():
        sc = cam.get("stats")
        if not stats_active(sc):
            stats_cache.pop(cam["id"], None)
            continue
        if sc.get("source") == "bambu":
            keep_bambu.add(cam["id"])
        stats_cache[cam["id"]] = _read(cam, sc)
    bambu_cleanup(keep_bambu)


def stats_loop():
    while True:
        poll_once()
        time.sleep(STATS_POLL_INTERVAL)
