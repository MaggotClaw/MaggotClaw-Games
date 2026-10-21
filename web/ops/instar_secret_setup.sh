#!/bin/bash
# One-time (idempotent): the hub <-> Web Instar shared secret, generated on the box, never printed.
#   /etc/mcg-account/sites.env   SITE_SECRET_INSTAR=...
#   /etc/instar/instar.env       MCG_SITE_SECRET=...   (same value; 0600 root; read by instar-web.service)
# Same pattern as MaggotClaw Account ops/imago_secret_setup.sh. Restarts nothing.
set -euo pipefail
umask 077
stamp=$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 700 -o root -g root /etc/instar
touch /etc/instar/instar.env; chmod 600 /etc/instar/instar.env
if ! grep -q '^SITE_SECRET_INSTAR=' /etc/mcg-account/sites.env; then
  cp -p /etc/mcg-account/sites.env "/root/mcg-sites.env.bak-$stamp"
  s=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
  echo "SITE_SECRET_INSTAR=$s" >> /etc/mcg-account/sites.env
  sed -i '/^MCG_SITE_SECRET=/d' /etc/instar/instar.env
  echo "MCG_SITE_SECRET=$s" >> /etc/instar/instar.env
  unset s
  echo "generated SITE_SECRET_INSTAR + MCG_SITE_SECRET (backup /root/mcg-sites.env.bak-$stamp)"
else
  echo "kept SITE_SECRET_INSTAR"
fi
ls -la /etc/instar | sed 's/^/  /'
