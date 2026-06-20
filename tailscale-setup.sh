#!/usr/bin/env bash
# PiScope remote access via Tailscale.
#
# Installs Tailscale (if needed), joins your tailnet, and exposes the PiScope
# web app over HTTPS at  https://<this-host>.<your-tailnet>.ts.net  — so you can
# reach it (and install the PWA) from your phone anywhere, with no open ports.
#
# One-time prerequisites in the Tailscale admin console
# (https://login.tailscale.com/admin):
#   * Enable MagicDNS
#   * Enable HTTPS certificates
# On your phone: install the Tailscale app and sign into the SAME tailnet.
set -euo pipefail

PORT="${PORT:-8080}"   # must match the port PiScope is published on (see docker-compose.yml)

if ! command -v tailscale >/dev/null 2>&1; then
  echo "Installing Tailscale..."
  curl -fsSL https://tailscale.com/install.sh | sh
fi

echo "Bringing Tailscale up (follow the browser login link if shown)..."
sudo tailscale up

echo "Exposing PiScope (localhost:${PORT}) over HTTPS on your tailnet..."
# --bg keeps the proxy running in the background and persists across reboots.
sudo tailscale serve --bg "http://localhost:${PORT}"

name="$(sudo tailscale status --json 2>/dev/null \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("Self",{}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"

echo
echo "Done. PiScope is reachable on your tailnet at:"
if [ -n "$name" ]; then
  echo "    https://${name}/"
else
  echo "    https://<this-host>.<your-tailnet>.ts.net/   (run: tailscale serve status)"
fi
echo
echo "On your phone (Tailscale connected), open that URL and use"
echo "Add to Home Screen / Install to get the PiScope app."
