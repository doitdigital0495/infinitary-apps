#!/usr/bin/env bash
# Removes the home feed's service, timer and installed scripts. Leaves the
# served folder and its state in place, so updates keep serving; delete
# $HOME/infinitary-fork by hand to drop them. Safe to run again.
set -euo pipefail

UNIT=${HOME_FEED_UNIT:-infinitary-fork-home-feed}
BIN=${HOME_FEED_BIN:-$HOME/.local/share/$UNIT/bin}
UNITS=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user

systemctl --user disable --now "$UNIT.timer" 2>/dev/null || true
systemctl --user stop "$UNIT.service" 2>/dev/null || true
rm -f -- "$UNITS/$UNIT.timer" "$UNITS/$UNIT.service" "$BIN/sync.sh" "$BIN/check.sh"
rmdir -- "$BIN" "$(dirname -- "$BIN")" 2>/dev/null || true
systemctl --user daemon-reload
systemctl --user reset-failed "$UNIT.service" 2>/dev/null || true
echo "Removed $UNIT; the downloads folder is untouched"
