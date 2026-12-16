# Console password record: a salted scrypt hash in auth.json, owner-readable only.
# Also answers whether password protection is currently enabled.

import hashlib
import hmac
import secrets

from json_files import read_json, write_json
from settings import AUTH_STORE


def load_auth():
    return read_json(AUTH_STORE, {})


def save_auth(data):
    write_json(AUTH_STORE, data, private=True)


def hash_password(pw):
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(pw.encode(), salt=salt, n=16384, r=8, p=1, dklen=32)
    return {"kdf": "scrypt", "salt": salt.hex(), "hash": digest.hex(),
            "n": 16384, "r": 8, "p": 1}


def check_password(pw, rec):
    try:
        digest = hashlib.scrypt(
            pw.encode(), salt=bytes.fromhex(rec["salt"]),
            n=rec.get("n", 16384), r=rec.get("r", 8), p=rec.get("p", 1), dklen=32,
        )
        return hmac.compare_digest(digest.hex(), rec["hash"])
    except (KeyError, TypeError, ValueError):
        return False


def auth_enabled():
    a = load_auth()
    return bool(a.get("enabled") and a.get("password"))
