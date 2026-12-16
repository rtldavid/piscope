# Bambu print-stats reader over the printer's MQTT broker (TLS, port 8883).
# One persistent client per camera tracks the latest report; fetch_bambu only reads that cache.

import json
import ssl
import threading

try:
    import paho.mqtt.client as mqtt
except Exception:
    mqtt = None

from bambu_report import merge_report, public_reading
from secret_box import dec_secret

_clients = {}
_lock = threading.Lock()


def _stop(cam_id):
    ent = _clients.pop(cam_id, None)
    if ent and ent.get("client"):
        try:
            ent["client"].disconnect()
            ent["client"].loop_stop()
        except Exception:
            pass


def _request_pushall(client, serial):
    try:
        client.publish(
            f"device/{serial}/request",
            json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}),
        )
    except Exception:
        pass


def _make_handlers(ent):
    def on_connect(client, userdata, flags, rc):
        client.subscribe("device/+/report")

    def on_message(client, userdata, msg):
        try:
            payload = json.loads(msg.payload.decode("utf-8", "ignore"))
        except Exception:
            return
        serial = msg.topic.split("/")[1] if "/" in msg.topic else None
        if serial and ent["serial"] != serial:
            ent["serial"] = serial
            _request_pushall(client, serial)
        p = payload.get("print")
        if isinstance(p, dict):
            merge_report(ent["reading"], p)

    return on_connect, on_message


def _start_client(ent, host, code):
    client = mqtt.Client()
    client.username_pw_set("bblp", code)
    client.tls_set(cert_reqs=ssl.CERT_NONE)
    client.tls_insecure_set(True)
    client.on_connect, client.on_message = _make_handlers(ent)
    try:
        client.connect_async(host, 8883, keepalive=60)
        client.loop_start()
    except Exception:
        return None
    return client


def _ensure(cam_id, host, code):
    if mqtt is None:
        return None
    with _lock:
        ent = _clients.get(cam_id)
        if ent and ent["host"] == host and ent["code"] == code:
            return ent
        if ent:
            _stop(cam_id)
        ent = {"host": host, "code": code, "serial": None, "reading": {}}
        client = _start_client(ent, host, code)
        if client is None:
            return None
        ent["client"] = client
        _clients[cam_id] = ent
        return ent


def bambu_cleanup(keep):
    with _lock:
        for cam_id in list(_clients):
            if cam_id not in keep:
                _stop(cam_id)


def fetch_bambu(cam, sc):
    fields = cam.get("fields", {})
    host = (sc.get("host") or fields.get("ip") or "").strip()
    code = dec_secret(sc.get("access_code") or fields.get("access_code") or "").strip()
    if not host or not code:
        return {"error": True}
    ent = _ensure(cam["id"], host, code)
    reading = (ent or {}).get("reading") or {}
    if not reading:
        return {"error": True}
    return public_reading(reading)
