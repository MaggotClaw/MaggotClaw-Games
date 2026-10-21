#!/bin/bash
# Append the Web Instar site block to /etc/caddy/Caddyfile (only if absent). Backup, validate, reload (not restart).
# Run as root after deploy (the block ships in /opt/instar-web/ops/Caddyfile.instar). Needs the DNS A record first,
# or Caddy cannot get the certificate.
set -euo pipefail
CF=/etc/caddy/Caddyfile; BLOCK=/opt/instar-web/ops/Caddyfile.instar
if grep -q '^instar\.maggotclawgames\.com' "$CF"; then echo "instar block already present - nothing to do"; exit 0; fi
stamp=$(date -u +%Y%m%dT%H%M%SZ)
cp -p "$CF" "/etc/caddy/Caddyfile.bak-$stamp-instar"; chmod 600 "/etc/caddy/Caddyfile.bak-$stamp-instar"
echo "backup: /etc/caddy/Caddyfile.bak-$stamp-instar"
tmp=$(mktemp /etc/caddy/.Caddyfile.new.XXXX)
cat "$CF" "$BLOCK" > "$tmp"; chown root:caddy "$tmp"; chmod 640 "$tmp"
touch /var/log/caddy/instar.access.log; chown caddy:caddy /var/log/caddy/instar.access.log
if ! sudo -u caddy caddy validate --config "$tmp" --adapter caddyfile >/tmp/caddy-validate.log 2>&1; then
  echo "VALIDATION FAILED - Caddyfile NOT changed"; tail -5 /tmp/caddy-validate.log; rm -f "$tmp"; exit 1
fi
echo "validate: $(tail -1 /tmp/caddy-validate.log)"
cat "$tmp" > "$CF"; rm -f "$tmp"            # write in place: keeps inode, owner root:caddy, mode 640
stat -c 'Caddyfile %a %U:%G' "$CF"
systemctl reload caddy && echo "caddy reloaded: $(systemctl is-active caddy)"
