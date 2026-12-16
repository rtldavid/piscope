# Telemetry API blueprint serving cached camera reachability and printer stats.
# Both read caches filled by background pollers, so requests never touch cameras.

from flask import Blueprint, jsonify

import status_probe
from camera_store import load_cameras
from printer_stats import stats_cache

bp = Blueprint("telemetry", __name__)


@bp.route("/api/status")
def status():
    return jsonify({c["id"]: status_probe.status_cache.get(c["id"]) for c in load_cameras()})


@bp.route("/api/cameras/<cam_id>/stats", methods=["GET"])
def camera_stats(cam_id):
    return jsonify(stats_cache.get(cam_id, {}))
