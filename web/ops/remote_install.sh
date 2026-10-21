#!/bin/bash
# Runs on the VPS as root after deploy.ps1 uploaded /root/instar-web-upload.tgz.
set -euo pipefail
stamp=$(date -u +%Y%m%dT%H%M%SZ)
up=/root/instar-web-upload.tgz
[ -f "$up" ] || { echo "no upload"; exit 2; }
id instar >/dev/null 2>&1 || { echo "run box_setup.sh first"; exit 2; }
if [ -f /opt/instar-web/server.mjs ]; then tar -czf "/root/instar-web-code-before-$stamp.tgz" -C /opt instar-web; echo "rollback: /root/instar-web-code-before-$stamp.tgz"; fi
# people, comments, locks and proposals are real data: keep a copy from before every deploy (root-only)
if [ -f /var/lib/instar/state/instar.json ]; then install -m 600 /var/lib/instar/state/instar.json "/root/instar-state-before-$stamp.json"; echo "state backup: /root/instar-state-before-$stamp.json"; fi
new=$(mktemp -d /opt/.instar-web-new.XXXX)
tar -xzf "$up" -C "$new"
chown -R root:root "$new"; find "$new" -type d -exec chmod 755 {} +; find "$new" -type f -exec chmod 644 {} +
rm -rf /opt/instar-web.old; [ -d /opt/instar-web ] && mv /opt/instar-web /opt/instar-web.old
mv "$new" /opt/instar-web; rm -rf /opt/instar-web.old "$up"
install -m 644 /opt/instar-web/ops/instar-web.service /etc/systemd/system/instar-web.service
systemctl daemon-reload
systemctl enable --now instar-web >/dev/null 2>&1 || true
systemctl reset-failed instar-web 2>/dev/null || true
systemctl restart instar-web
for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -m 3 http://127.0.0.1:8102/healthz >/dev/null 2>&1 && break; sleep 1; done
echo "service: $(systemctl is-active instar-web)  health: $(curl -sS -m 3 http://127.0.0.1:8102/healthz)  gate: $(curl -s -o /dev/null -w '%{http_code}' -m 3 http://127.0.0.1:8102/api/chapters)  mcp: $(curl -s -o /dev/null -w '%{http_code}' -m 3 -X POST http://127.0.0.1:8102/mcp)  page: $(curl -s -o /dev/null -w '%{http_code}' -m 3 http://127.0.0.1:8102/)"
journalctl -u instar-web -n 5 --no-pager -o cat || true
