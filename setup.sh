#!/usr/bin/env bash
set -e

cat > /etc/sudoers.d/piscope << 'EOF'
pi ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart piscope
pi ALL=(ALL) NOPASSWD: /usr/bin/systemctl status piscope
pi ALL=(ALL) NOPASSWD: /usr/bin/systemctl start piscope
pi ALL=(ALL) NOPASSWD: /usr/bin/systemctl stop piscope
EOF

chmod 440 /etc/sudoers.d/piscope

cp /home/pi/piscope/piscope.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now piscope

echo "Done."
