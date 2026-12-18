#!/usr/bin/env bash
# Checks the home feed: the timer runs, the last sync succeeded recently, and
# the served folder holds a consistent feeds/ and releases/v<version>/ tree.
# With --url <base>, also reads the feed back from the served address.
# Exits 0 when every check passes and 1 otherwise; prints one line per check.
set -uo pipefail

BASE=${HOME_FEED_BASE:-$HOME/infinitary-fork}
UNIT=${HOME_FEED_UNIT:-infinitary-fork-home-feed}
MAX_AGE=${HOME_FEED_MAX_AGE:-2700}
ROOT=$BASE/downloads
bad=0
url=""
while (( $# )); do
  case $1 in
    --url) url=${2:?--url needs an address}; shift 2 ;;
    *) echo "Usage: check.sh [--url https://<home's tailnet name>/]" >&2; exit 2 ;;
  esac
done

ok() { echo "ok:   $*"; }
no() { echo "FAIL: $*"; bad=1; }

if [[ ${HOME_FEED_NO_SYSTEMD:-} != 1 ]]; then
  [[ $(systemctl --user is-enabled "$UNIT.timer" 2>/dev/null) == enabled ]] && ok "timer enabled" || no "timer $UNIT.timer is not enabled"
  [[ $(systemctl --user is-active "$UNIT.timer" 2>/dev/null) == active ]] && ok "timer active" || no "timer $UNIT.timer is not active"
  [[ $(systemctl --user is-failed "$UNIT.service" 2>/dev/null) == failed ]] && no "$UNIT.service failed on its last run" || ok "service not failed"
fi

last=$BASE/state/last-sync.json
if [[ -f $last ]]; then
  age=$(( $(date +%s) - $(jq -r .atEpoch "$last") ))
  [[ $(jq -r .ok "$last") == true ]] && ok "last sync succeeded" || no "last sync refused: $(jq -r '.failed | join(" ")' "$last")"
  (( age <= MAX_AGE )) && ok "last sync ${age}s ago" || no "last sync ${age}s ago, over ${MAX_AGE}s"
else
  no "no sync has run yet ($last is missing)"
fi

feed=$ROOT/feeds/infinitary-builds.json
if [[ ! -d $ROOT ]]; then
  no "no served folder at $ROOT"
elif [[ ! -f $feed ]]; then
  no "no feed at $feed"
else
  version=$(jq -r '.channels.alpha.version // empty' "$feed")
  [[ -n $version ]] && ok "feed names $version" || no "feed has no alpha version"
  newest=$(for d in "$ROOT"/releases/v*; do if [[ -d $d ]]; then basename "$d" | cut -c2-; fi; done \
    | sed -E 's/^(.*)-alpha\.([0-9]+)$/\1.\2 &/' | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n | cut -d' ' -f2 | tail -n 1)
  [[ $newest == "$version" ]] && ok "feed names the newest folder" || no "newest folder is v$newest, feed names v$version"

  count=0
  for d in "$ROOT"/releases/v*; do
    [[ -d $d ]] || continue
    count=$((count + 1))
    files=0
    folder_ok=1
    for sidecar in "$d"/*.sha256; do
      [[ -f $sidecar ]] || continue
      files=$((files + 1))
      if ! (cd "$d" && sha256sum --strict -c "$(basename "$sidecar")" >/dev/null 2>&1); then
        no "$(basename "$d")/$(basename "${sidecar%.sha256}") does not match its sidecar"
        folder_ok=0
      fi
    done
    if (( files != 3 )); then no "$(basename "$d") has $files sidecars, expected 3"; folder_ok=0; fi
    (( folder_ok )) && ok "$(basename "$d") holds 3 checked files"
  done
  (( count >= 1 && count <= 3 )) && ok "$count release folders" || no "$count release folders, expected 1 to 3"
  leftovers=$(find "$ROOT" -name '.*' | head -n 1)
  [[ -z $leftovers ]] && ok "no hidden leftovers in the served folder" || no "hidden file in the served folder: $leftovers"
fi

if [[ -n $url ]]; then
  served=$(mktemp)
  if [[ -f $feed ]] && curl --fail --silent --show-error --max-time 30 -o "$served" "${url%/}/feeds/infinitary-builds.json" \
    && [[ -s $served ]] && cmp -s "$served" "$feed"; then
    ok "served feed equals the folder's"
  else
    no "the feed at $url differs, is empty or cannot be read"
  fi
  rm -f "$served"
fi
exit $bad
