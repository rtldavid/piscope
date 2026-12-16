# PrusaLink print-stats reader, read-only over HTTP or self-signed HTTPS.
# Maps /api/v1/status into the shared stats reading shape, with material from the legacy endpoint.

import requests

from secret_box import dec_secret

try:
    requests.packages.urllib3.disable_warnings()
except Exception:
    pass


def _reading_from_status(data):
    job = data.get("job") or {}
    printer = data.get("printer") or {}
    return {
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


def _legacy_material(base, headers):
    try:
        lr = requests.get(f"{base}/api/printer", headers=headers, timeout=4, verify=False)
        if lr.status_code == 200:
            return ((lr.json() or {}).get("telemetry") or {}).get("material")
    except requests.RequestException:
        pass
    return None


def fetch_prusa(cam, sc):
    host = (sc.get("host") or cam.get("fields", {}).get("ip") or "").strip()
    key = dec_secret(sc.get("api_key") or "").strip()
    if not host:
        return {"error": True}
    headers = {"X-Api-Key": key} if key else {}
    for scheme in ("http", "https"):
        base = f"{scheme}://{host}"
        try:
            r = requests.get(f"{base}/api/v1/status", headers=headers, timeout=4, verify=False)
        except requests.RequestException:
            continue
        if r.status_code == 200:
            reading = _reading_from_status(r.json())
            mat = _legacy_material(base, headers)
            if mat:
                reading["material"] = mat
            return reading
    return {"error": True}
