# Stateless console sessions as HMAC-signed cookies keyed off the master key.
# The signature includes the auth record's rotating nonce, so a password change signs every device out.

import hashlib
import hmac
import time

from flask import request

from auth_store import load_auth
from secret_box import master_key

SESSION_COOKIE = "piscope_auth"
SESSION_TTL = 30 * 24 * 3600


def _sign(exp, gen):
    key = hashlib.sha256(master_key() + b"piscope-session").digest()
    return hmac.new(key, f"{exp}:{gen}".encode(), hashlib.sha256).hexdigest()


def issue_session():
    exp = int(time.time()) + SESSION_TTL
    gen = load_auth().get("gen", "")
    return f"{exp}.{_sign(exp, gen)}"


def session_ok(token):
    try:
        exp, sig = token.split(".", 1)
        gen = load_auth().get("gen", "")
        return hmac.compare_digest(sig, _sign(int(exp), gen)) and int(exp) > time.time()
    except (AttributeError, ValueError):
        return False


def request_authed():
    return session_ok(request.cookies.get(SESSION_COOKIE, ""))


def set_session_cookie(resp):
    resp.set_cookie(
        SESSION_COOKIE, issue_session(),
        max_age=SESSION_TTL, httponly=True, samesite="Lax", path="/",
    )


def clear_session_cookie(resp):
    resp.delete_cookie(SESSION_COOKIE, path="/")
