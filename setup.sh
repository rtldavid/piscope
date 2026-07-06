#!/usr/bin/env bash
# One-time install: sudoers rule + systemd unit. Run from the piscope dir:
#   sudo ./setup.sh
# Derives the install dir from this script's location and the user from
# whoever ran sudo — nothing is hardcoded.
set -e

PISCOPE_DIR="$(cd "$(dirname "$0")" && pwd)"
PISCOPE_USER="${SUDO_USER:-$(id -un)}"

cat > /etc/sudoers.d/piscope << EOF
${PISCOPE_USER} ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart piscope
${PISCOPE_USER} ALL=(ALL) NOPASSWD: /usr/bin/systemctl status piscope
${PISCOPE_USER} ALL=(ALL) NOPASSWD: /usr/bin/systemctl start piscope
${PISCOPE_USER} ALL=(ALL) NOPASSWD: /usr/bin/systemctl stop piscope
EOF

chmod 440 /etc/sudoers.d/piscope

sed "s|__PISCOPE_DIR__|${PISCOPE_DIR}|g" "${PISCOPE_DIR}/piscope.service" \
  > /etc/systemd/system/piscope.service
systemctl daemon-reload
systemctl enable --now piscope

echo "Done."
