#!/usr/bin/env bash
# Boot entrypoint — runs as root via systemd. Installs Docker if absent, then starts the stack.
set -euo pipefail

PISCOPE_DIR="$(dirname "$(realpath "$0")")"
cd "$PISCOPE_DIR"

if ! command -v docker &>/dev/null; then
    echo "piscope: Docker not found — installing..."
    curl -fsSL https://get.docker.com | sh
    # Let the account that owns the install dir run docker without sudo.
    PISCOPE_USER="$(stat -c '%U' "$PISCOPE_DIR")"
    if [ "$PISCOPE_USER" != "root" ]; then
        usermod -aG docker "$PISCOPE_USER"
    fi
fi

if ! docker compose version &>/dev/null; then
    echo "piscope: compose plugin missing — installing..."
    apt-get update -qq
    apt-get install -y docker-compose-plugin
fi

# Tailscale IP for WebRTC: if Tailscale is up, advertise the Pi's tailnet IP as
# the WebRTC ICE candidate and bind the media port to it (remote phones then
# connect over the private tailnet only). Empty when Tailscale isn't set up,
# which transparently disables WebRTC and keeps everything on the single port.
export TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
if [ -n "${TAILSCALE_IP}" ]; then
    echo "piscope: Tailscale IP ${TAILSCALE_IP} — WebRTC enabled for remote viewers."
else
    echo "piscope: no Tailscale IP — WebRTC off (LAN uses the H264/MSE path)."
fi

echo "piscope: starting stack..."
docker compose up --build
