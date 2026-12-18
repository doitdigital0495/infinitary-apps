#!/usr/bin/env bash
# Installs the home feed as a systemd user service and timer for the account
# that runs it. Needs no sudo and touches no app data folder. Safe to run again.
#   install.sh [--no-start]
set -euo pipefail

BASE=${HOME_FEED_BASE:-$HOME/infinitary-fork}
UNIT=${HOME_FEED_UNIT:-infinitary-fork-home-feed}
SRC=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
BIN=${HOME_FEED_BIN:-$HOME/.local/share/$UNIT/bin}
UNITS=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
start=true
[[ ${1:-} == --no-start ]] && start=false

[[ $(id -u) != 0 ]] || { echo "Run as the account that serves the folder, not root" >&2; exit 2; }
case $(realpath -m -- "$BASE")/ in
  "$(realpath -m -- "$HOME/.config/infinitary")"/*) echo "Refusing: $BASE lies inside the app's data folder" >&2; exit 2 ;;
esac
for tool in curl jq tar sha256sum flock systemctl; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
systemctl --user show-environment >/dev/null || { echo "No systemd user manager for this account" >&2; exit 1; }

mkdir -p "$BIN" "$UNITS" "$BASE/downloads/feeds" "$BASE/downloads/releases" "$BASE/state" "$BASE/staging"
for script in sync.sh check.sh; do
  cp "$SRC/$script" "$BIN/.$script.new"
  chmod 755 "$BIN/.$script.new"
  mv -f "$BIN/.$script.new" "$BIN/$script"
done

env_lines=""
for name in HOME_FEED_REPO HOME_FEED_BASE HOME_FEED_API HOME_FEED_DOWNLOAD_PREFIX HOME_FEED_PROTO; do
  [[ -z ${!name:-} ]] || env_lines+="Environment=\"$name=${!name}\""$'\n'
done

cat > "$UNITS/$UNIT.service" <<UNIT_EOF
[Unit]
Description=Mirror the fork's published releases into the home's update folder

[Service]
Type=oneshot
${env_lines}ExecStart=$BIN/sync.sh
Nice=10
IOSchedulingClass=idle
TimeoutStartSec=2h
NoNewPrivileges=yes
PrivateTmp=yes
UNIT_EOF

cat > "$UNITS/$UNIT.timer" <<UNIT_EOF
[Unit]
Description=Check the fork's releases every 15 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=15min
RandomizedDelaySec=60
AccuracySec=1min

[Install]
WantedBy=timers.target
UNIT_EOF

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT.timer"
$start && systemctl --user start --no-block "$UNIT.service"
echo "Installed $UNIT: timer every 15 minutes, folder $BASE/downloads"
if [[ $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null) != yes ]]; then
  echo "Note: lingering is off, so the timer stops when the account logs out (loginctl enable-linger $(id -un))" >&2
fi
