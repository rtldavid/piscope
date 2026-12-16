# Client configuration blueprint telling the viewer which optional transports are on.
# Currently only reports whether WebRTC is offered.

from flask import Blueprint, jsonify

from settings import WEBRTC_ENABLED

bp = Blueprint("config", __name__)


@bp.route("/api/config")
def config():
    return jsonify({"webrtc_enabled": WEBRTC_ENABLED})
