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
command -v getfacl >/dev/null && command -v findmnt >/dev/null || { echo 'ACL or mount inspection is unavailable' >&2; exit 1; }
runtime=/run/user/$uid
[[ -d $runtime && ! -L $runtime && $(stat -c '%u' "$runtime") == "$uid" ]] || { echo 'The dedicated user runtime is unavailable' >&2; exit 1; }
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ -f $bundle/setup.sh && ! -L $bundle/setup.sh ]] || { echo 'The bundle is unavailable' >&2; exit 1; }
marker=/run/infinitary-fork-ci-policy
mkdir -m 755 "$marker" || { echo 'A policy verification is already in progress' >&2; exit 1; }
cleanup() { rm -f -- "$marker/uid" "$marker/fleet"; rmdir -- "$marker"; }
trap cleanup EXIT
started=$(awk '{print $22}' "/proc/$$/stat")
[[ $started =~ ^[0-9]+$ ]]
printf '%s %s %s\n' "$uid" "$$" "$started" > "$marker/uid"
chmod 644 "$marker/uid"

# fork-ci cannot stat a Fleet runner folder behind a closed parent, so root inspects each one here.
# setup.sh, which runs unprivileged, only accepts the result recorded in the marker.
range() { awk -F: -v user=fork-ci 'NF == 3 && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ && $1 == user {n++; s=$2; c=$3} END {if (n != 1 || c < 65536) exit 1; print s, s+c}' "/etc/sub$1"; }
read -r uid_start uid_end < <(range uid) || { echo 'Missing or ambiguous subordinate user IDs for fork-ci' >&2; exit 1; }
read -r gid_start gid_end < <(range gid) || { echo 'Missing or ambiguous subordinate group IDs for fork-ci' >&2; exit 1; }
worker_device=$(findmnt -n -o MAJ:MIN --target "$home")
[[ -n $worker_device ]] || { echo 'Cannot identify the dedicated filesystem' >&2; exit 1; }
# Succeeds when a subordinate ID, which the kernel treats as "other" unless an owner, group or ACL entry names it, gets a permission matching $1 on this folder.
admits() {
  local owner group
  read -r owner group < <(stat -c '%u %g' -- "$2")
  getfacl -cnp -- "$2" | awk -F: -v need="$1" -v owner="$owner" -v group="$group" -v us="$uid_start" -v ue="$uid_end" -v gs="$gid_start" -v ge="$gid_end" '
    $3 !~ need {next}
    $1 == "other" {found=1}
    $1 == "user" {id=($2=="" ? owner : $2); if (id ~ /^[0-9]+$/ && id>=us && id<ue) found=1}
    $1 == "group" {id=($2=="" ? group : $2); if (id ~ /^[0-9]+$/ && id>=gs && id<ge) found=1}
    END {exit !found}'
}
mapfile -t units < <(systemctl list-units --all --type=service --plain --no-legend | awk '{print $1}')
: > "$marker/fleet"
for number in 1 2 3 4 5 6; do
  matches=()
  for unit in "${units[@]}"; do [[ $unit == *"fleet-ws-$number.service" ]] && matches+=("$unit"); done
  [[ ${#matches[@]} == 1 ]] || { echo "Cannot identify Fleet runner $number uniquely" >&2; exit 1; }
  directory=$(systemctl show "${matches[0]}" --property=WorkingDirectory --value)
  directory=${directory#!}
  [[ $directory == /* ]] || { echo "Fleet runner $number has no absolute working directory" >&2; exit 1; }
  unit_directory=$directory
  directory=$(realpath -e -- "$directory") && [[ -d $directory ]] || { echo "Cannot inspect Fleet runner $number's directory" >&2; exit 1; }
  if /usr/sbin/runuser -u fork-ci -- test -r "$directory" || /usr/sbin/runuser -u fork-ci -- test -x "$directory"; then
    echo "Fleet runner $number's directory is accessible" >&2; exit 1
  fi
  reach=true
  path=$directory
  while :; do
    if [[ $path == "$directory" ]]; then need='[rx]'; else need='x'; fi
    admits "$need" "$path" || { reach=false; break; }
    [[ $path == / ]] && break
    path=$(dirname -- "$path")
  done
  [[ $reach == false ]] || { echo "Fleet runner $number's directory can be reached by a subordinate ID" >&2; exit 1; }
  fleet_device=$(findmnt -n -o MAJ:MIN --target "$directory")
  [[ -n $fleet_device && $fleet_device != "$worker_device" ]] || { echo "Fleet runner $number shares the worker filesystem" >&2; exit 1; }
  printf '%s %s\n' "$number" "$unit_directory" >> "$marker/fleet"
done
chmod 644 "$marker/fleet"
/usr/sbin/runuser -u fork-ci -- env -i HOME="$home" USER=fork-ci LOGNAME=fork-ci XDG_RUNTIME_DIR="$runtime" PATH=/usr/bin:/bin LANG=C.UTF-8 bash "$bundle/setup.sh" "$1"
