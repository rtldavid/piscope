# Credential protection for camera records: encrypt on save, redact for API responses.
# Edits that send back a blank secret or a masked URL keep the stored value.

import json
import re

from secret_box import dec_secret, enc_secret

CRED_MASK = "•••••"


class MaskedUrlError(ValueError):
    pass


def url_has_creds(url):
    return bool(re.search(r"://[^/@\s]+:[^/@\s]+@", url or ""))


def mask_url_creds(url):
    return re.sub(r"(://[^:/@\s]+:)[^@/\s]+(@)", r"\g<1>" + CRED_MASK + r"\g<2>", url or "")


def encrypt_cam(cam):
    f = cam.get("fields") or {}
    if f.get("access_code"):
        f["access_code"] = enc_secret(f["access_code"])
    for k in ("url", "source"):
        if f.get(k) and url_has_creds(dec_secret(f[k])):
            f[k] = enc_secret(f[k])
    sc = cam.get("stats") or {}
    for k in ("api_key", "access_code"):
        if sc.get(k):
            sc[k] = enc_secret(sc[k])
    return cam


def redact_cam(cam):
    out = json.loads(json.dumps(cam))
    f = out.get("fields") or {}
    if f.get("access_code"):
        f["access_code"] = ""
        f["access_code_set"] = True
    for k in ("url", "source"):
        if f.get(k):
            f[k] = mask_url_creds(dec_secret(f[k]))
    sc = out.get("stats") or {}
    for k in ("api_key", "access_code"):
        if sc.get(k):
            sc[k] = ""
            sc[k + "_set"] = True
    return out


def merge_secret(new_map, old_map, key):
    if not (new_map.get(key) or "").strip() and old_map.get(key):
        new_map[key] = old_map[key]


def merge_url(new_map, old_map, key):
    new_val = (new_map.get(key) or "").strip()
    if not new_val or CRED_MASK not in new_val:
        return
    if new_val == mask_url_creds(dec_secret(old_map.get(key) or "")):
        new_map[key] = old_map.get(key)
    else:
        raise MaskedUrlError(
            "the URL still contains the hidden-password placeholder — "
            "retype the full URL, including the password"
        )
