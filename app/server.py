# PiScope backend entrypoint that wires the route blueprints and background workers together.
# Run directly (python server.py) inside the app container; nginx sits in front of it.

import threading

from flask import Flask
from werkzeug.middleware.proxy_fix import ProxyFix

import routes_auth
import routes_cameras
import routes_config
import routes_display
import routes_proxy
import routes_remote
import routes_shell
import routes_telemetry
from camera_store import load_cameras, save_cameras
from go2rtc_sync import sync_all
from printer_stats import stats_loop
from settings import APP_PORT
from status_probe import status_loop
from warmers import reconcile_warmers

BLUEPRINTS = (
    routes_auth, routes_shell, routes_remote, routes_config,
    routes_display, routes_cameras, routes_telemetry, routes_proxy,
)


def create_app():
    app = Flask(__name__, static_folder=None)
    for module in BLUEPRINTS:
        app.register_blueprint(module.bp)
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
    return app


def migrate_secrets():
    cams = load_cameras()
    if cams:
        save_cameras(cams)


def start_workers():
    threading.Thread(target=sync_all, args=(reconcile_warmers,), daemon=True).start()
    threading.Thread(target=stats_loop, daemon=True).start()
    threading.Thread(target=status_loop, daemon=True).start()


if __name__ == "__main__":
    migrate_secrets()
    start_workers()
    create_app().run(host="0.0.0.0", port=APP_PORT, threaded=True)
