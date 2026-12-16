# Persistent camera list, the source of truth in cameras.json.
# Saving always encrypts credentials first; callers hold store_lock around read-modify-write.

import re
import threading
import uuid

from cam_secrets import encrypt_cam
from json_files import read_json, write_json
from settings import STORE

store_lock = threading.Lock()


def load_cameras():
    return read_json(STORE, [])


def save_cameras(cams):
    for cam in cams:
        encrypt_cam(cam)
    write_json(STORE, cams, indent=2)


def slugify(name):
    base = re.sub(r"[^a-zA-Z0-9_-]+", "_", name).strip("_").lower() or "cam"
    return f"{base}_{uuid.uuid4().hex[:6]}"


def camera_type(cam_id):
    for cam in load_cameras():
        if cam["id"] == cam_id:
            return cam.get("type")
    return None
