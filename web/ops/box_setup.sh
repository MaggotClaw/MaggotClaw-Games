#!/bin/bash
# One-time (idempotent) VPS setup for Web Instar. Run as root:  vm-relay-ssh "bash -s" < web/ops/box_setup.sh
# Does NOT touch Caddy (see caddy_add.sh) and does NOT write the hub secret (Instar Blueprint 5.4).
set -euo pipefail
command -v node >/dev/null || { echo "node is missing (Tether installed Ubuntu's nodejs 18 on 2026-10-09)"; exit 1; }
node -v
id instar >/dev/null 2>&1 || useradd --system --home-dir /var/lib/instar --no-create-home --shell /usr/sbin/nologin instar
install -d -m 700 -o instar -g instar /var/lib/instar
install -d -m 755 -o root -g root /opt/instar-web
install -d -m 700 -o root -g root /etc/instar
if [ ! -f /etc/instar/instar.env ]; then
  install -m 600 /dev/null /etc/instar/instar.env
  echo "created empty /etc/instar/instar.env - put MCG_SITE_SECRET=<the hub's SITE_SECRET_INSTAR> in it to switch MaggotClaw sign-in on"
fi
echo "setup ok: $(id instar)"
