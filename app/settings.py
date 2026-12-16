# Runtime settings for the PiScope backend, read once from the environment.
# Every data-file path and feature flag the other modules share lives here.

import os

GO2RTC_URL = os.environ.get("GO2RTC_URL", "http://piscope-go2rtc:1984").rstrip("/")
APP_PORT = int(os.environ.get("APP_PORT", "80"))
TAILSCALE_IP = os.environ.get("TAILSCALE_IP", "").strip()
WEBRTC_ENABLED = (
    os.environ.get("WEBRTC_ENABLED", "false").lower() == "true" and bool(TAILSCALE_IP)
)
DATA_DIR = os.environ.get("DATA_DIR", "/data")
STORE = os.path.join(DATA_DIR, "cameras.json")
REMOTE_STORE = os.path.join(DATA_DIR, "remote.json")
DISPLAY_STORE = os.path.join(DATA_DIR, "display.json")
AUTH_STORE = os.path.join(DATA_DIR, "auth.json")
KEY_FILE = os.path.join(DATA_DIR, ".secret_key")
STATS_POLL_INTERVAL = float(os.environ.get("STATS_POLL_INTERVAL", "5"))
STATUS_POLL_INTERVAL = float(os.environ.get("STATUS_POLL_INTERVAL", "5"))
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
