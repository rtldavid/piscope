#!/usr/bin/env bash
# Joins this Pi to your tailnet and serves PiScope over HTTPS at https://<host>.<tailnet>.ts.net.
# Needs MagicDNS and HTTPS certificates enabled in the Tailscale admin console first.
set -euo pipefail

PORT="${PORT:-8080}"

if ! command -v tailscale >/dev/null 2>&1; then
  echo "Installing Tailscale..."
  curl -fsSL https://tailscale.com/install.sh | sh
fi

echo "Bringing Tailscale up (follow the browser login link if shown)..."
sudo tailscale up

echo "Exposing PiScope (localhost:${PORT}) over HTTPS on your tailnet..."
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
