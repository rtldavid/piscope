# Parser for Bambu printer MQTT `print` reports into the shared stats reading shape.
# Reports are often partial deltas, so values are merged into a running reading.

_DIRECT = (
    ("mc_percent", "progress"),
    ("gcode_state", "state"),
    ("layer_num", "layer_num"),
    ("total_layer_num", "total_layer_num"),
    ("bed_temper", "bed_temp"),
    ("bed_target_temper", "bed_target"),
    ("nozzle_temper", "nozzle_temp"),
    ("nozzle_target_temper", "nozzle_target"),
    ("chamber_temper", "chamber_temp"),
)
_FANS = (
    ("cooling_fan_speed", "fan_part"),
    ("big_fan1_speed", "fan_aux"),
    ("big_fan2_speed", "fan_chamber"),
)
_PASSTHROUGH = (
    "nozzle_temp", "nozzle_target", "bed_temp", "bed_target", "chamber_temp",
    "speed", "fan_part", "fan_aux", "fan_chamber", "material",
)


def to_num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def fan_percent(v):
    n = to_num(v)
    return round(n / 15 * 100) if n is not None else None


def _tray_type(tray):
    return (tray.get("tray_type") or "").strip() or None


def _ams_tray_material(ams, now):
    for unit in ams.get("ams") or []:
        try:
            base = int(unit.get("id")) * 4
        except (TypeError, ValueError):
            continue
        for tray in unit.get("tray") or []:
            try:
                if base + int(tray.get("id")) == now:
                    return _tray_type(tray)
            except (TypeError, ValueError):
                continue
    return None


def loaded_material(ams):
    if not isinstance(ams, dict):
        return None
    try:
        now = int(ams.get("tray_now"))
    except (TypeError, ValueError):
        return None
    if now in (254, 255):
        return _tray_type(ams.get("vt_tray") or {})
    return _ams_tray_material(ams, now)


def merge_report(r, p):
    for src, dst in _DIRECT:
        if src in p:
            r[dst] = p[src]
    if "mc_remaining_time" in p:
        rt = p["mc_remaining_time"]
        r["time_left"] = rt * 60 if rt is not None else None
    if "spd_mag" in p:
        r["speed"] = to_num(p["spd_mag"])
    for src, dst in _FANS:
        if src in p:
            r[dst] = fan_percent(p[src])
    if "ams" in p:
        mat = loaded_material(p["ams"])
        if mat:
            r["material"] = mat


def public_reading(reading):
    printing = reading.get("state") in ("RUNNING", "PAUSE")
    layer = None
    if printing and reading.get("total_layer_num"):
        layer = f"{reading.get('layer_num', 0)} / {reading['total_layer_num']}"
    out = {
        "progress": reading.get("progress") if printing else None,
        "time_left": reading.get("time_left") if printing else None,
        "layer": layer,
        "state": reading.get("state"),
    }
    for key in _PASSTHROUGH:
        out[key] = reading.get(key)
    return out
