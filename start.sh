#!/usr/bin/env bash
# Boot entrypoint — runs as root via systemd. Installs Docker if absent, then starts the stack.
set -euo pipefail

PISCOPE_DIR="$(dirname "$(realpath "$0")")"
cd "$PISCOPE_DIR"

if ! command -v docker &>/dev/null; then
    echo "piscope: Docker not found — installing..."
    curl -fsSL https://get.docker.com | sh
    usermod -aG docker pi
fi

if ! docker compose version &>/dev/null; then
    echo "piscope: compose plugin missing — installing..."
    apt-get update -qq
    apt-get install -y docker-compose-plugin
fi

echo "piscope: starting stack..."
docker compose up --build
