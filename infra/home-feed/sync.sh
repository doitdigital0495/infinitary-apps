#!/usr/bin/env bash
# Mirrors the fork's published GitHub releases into the folder the home serves
# as its update source: feeds/ and releases/v<version>/, newest three versions.
#
# Order is the safety property. A release is downloaded, checked against its
# own SHA256SUMS and unpacked in $BASE/staging, outside the served folder, and
# only then renamed into place (same filesystem, so a rename is atomic). The
# feed is renamed last, so it never names a release folder that is not there,
# and anything refused leaves the served folder exactly as it was.
#
# A release that carries the Android app (infinitary-<version>-android.apk, a
# file of its own beside the archive) also replaces android/infinitary.apk, the
# phone's install address, when it is newer than every version already on disk:
# the file is checked against SHA256SUMS like the packages and renamed over the
# one served, taking over from a hand-placed file. A release built before the
# app joined the releases lists no such file and leaves the served one alone.
#
# A release whose SHA256SUMS lists the Linux AppImage carries it in the archive
# with its .sha256, for a paired Linux computer that keeps an AppImage; an
# earlier release lists none and its archive may hold none.
set -euo pipefail
umask 022

REPO=${HOME_FEED_REPO:-doitdigital0495/infinitary-apps}
BASE=${HOME_FEED_BASE:-$HOME/infinitary-fork}
API=${HOME_FEED_API:-https://api.github.com}
# Asset URLs are built from the tag and asset name, never read from the API
# answer, so a release cannot point the fetch at another host.
PREFIX=${HOME_FEED_DOWNLOAD_PREFIX:-https://github.com/$REPO/releases/download/}
PROTO=${HOME_FEED_PROTO:-=https}
KEEP=3
# The download names a release made after the rename carries (packaging/brand.json).
BRAND_FILE_STEM=${HOME_FEED_BRAND_FILE_STEM:-Miko-Crew}

ROOT=$BASE/downloads
ANDROID=$ROOT/android/infinitary.apk
STAGING=$BASE/staging
STATE=$BASE/state
NUM='(0|[1-9][0-9]*)'
VERSION_RE="^$NUM\\.$NUM\\.$NUM-alpha\\.$NUM\$"

log() { printf '%s\n' "$*" >&2; }

case $(realpath -m -- "$BASE")/ in
  "$(realpath -m -- "${XDG_CONFIG_HOME:-$HOME/.config}/infinitary")"/*) log "Refusing: $BASE lies inside the app's data folder"; exit 2 ;;
esac

mkdir -p "$ROOT/feeds" "$ROOT/releases" "$STAGING" "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || { log "Another sync is running"; exit 0; }
find "$STAGING" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +

# curl runs with the lock's descriptor closed (9>&-) so a curl that outlives a
# killed sync cannot keep the next sync out.
# A fork version is X.Y.Z-alpha.N with N >= 9001 (docs/alpha.md, "Fork releases").
is_fork_version() {
  [[ $1 =~ $VERSION_RE ]] && (( 10#${1##*-alpha.} >= 9001 ))
}

# Prints the versions of stdin, oldest first.
sort_versions() {
  sed -E 's/^(.*)-alpha\.([0-9]+)$/\1.\2 &/' | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n | cut -d' ' -f2
}

api_get() {
  local auth=()
  [[ -n ${GH_TOKEN:-} ]] && auth=(-H "Authorization: Bearer $GH_TOKEN")
  curl --fail --silent --show-error --location --proto "$PROTO" --proto-redir "$PROTO" \
    --max-time 60 --retry 2 -H 'Accept: application/vnd.github+json' "${auth[@]}" "$1" 9>&-
}

download() {
  curl --fail --silent --show-error --location --proto "$PROTO" --proto-redir "$PROTO" \
    --max-time 3600 --retry 2 -o "$2" "$1" 9>&-
}

sums_entry() { # sums-file name
  awk -v n="$2" '$2 == n {print $1}' "$1"
}

# exit, not return: the caller runs this in a subshell inside an if, where set -e is off.
fail() { log "Refused v$VERSION: $*"; exit 1; }

# Downloads, checks and unpacks one version into $work/tree. Touches nothing served.
fetch_and_check() {
  local work=$1 v=$VERSION tag="v$VERSION" name base
  base="${PREFIX}${tag}/"
  local archive="infinitary-$v-downloads.tar.gz"
  local deb exe zip appimage="infinitary-$v-linux-x86_64.AppImage"
  local apk="infinitary-$v-android.apk"
  mkdir -p "$work/dl" "$work/tree"
  for name in SHA256SUMS fork-release-manifest.json "$archive"; do
    download "$base$name" "$work/dl/$name" || fail "could not download $name"
  done
  local sums="$work/dl/SHA256SUMS" line seen=""
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[0-9a-f]{64}\ \ [A-Za-z0-9._-]+$ ]] || fail "malformed SHA256SUMS line"
    name=${line:66}
    [[ " $seen " != *" $name "* ]] || fail "SHA256SUMS names $name twice"
    seen="$seen $name"
  done < "$sums"
  for name in "$archive" fork-release-manifest.json; do
    [[ -n $(sums_entry "$sums" "$name") ]] || fail "SHA256SUMS has no entry for $name"
    [[ $(sha256sum < "$work/dl/$name" | cut -d' ' -f1) == "$(sums_entry "$sums" "$name")" ]] \
      || fail "$name does not match SHA256SUMS"
  done
  jq -e --arg v "$v" '.version == $v and .tag == ("v" + $v)' "$work/dl/fork-release-manifest.json" >/dev/null \
    || fail "the manifest names another version"
  # A release made after the rename carries the name setting's download names
  # (packaging/brand.json); an earlier one carries the Infinitary names. The
  # manifest says which, and a release mixing the two is refused below.
  if jq -e --arg d "$BRAND_FILE_STEM-$v-windows-x64-setup.exe" '[.files[].name] | index($d) != null' \
    "$work/dl/fork-release-manifest.json" >/dev/null; then
    deb="infinitary-$v-linux-amd64.deb"
    exe="$BRAND_FILE_STEM-$v-windows-x64-setup.exe"
    zip="$BRAND_FILE_STEM-$v-windows-x64.zip"
  else
    deb="infinitary-$v-linux-amd64.deb"
    exe="Infinitary-$v-windows-x64-setup.exe"
    zip="Infinitary-$v-windows-x64.zip"
  fi
  local packages=("$deb" "$exe" "$zip")
  [[ -z $(sums_entry "$sums" "$appimage") ]] || packages+=("$appimage")
  # Every package and the archive must be listed, each with a real digest.
  jq -e '
      (.files | type == "array")
      and all(.files[]; (.name | type == "string") and (.sha256 | type == "string" and test("^[0-9a-f]{64}$")))
      and ([.files[].name] as $n | all($ARGS.positional[]; . as $want | $n | index($want) != null))' \
    "$work/dl/fork-release-manifest.json" --args "$archive" "${packages[@]}" >/dev/null \
    || fail "the manifest does not list the archive and packages with digests"
  local mline
  while IFS= read -r mline; do
    [[ $(sums_entry "$sums" "${mline#* }") == "${mline%% *}" ]] \
      || fail "the manifest and SHA256SUMS disagree on ${mline#* }"
  done < <(jq -r '.files[] | "\(.sha256) \(.name)"' "$work/dl/fork-release-manifest.json")

  # Only these paths may unpack: no link, device, absolute or parent path.
  local want got listing types
  want=$({ echo feeds/infinitary-builds.json
    for name in "${packages[@]}"; do printf '%s\n' "releases/v$v/$name" "releases/v$v/$name.sha256"; done
  } | LC_ALL=C sort)
  listing=$(tar -tzf "$work/dl/$archive") || fail "the archive does not list"
  got=$(grep -v '/$' <<< "$listing" | LC_ALL=C sort || true)
  [[ $got == "$want" ]] || fail "the archive holds other paths than feeds/ and releases/v$v/"
  # Folders may only be the three that hold those files.
  [[ -z $(grep '/$' <<< "$listing" | grep -vxF -e feeds/ -e releases/ -e "releases/v$v/" || true) ]] \
    || fail "the archive holds other folders than feeds/ and releases/v$v/"
  types=$(tar -tvzf "$work/dl/$archive") || fail "the archive does not list"
  [[ -z $(grep -v '^[-d]' <<< "$types" || true) ]] || fail "the archive holds a link or special file"
  tar -xzf "$work/dl/$archive" -C "$work/tree" --no-same-owner --no-same-permissions \
    || fail "the archive does not unpack"

  local file digest feed="$work/tree/feeds/infinitary-builds.json"
  for file in "${packages[@]}"; do
    digest=$(sums_entry "$sums" "$file")
    [[ -n $digest ]] || fail "SHA256SUMS has no entry for $file"
    [[ $(sha256sum < "$work/tree/releases/$tag/$file" | cut -d' ' -f1) == "$digest" ]] \
      || fail "$file does not match SHA256SUMS"
    printf '%s  %s\n' "$digest" "$file" | cmp -s - "$work/tree/releases/$tag/$file.sha256" \
      || fail "$file.sha256 does not match SHA256SUMS"
  done
  [[ $(sha256sum < "$feed" | cut -d' ' -f1) == "$(sums_entry "$sums" infinitary-builds.json)" ]] \
    || fail "the feed does not match SHA256SUMS"
  jq -e --arg v "$v" --arg deb "$(sums_entry "$sums" "$deb")" --arg exe "$(sums_entry "$sums" "$exe")" \
    --arg zip "$(sums_entry "$sums" "$zip")" --arg appimage "$(sums_entry "$sums" "$appimage")" '
      .schemaVersion == 1 and .channels.alpha.version == $v
      and .channels.alpha.systems.linux.x64.deb.sha256 == $deb
      and .channels.alpha.systems.windows.x64.exe.sha256 == $exe
      and .channels.alpha.systems.windows.x64.zip.sha256 == $zip
      and (.channels.alpha.systems.linux.x64.appimage.sha256 // "") == $appimage' "$feed" >/dev/null \
    || fail "the feed does not match this release"
  # Only a release whose SHA256SUMS lists the Android file carries it; then the manifest must list it too and
  # the file must match its line, or the whole release is refused.
  if [[ -n $(sums_entry "$sums" "$apk") ]]; then
    jq -e --arg a "$apk" '[.files[].name] | index($a) != null' "$work/dl/fork-release-manifest.json" >/dev/null \
      || fail "the manifest does not list $apk"
    download "$base$apk" "$work/dl/$apk" || fail "could not download $apk"
    [[ $(sha256sum < "$work/dl/$apk" | cut -d' ' -f1) == "$(sums_entry "$sums" "$apk")" ]] \
      || fail "$apk does not match SHA256SUMS"
  fi
  chmod -R u=rwX,go=rX "$work/tree"
}

# Whether $1 sorts after every version on disk, so an older release retried later never replaces a newer file.
newer_than_installed() {
  local newest
  newest=$(installed_versions | tail -n 1)
  [[ -z $newest || $(printf '%s\n%s\n' "$newest" "$1" | sort_versions | tail -n 1) == "$1" ]]
}

# Renames the checked Android file and its sidecar over the served ones, the file first. The release's SHA256SUMS
# is kept in state/ so check.sh reads the served file against the line that vouched for it.
place_android() { # work version
  local work=$1 v=$2 apk="infinitary-$2-android.apk" digest
  digest=$(sums_entry "$work/dl/SHA256SUMS" "$apk")
  mkdir -p "$ROOT/android"
  cp "$work/dl/SHA256SUMS" "$STATE/android-sums.new"
  mv -f "$STATE/android-sums.new" "$STATE/android-sums"
  printf '%s\n' "$v" > "$STATE/android-version.new"
  mv -f "$STATE/android-version.new" "$STATE/android-version"
  mv "$work/dl/$apk" "$STAGING/android.apk.new"
  printf '%s  infinitary.apk\n' "$digest" > "$STAGING/android.apk.sha256.new"
  chmod 644 "$STAGING/android.apk.new" "$STAGING/android.apk.sha256.new"
  mv -f "$STAGING/android.apk.new" "$ANDROID"
  mv -f "$STAGING/android.apk.sha256.new" "$ANDROID.sha256"
  log "The Android file now is v$v's"
}

installed_versions() {
  local d
  for d in "$ROOT"/releases/v*; do
    if [[ -d $d ]]; then basename "$d" | cut -c2-; fi
  done | sort_versions
}

FAILED=()
LISTING=$STAGING/releases.json
if ! api_get "$API/repos/$REPO/releases?per_page=100" > "$LISTING"; then
  log "Could not list releases of $REPO"
  FAILED+=("listing")
  TARGETS=""
else
  TARGETS=$(jq -r '.[] | select(.draft == false) | .tag_name | select(startswith("v")) | .[1:]' "$LISTING" \
    | while IFS= read -r v; do if is_fork_version "$v"; then echo "$v"; fi; done | sort_versions | tail -n "$KEEP")
fi

rm -f -- "$LISTING"
for VERSION in $TARGETS; do
  [[ -d $ROOT/releases/v$VERSION ]] && continue
  work=$(mktemp -d "$STAGING/v$VERSION.XXXXXX")
  if (fetch_and_check "$work"); then
    if [[ -f $work/dl/infinitary-$VERSION-android.apk ]] && newer_than_installed "$VERSION"; then
      place_android "$work" "$VERSION"
    fi
    cp "$work/tree/feeds/infinitary-builds.json" "$STATE/feed-v$VERSION.json.new"
    mv -f "$STATE/feed-v$VERSION.json.new" "$STATE/feed-v$VERSION.json"
    mv "$work/tree/releases/v$VERSION" "$ROOT/releases/v$VERSION"
    log "Installed v$VERSION"
  else
    FAILED+=("$VERSION")
  fi
  rm -rf -- "$work"
done

NEWEST=$(installed_versions | tail -n 1)
if [[ -n $NEWEST && -f $STATE/feed-v$NEWEST.json ]] \
  && ! cmp -s "$STATE/feed-v$NEWEST.json" "$ROOT/feeds/infinitary-builds.json"; then
  cp "$STATE/feed-v$NEWEST.json" "$STAGING/feed.new"
  mv -f "$STAGING/feed.new" "$ROOT/feeds/infinitary-builds.json"
  log "The feed now names v$NEWEST"
fi

# Prune only after the feed names the newest version.
COUNT=$(installed_versions | wc -l)
if (( COUNT > KEEP )); then
  installed_versions | head -n "$(( COUNT - KEEP ))" | while IFS= read -r v; do
    mv "$ROOT/releases/v$v" "$STAGING/pruned-v$v"
    rm -rf -- "$STAGING/pruned-v$v"
    rm -f -- "$STATE/feed-v$v.json"
    log "Removed v$v"
  done
fi

ok=true
(( ${#FAILED[@]} == 0 )) || ok=false
jq -n --argjson ok "$ok" --arg newest "$NEWEST" --arg at "$(date -u +%s)" --arg failed "${FAILED[*]:-}" \
  '{ok: $ok, atEpoch: ($at | tonumber), newest: $newest, failed: ($failed | split(" ") | map(select(. != "")))}' \
  > "$STATE/last-sync.json.new"
mv -f "$STATE/last-sync.json.new" "$STATE/last-sync.json"
$ok
