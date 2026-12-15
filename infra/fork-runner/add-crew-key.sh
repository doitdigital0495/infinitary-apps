#!/usr/bin/env bash
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo 'Adding the crew key requires a separately approved privileged command' >&2; exit 1; }
usage='Usage: add-crew-key.sh --dry-run|--install "ssh-ed25519 KEY COMMENT" | --remove'
case ${1-} in
  --dry-run|--install) [[ $# == 2 ]] || { echo "$usage" >&2; exit 2; } ;;
  --remove) [[ $# == 1 ]] || { echo "$usage" >&2; exit 2; } ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
mode=$1
record=/var/lib/infinitary-fork-ci-provision
home=/var/lib/infinitary-fork-ci-home
keyfile=$record/crew-key
shellfile=$record/crew-key-shell

getent passwd fork-ci >/dev/null || { echo 'The fork-ci account does not exist; run provision.sh first' >&2; exit 1; }
[[ $(getent passwd fork-ci | cut -d: -f6) == "$home" ]] || { echo 'The fork-ci home does not match the record' >&2; exit 1; }
mountpoint -q "$home" || { echo 'The fork-ci home is not mounted' >&2; exit 1; }
[[ -d $record && ! -L $record && $(stat -c '%u:%a' "$record") == 0:700 ]] || { echo 'No owned provisioning record exists' >&2; exit 1; }
[[ ! -L $home/.ssh ]] || { echo 'The fork-ci .ssh path is a symlink' >&2; exit 1; }

if [[ $mode == --remove ]]; then
  [[ -f $keyfile && ! -L $keyfile ]] || { echo 'No crew key was added by this script' >&2; exit 1; }
  previous=$(cat -- "$shellfile" 2>/dev/null || echo /usr/sbin/nologin)
  if [[ $(getent passwd fork-ci | cut -d: -f7) != "$previous" ]]; then usermod -s "$previous" fork-ci; fi
  rm -f -- "$home/.ssh/authorized_keys"
  rmdir --ignore-fail-on-non-empty -- "$home/.ssh" 2>/dev/null || true
  rm -f -- "$keyfile" "$shellfile"
  echo 'Crew key removed from fork-ci; its shell is restored.'
  exit 0
fi

key=$2
[[ $key != *$'\n'* && $key != *$'\r'* ]] || { echo 'The key must be one line' >&2; exit 1; }
tmp=$(mktemp)
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "$key" > "$tmp"
[[ $(awk 'END {print NR}' "$tmp") == 1 && $(awk '{print $1}' "$tmp") == ssh-ed25519 ]] || { echo 'The key must be a single ssh-ed25519 public key' >&2; exit 1; }
ssh-keygen -l -f "$tmp" >/dev/null 2>&1 || { echo 'The key does not parse' >&2; exit 1; }
[[ ! -e $keyfile && ! -L $keyfile ]] || { echo 'A crew key is already recorded; remove it first' >&2; exit 1; }

if sshd -T 2>/dev/null | grep -q -E '^(allowusers|allowgroups) '; then
  sshd -T 2>/dev/null | grep -q -E '^allowusers .*\bfork-ci\b' || { echo 'sshd limits logins and does not allow fork-ci' >&2; exit 1; }
fi

echo "Would set fork-ci's shell to /bin/bash (was $(getent passwd fork-ci | cut -d: -f7))."
echo "Would write one restricted authorized key for fork-ci under $home/.ssh (no forwarding, no pty)."
[[ $mode == --install ]] || { echo 'Dry run only; nothing changed.'; exit 0; }

printf '%s\n' "$(getent passwd fork-ci | cut -d: -f7)" > "$shellfile"
chmod 600 "$shellfile"
printf '%s\n' "$key" > "$keyfile"
chmod 600 "$keyfile"
usermod -s /bin/bash fork-ci
install -d -m 700 -o fork-ci -g fork-ci "$home/.ssh"
printf 'restrict %s\n' "$key" > "$home/.ssh/authorized_keys"
chown fork-ci:fork-ci "$home/.ssh/authorized_keys"
chmod 600 "$home/.ssh/authorized_keys"
echo 'Crew key added to fork-ci.'
