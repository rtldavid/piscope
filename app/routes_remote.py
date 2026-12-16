# Remote-access API blueprint: the saved tailnet URL and its scannable QR code.
# The URL is stored in remote.json and only echoed back to the admin page.

from flask import Blueprint, Response, abort, jsonify, request

from json_files import read_json, write_json
from qr_svg import qr_svg
from settings import REMOTE_STORE

bp = Blueprint("remote", __name__)


@bp.route("/api/remote", methods=["GET"])
def get_remote():
    return jsonify(read_json(REMOTE_STORE, {}))


@bp.route("/api/remote", methods=["POST"])
def set_remote():
    url = (request.get_json(force=True).get("url") or "").strip()
    write_json(REMOTE_STORE, {"url": url})
    return jsonify({"url": url})


@bp.route("/remote/qr.svg")
def remote_qr():
    data = request.args.get("data", "").strip()
    svg = qr_svg(data) if data else None
    if svg is None:
        abort(404)
    return Response(svg, mimetype="image/svg+xml")
