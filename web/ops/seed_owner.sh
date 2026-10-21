#!/bin/bash
# One-time: put the owner on Web Instar's invite list as owner, by his MaggotClaw account (no invitation link),
# and make the MCG sync token. Run as root:  bash /opt/instar-web/ops/seed_owner.sh <hub account id> <display name>
# The owner's private ID for "instar" is computed with the hub's own pairwise_sub (hub secret read from its env
# file, never printed). The sync token is written to /root/instar-sync-token (0600) for MCG to fetch with scp;
# MCG then removes it. Nothing secret is printed.
set -euo pipefail
aid="${1:?hub account id, e.g. mca-...}"; name="${2:?display name}"
sub=$(set -a; . /etc/mcg-account/hub.env; set +a; PYTHONPATH=/opt/mcg-account python3 -c \
  "import sys; from mcg_account import core; print(core.pairwise_sub('instar', sys.argv[1]))" "$aid")
case "$sub" in s_*) ;; *) echo "could not compute the sub"; exit 1;; esac
run() { runuser -u instar -- env INSTAR_DATA=/var/lib/instar INSTAR_PUBLIC_URL=https://instar.maggotclawgames.com node /opt/instar-web/server.mjs "$@"; }
run adm owner --sub "$sub" --name "$name"
if [ ! -s /root/instar-sync-token ] && ! run adm people | grep -q 'sync  MCG sync'; then
  umask 077
  run adm token --name "MCG sync" --kind sync | tail -1 > /root/instar-sync-token
  echo "sync token written to /root/instar-sync-token (fetch with scp, then delete it)"
fi
run adm people
