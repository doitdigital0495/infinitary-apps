#!/usr/bin/env bash
# Checks the home feed: the timer runs, the last sync succeeded recently, and
# the served folder holds a consistent feeds/ and releases/v<version>/ tree, and
# android/infinitary.apk is the file its release's SHA256SUMS vouches for.
# With --url <base>, also reads the feed and the Android file back from the served address.
# Exits 0 when every check passes and 1 otherwise; prints one line per check.
set -uo pipefail

BASE=${HOME_FEED_BASE:-$HOME/infinitary-fork}
UNIT=${HOME_FEED_UNIT:-infinitary-fork-home-feed}
MAX_AGE=${HOME_FEED_MAX_AGE:-2700}
ROOT=$BASE/downloads
STATE=$BASE/state
apk=$ROOT/android/infinitary.apk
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
    # A release built with the Linux AppImage holds a fourth file, which the feed names for the newest one.
    expected=3
    if compgen -G "$d/*.AppImage*" >/dev/null || { [[ $(basename "$d") == "v$version" ]] \
      && jq -e '.channels.alpha.systems.linux.x64.appimage' "$feed" >/dev/null; }; then expected=4; fi
    for sidecar in "$d"/*.sha256; do
      [[ -f $sidecar ]] || continue
      files=$((files + 1))
      if ! (cd "$d" && sha256sum --strict -c "$(basename "$sidecar")" >/dev/null 2>&1); then
        no "$(basename "$d")/$(basename "${sidecar%.sha256}") does not match its sidecar"
        folder_ok=0
      fi
    done
    if (( files != expected )); then no "$(basename "$d") has $files sidecars, expected $expected"; folder_ok=0; fi
    (( folder_ok )) && ok "$(basename "$d") holds $expected checked files"
  done
  (( count >= 1 && count <= 3 )) && ok "$count release folders" || no "$count release folders, expected 1 to 3"
  leftovers=$(find "$ROOT" -name '.*' | head -n 1)
  [[ -z $leftovers ]] && ok "no hidden leftovers in the served folder" || no "hidden file in the served folder: $leftovers"
fi

# The Android file: its sidecar and the SHA256SUMS line of the release it came from must name its bytes. A file no sync
# placed, such as the hand-placed first file, has no such line and is checked against its sidecar alone.
if [[ ! -f $apk ]]; then
  no "no Android file at $apk"
else
  digest=$(sha256sum < "$apk" | cut -d' ' -f1)
  if [[ -f $apk.sha256 && $(cut -d' ' -f1 "$apk.sha256") == "$digest" ]]; then
    ok "the Android file matches its sidecar"
  else
    no "the Android file does not match its sidecar"
  fi
  if [[ -f $STATE/android-version && -f $STATE/android-sums ]]; then
    placed=$(cat "$STATE/android-version")
    listed=$(awk -v n="infinitary-$placed-android.apk" '$2 == n {print $1}' "$STATE/android-sums")
    [[ -n $listed && $listed == "$digest" ]] && ok "the Android file is v$placed's, as its SHA256SUMS lists it" \
      || no "the Android file is not the one v$placed's SHA256SUMS lists"
  else
    ok "the Android file was placed by hand, not by a sync"
  fi
fi

if [[ -n $url ]]; then
  served=$(mktemp)
  if [[ -f $feed ]] && curl --fail --silent --show-error --max-time 30 -o "$served" "${url%/}/feeds/infinitary-builds.json" \
    && [[ -s $served ]] && cmp -s "$served" "$feed"; then
    ok "served feed equals the folder's"
  else
    no "the feed at $url differs, is empty or cannot be read"
  fi
  if [[ -f $apk ]] && curl --fail --silent --show-error --max-time 600 -o "$served" "${url%/}/android/infinitary.apk" \
    && [[ -s $served ]] && cmp -s "$served" "$apk"; then
    ok "served Android file equals the folder's"
  else
    no "the Android file at $url differs, is empty or cannot be read"
  fi
  rm -f "$served"
fi
exit $bad
