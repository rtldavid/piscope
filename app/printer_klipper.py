# Klipper print-stats reader via Moonraker's object query API.
# Moonraker has no native ETA, so time left is estimated from elapsed time and file progress.

import requests

from secret_box import dec_secret

_QUERY = ("/printer/objects/query?print_stats&display_status"
          "&virtual_sdcard&heater_bed&temperature_sensor%20chamber")


def _round_temp(obj):
    t = (obj or {}).get("temperature")
    return round(t, 1) if t is not None else None


def _query_status(host, key):
    headers = {"X-Api-Key": key} if key else {}
    try:
        r = requests.get(f"http://{host}{_QUERY}", headers=headers, timeout=4)
    except requests.RequestException:
        return None
    if r.status_code != 200:
        return None
    return ((r.json() or {}).get("result") or {}).get("status") or {}


def _reading_from_status(status):
    ps = status.get("print_stats") or {}
    progress = (status.get("display_status") or {}).get("progress")
    if progress is None:
        progress = (status.get("virtual_sdcard") or {}).get("progress")
    state = ps.get("state")
    bed_temp = _round_temp(status.get("heater_bed"))
    chamber_temp = _round_temp(status.get("temperature_sensor chamber"))
    if not (state in ("printing", "paused") and progress is not None):
        return {"progress": None, "time_left": None, "state": state,
                "bed_temp": bed_temp, "chamber_temp": chamber_temp}
    pd = ps.get("print_duration") or 0
    time_left = int(pd * (1 - progress) / progress) if progress > 0.01 else None
    return {"progress": round(progress * 100, 1), "time_left": time_left,
            "state": state, "bed_temp": bed_temp, "chamber_temp": chamber_temp}


def fetch_klipper(cam, sc):
    host = (sc.get("host") or cam.get("fields", {}).get("ip") or "").strip()
    if not host:
        return {"error": True}
    if ":" not in host:
        host = f"{host}:7125"
    status = _query_status(host, dec_secret(sc.get("api_key") or "").strip())
    if status is None:
        return {"error": True}
    return _reading_from_status(status)
