# Console display preferences (auto-advance, interval, grid) stored in display.json.
# Updates are merged onto the stored values and clamped to safe ranges.

from json_files import read_json, write_json
from settings import DISPLAY_STORE

DISPLAY_DEFAULTS = {"auto_advance": False, "interval": 10, "grid": False}


def load_display():
    data = dict(DISPLAY_DEFAULTS)
    stored = read_json(DISPLAY_STORE, None)
    if isinstance(stored, dict):
        data.update(stored)
    return data


def apply_display_update(cur, body):
    if "auto_advance" in body:
        cur["auto_advance"] = bool(body["auto_advance"])
    if "grid" in body:
        cur["grid"] = bool(body["grid"])
    if "interval" in body:
        try:
            cur["interval"] = max(5, min(60, int(body["interval"])))
        except (TypeError, ValueError):
            pass
    return cur


def save_display(data):
    write_json(DISPLAY_STORE, data)
