#!/usr/bin/env bash
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo 'A privileged policy read is required' >&2; exit 1; }
[[ $# == 1 && ( $1 == --dry-run || $1 == --install ) ]] || { echo 'Usage: verify-sudo.sh --dry-run|--install' >&2; exit 2; }
account=$(getent passwd fork-ci)
IFS=: read -r name _ uid gid _ home _ <<< "$account"
[[ $name == fork-ci && $uid =~ ^[0-9]+$ && $uid -ne 0 && $gid =~ ^[0-9]+$ && $home == /* ]] || { echo 'The dedicated account is unavailable' >&2; exit 1; }
read -r -a groups <<< "$(id -G fork-ci)"
[[ ${#groups[@]} == 1 && ${groups[0]} == "$gid" ]] || { echo 'The dedicated account has supplementary groups' >&2; exit 1; }
policy=$(LC_ALL=C /usr/bin/sudo -n -l -U fork-ci)
[[ $policy =~ ^User\ fork-ci\ is\ not\ allowed\ to\ run\ sudo\ on\ [^[:space:]]+\.$ ]] || { echo 'The dedicated account may have sudo rights, or policy could not be verified' >&2; exit 1; }
runtime=/run/user/$uid
[[ -d $runtime && ! -L $runtime && $(stat -c '%u' "$runtime") == "$uid" ]] || { echo 'The dedicated user runtime is unavailable' >&2; exit 1; }
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ -f $bundle/setup.sh && ! -L $bundle/setup.sh ]] || { echo 'The bundle is unavailable' >&2; exit 1; }
marker=/run/infinitary-fork-ci-policy
mkdir -m 755 "$marker" || { echo 'A policy verification is already in progress' >&2; exit 1; }
cleanup() { rm -f -- "$marker/uid"; rmdir -- "$marker"; }
trap cleanup EXIT
started=$(awk '{print $22}' "/proc/$$/stat")
[[ $started =~ ^[0-9]+$ ]]
printf '%s %s %s\n' "$uid" "$$" "$started" > "$marker/uid"
chmod 644 "$marker/uid"
/usr/sbin/runuser -u fork-ci -- env -i HOME="$home" USER=fork-ci LOGNAME=fork-ci XDG_RUNTIME_DIR="$runtime" PATH=/usr/bin:/bin LANG=C.UTF-8 bash "$bundle/setup.sh" "$1"
