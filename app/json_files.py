# Atomic JSON file storage used by every PiScope data store.
# Writes go to a temp file and are renamed into place, optionally owner-only.

import json
import os


def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path, data, indent=None, private=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    if private:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        fh = os.fdopen(fd, "w", encoding="utf-8")
    else:
        fh = open(tmp, "w", encoding="utf-8")
    with fh:
        json.dump(data, fh, indent=indent)
    os.replace(tmp, path)
