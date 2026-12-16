# Auth API blueprint plus the gate that locks /api and /proxy behind the console password.
# Page shells, static assets and the auth endpoints themselves stay reachable while locked.

import secrets

from flask import Blueprint, jsonify, request

import login_throttle
from auth_session import clear_session_cookie, request_authed, set_session_cookie
from auth_store import auth_enabled, check_password, hash_password, load_auth, save_auth

bp = Blueprint("auth", __name__)

AUTH_PUBLIC = {"/", "/admin", "/remote", "/display", "/sw.js", "/manifest.webmanifest"}


def _auth_required():
    return jsonify({"error": "auth_required"}), 401


@bp.before_app_request
def auth_gate():
    if not auth_enabled():
        return None
    p = request.path
    if p in AUTH_PUBLIC or p.startswith("/static/") or p.startswith("/api/auth/"):
        return None
    if request_authed():
        return None
    return _auth_required()


@bp.route("/api/auth/check")
def auth_check():
    if not auth_enabled() or request_authed():
        return "", 204
    return _auth_required()


@bp.route("/api/auth/status")
def auth_status():
    a = load_auth()
    enabled = bool(a.get("enabled") and a.get("password"))
    return jsonify({
        "enabled": enabled,
        "authed": (not enabled) or request_authed(),
        "prompted": bool(a.get("prompted") or a.get("password")),
    })


@bp.route("/api/auth/login", methods=["POST"])
def auth_login():
    if not auth_enabled():
        return jsonify({"ok": True})
    ip = request.remote_addr or "?"
    count = login_throttle.throttle(ip)
    pw = (request.get_json(force=True, silent=True) or {}).get("password") or ""
    if not check_password(pw, load_auth().get("password") or {}):
        login_throttle.record_failure(ip, count)
        return jsonify({"error": "bad_password"}), 401
    login_throttle.clear(ip)
    resp = jsonify({"ok": True})
    set_session_cookie(resp)
    return resp


@bp.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    resp = jsonify({"ok": True})
    clear_session_cookie(resp)
    return resp


def _may_change(body, a):
    if not auth_enabled():
        return True
    return request_authed() or check_password(
        body.get("current_password") or "", a.get("password") or {}
    )


def _apply_enable(body, a):
    pw = body.get("password") or ""
    if pw:
        if len(pw) < 4:
            return "password_too_short"
        a["password"] = hash_password(pw)
    if not a.get("password"):
        return "password_required"
    a["enabled"] = True
    return None


@bp.route("/api/auth/config", methods=["POST"])
def auth_config():
    body = request.get_json(force=True, silent=True) or {}
    a = load_auth()
    if not _may_change(body, a):
        return _auth_required()
    if body.get("enabled"):
        err = _apply_enable(body, a)
        if err:
            return jsonify({"error": err}), 400
    else:
        a["enabled"] = False
    a["gen"] = secrets.token_hex(8)
    a["prompted"] = True
    save_auth(a)
    resp = jsonify({"enabled": a["enabled"]})
    if a["enabled"]:
        set_session_cookie(resp)
    return resp


@bp.route("/api/auth/skip", methods=["POST"])
def auth_skip():
    a = load_auth()
    if not a.get("prompted"):
        a["prompted"] = True
        save_auth(a)
    return jsonify({"ok": True})
