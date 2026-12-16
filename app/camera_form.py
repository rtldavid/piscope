# Builds and edits camera records from admin-form JSON bodies.
# Normalises option flags and carries forward stored secrets the form left blank.

from cam_secrets import merge_secret, merge_url
from camera_store import slugify
from stream_profile import norm_transcode


def _quality(v):
    return "low" if v == "low" else "full"


def new_camera(body, name, ctype):
    return {
        "id": slugify(name),
        "name": name,
        "type": ctype,
        "fields": body.get("fields", {}),
        "keep_warm": bool(body.get("keep_warm", False)),
        "remote_quality": _quality(body.get("remote_quality")),
        "show_badge": bool(body.get("show_badge", True)),
        "transcode": norm_transcode(body.get("transcode")),
        "stats": body.get("stats") if isinstance(body.get("stats"), dict) else {},
    }


def _edit_fields(cam, body):
    new_fields = body.get("fields", cam["fields"])
    if isinstance(new_fields, dict) and new_fields is not cam["fields"]:
        merge_secret(new_fields, cam["fields"], "access_code")
        for k in ("url", "source"):
            merge_url(new_fields, cam["fields"], k)
    cam["fields"] = new_fields


def _edit_options(cam, body):
    if "keep_warm" in body:
        cam["keep_warm"] = bool(body["keep_warm"])
    if "remote_quality" in body:
        cam["remote_quality"] = _quality(body["remote_quality"])
    if "show_badge" in body:
        cam["show_badge"] = bool(body["show_badge"])
    if "transcode" in body:
        cam["transcode"] = norm_transcode(body["transcode"])


def _edit_stats(cam, body):
    if isinstance(body.get("stats"), dict):
        new_stats = body["stats"]
        old_stats = cam.get("stats") or {}
        merge_secret(new_stats, old_stats, "api_key")
        merge_secret(new_stats, old_stats, "access_code")
        cam["stats"] = new_stats


def apply_edit(cam, body):
    cam["name"] = (body.get("name") or cam["name"]).strip()
    cam["type"] = body.get("type", cam["type"])
    _edit_fields(cam, body)
    _edit_options(cam, body)
    _edit_stats(cam, body)
