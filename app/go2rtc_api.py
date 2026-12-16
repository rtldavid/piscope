# Thin client for the go2rtc stream-registry REST API.
# Only puts, deletes and liveness checks; callers decide which streams exist.

import requests

from settings import GO2RTC_URL

STREAMS_URL = f"{GO2RTC_URL}/api/streams"


def put_stream(name, src):
    requests.put(STREAMS_URL, params={"name": name, "src": src}, timeout=5)


def delete_stream(name):
    try:
        requests.delete(STREAMS_URL, params={"src": name}, timeout=5)
    except requests.RequestException:
        pass


def go2rtc_up():
    try:
        requests.get(STREAMS_URL, timeout=3)
        return True
    except requests.RequestException:
        return False
