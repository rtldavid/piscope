# Blueprint serving the UI shell: the HTML pages, static assets, PWA manifest and service worker.
# /remote and /display are legacy paths that now open tabs of the unified admin page.

from flask import Blueprint, send_from_directory

from settings import STATIC_DIR

bp = Blueprint("shell", __name__)


@bp.route("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@bp.route("/admin")
@bp.route("/remote")
@bp.route("/display")
def admin():
    return send_from_directory(STATIC_DIR, "admin.html")


@bp.route("/static/<path:path>")
def static_files(path):
    return send_from_directory(STATIC_DIR, path)


@bp.route("/sw.js")
def service_worker():
    resp = send_from_directory(STATIC_DIR, "sw.js")
    resp.headers["Service-Worker-Allowed"] = "/"
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@bp.route("/manifest.webmanifest")
def manifest():
    return send_from_directory(
        STATIC_DIR, "manifest.webmanifest", mimetype="application/manifest+json"
    )
