# Camera CRUD API blueprint: list, add, edit, delete and reorder stored cameras.
# Every change is persisted, pushed to go2rtc and reflected in the keep-warm threads.

from flask import Blueprint, abort, jsonify, request

from cam_secrets import MaskedUrlError, redact_cam
from camera_form import apply_edit, new_camera
from camera_store import load_cameras, save_cameras, store_lock
from go2rtc_source import build_source
from go2rtc_sync import register, unregister
from warmers import reconcile_warmers

bp = Blueprint("cameras", __name__)


def _validate(cam):
    try:
        build_source(cam)
    except (KeyError, ValueError) as exc:
        abort(400, f"invalid camera definition: {exc}")


def _publish(cam):
    register(cam)
    reconcile_warmers()


@bp.route("/api/cameras", methods=["GET"])
def list_cameras():
    return jsonify([redact_cam(c) for c in load_cameras()])


@bp.route("/api/cameras", methods=["POST"])
def add_camera():
    body = request.get_json(force=True)
    name = (body.get("name") or "").strip()
    ctype = body.get("type")
    if not name or not ctype:
        abort(400, "name and type are required")
    cam = new_camera(body, name, ctype)
    _validate(cam)
    with store_lock:
        cams = load_cameras()
        cams.append(cam)
        save_cameras(cams)
    _publish(cam)
    return jsonify(redact_cam(cam)), 201


@bp.route("/api/cameras/<cam_id>", methods=["PUT"])
def edit_camera(cam_id):
    body = request.get_json(force=True)
    with store_lock:
        cams = load_cameras()
        cam = next((c for c in cams if c["id"] == cam_id), None)
        if cam is None:
            abort(404)
        try:
            apply_edit(cam, body)
        except MaskedUrlError as exc:
            abort(400, str(exc))
        _validate(cam)
        save_cameras(cams)
        _publish(cam)
        return jsonify(redact_cam(cam))


@bp.route("/api/cameras/<cam_id>", methods=["DELETE"])
def delete_camera(cam_id):
    with store_lock:
        cams = load_cameras()
        remaining = [c for c in cams if c["id"] != cam_id]
        if len(remaining) == len(cams):
            abort(404)
        save_cameras(remaining)
    unregister(cam_id)
    reconcile_warmers()
    return "", 204


@bp.route("/api/cameras/reorder", methods=["POST"])
def reorder():
    order = request.get_json(force=True).get("order", [])
    with store_lock:
        cams = load_cameras()
        index = {c["id"]: c for c in cams}
        reordered = [index[i] for i in order if i in index]
        reordered += [c for c in cams if c["id"] not in order]
        save_cameras(reordered)
    return jsonify([redact_cam(c) for c in reordered])
