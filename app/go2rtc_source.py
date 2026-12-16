# Translation of a camera definition into its go2rtc source string.
# Raises KeyError or ValueError for an incomplete or unknown camera, which doubles as validation.

from secret_box import dec_secret


def _url_source(fields):
    return dec_secret(fields["url"]).strip()


def _prusa_source(fields):
    return f"rtsp://{fields['ip'].strip()}/live"


def _bambu_source(fields):
    ip = fields["ip"].strip()
    code = dec_secret(fields["access_code"]).strip()
    return f"rtspx://bblp:{code}@{ip}:322/streaming/live/1"


def _custom_source(fields):
    return dec_secret(fields["source"]).strip()


_BUILDERS = {
    "ip": _url_source,
    "rtsp": _url_source,
    "prusa_buddy": _prusa_source,
    "bambu_x1": _bambu_source,
    "bambu_p1": _bambu_source,
    "custom": _custom_source,
}


def build_source(cam):
    t = cam.get("type")
    builder = _BUILDERS.get(t)
    if builder is None:
        raise ValueError(f"unknown camera type: {t}")
    return builder(cam.get("fields", {}))
