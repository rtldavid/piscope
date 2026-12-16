# Encryption of secrets at rest with a per-appliance master key.
# The key is generated on first boot into the data dir (0600) and values become "enc:<fernet token>".

import base64
import os
import secrets

try:
    from cryptography.fernet import Fernet
except Exception:
    Fernet = None

from settings import DATA_DIR, KEY_FILE

ENC_PREFIX = "enc:"

_master = None


def master_key():
    global _master
    if _master is None:
        try:
            with open(KEY_FILE, "rb") as fh:
                _master = fh.read()
        except FileNotFoundError:
            _master = secrets.token_bytes(32)
            os.makedirs(DATA_DIR, exist_ok=True)
            fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(_master)
    return _master


def _fernet():
    if Fernet is None:
        return None
    return Fernet(base64.urlsafe_b64encode(master_key()))


def enc_secret(value):
    f = _fernet()
    if not value or not isinstance(value, str) or value.startswith(ENC_PREFIX) or f is None:
        return value
    return ENC_PREFIX + f.encrypt(value.encode()).decode()


def dec_secret(value):
    if not (isinstance(value, str) and value.startswith(ENC_PREFIX)):
        return value
    f = _fernet()
    if f is None:
        return ""
    try:
        return f.decrypt(value[len(ENC_PREFIX):].encode()).decode()
    except Exception:
        return ""
