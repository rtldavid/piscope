# Display-preferences API blueprint for the console's view options.
# Thin HTTP layer over display_prefs.

from flask import Blueprint, jsonify, request

from display_prefs import apply_display_update, load_display, save_display

bp = Blueprint("display", __name__)


@bp.route("/api/display", methods=["GET"])
def get_display():
    return jsonify(load_display())


@bp.route("/api/display", methods=["POST"])
def set_display():
    cur = apply_display_update(load_display(), request.get_json(force=True) or {})
    save_display(cur)
    return jsonify(cur)
