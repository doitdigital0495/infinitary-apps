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
state=$record/crew-key
keydir=/etc/ssh/infinitary-fork-ci
keys=$keydir/authorized_keys
dropin=/etc/ssh/sshd_config.d/50-infinitary-fork-ci.conf

# Each step writes its marker before it acts, so --remove undoes exactly what started.
# Nothing outside this record is removed, and no file is overwritten.
undo() {
  if [[ -f $state/shell ]]; then
    previous=$(cat -- "$state/shell")
    if [[ $(getent passwd fork-ci | cut -d: -f7) != "$previous" ]]; then usermod -s "$previous" fork-ci; fi
    rm -f -- "$state/shell"
  fi
  if [[ -f $state/dropin ]]; then
    rm -f -- "$dropin" "$state/dropin"
    sshd -t
    systemctl reload ssh
  fi
  if [[ -f $state/keys ]]; then
    rm -f -- "$keys" "$state/keys"
    rmdir --ignore-fail-on-non-empty -- "$keydir" 2>/dev/null || true
  fi
  if [[ -d $state ]]; then rmdir -- "$state"; fi
}

getent passwd fork-ci >/dev/null || { echo 'The fork-ci account does not exist; run provision.sh first' >&2; exit 1; }
[[ $(getent passwd fork-ci | cut -d: -f6) == "$home" ]] || { echo 'The fork-ci home does not match the record' >&2; exit 1; }
[[ -d $record && ! -L $record && $(stat -c '%u:%a' "$record") == 0:700 ]] || { echo 'No owned provisioning record exists' >&2; exit 1; }
grep -q -E '^Include /etc/ssh/sshd_config.d/\*\.conf' /etc/ssh/sshd_config || { echo 'sshd does not include sshd_config.d; this script will not change sshd' >&2; exit 1; }

if [[ $mode == --remove ]]; then
  [[ -d $state ]] || { echo 'No crew key step is recorded; nothing to remove' >&2; exit 1; }
  undo
  echo 'Crew key removed from fork-ci; its shell and sshd setting are restored.'
  exit 0
fi

key=$2
[[ $key != *$'\n'* && $key != *$'\r'* ]] || { echo 'The key must be one line' >&2; exit 1; }
tmp=$(mktemp)
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "$key" > "$tmp"
[[ $(awk 'END {print NR}' "$tmp") == 1 && $(awk '{print $1}' "$tmp") == ssh-ed25519 ]] || { echo 'The key must be a single ssh-ed25519 public key' >&2; exit 1; }
ssh-keygen -l -f "$tmp" >/dev/null 2>&1 || { echo 'The key does not parse' >&2; exit 1; }

[[ ! -e $state && ! -L $state ]] || { echo 'A crew key step is already recorded; run --remove first' >&2; exit 1; }
[[ ! -e $keys && ! -L $keys ]] || { echo "$keys already exists; refusing to overwrite it" >&2; exit 1; }
[[ ! -e $dropin && ! -L $dropin ]] || { echo "$dropin already exists; refusing to overwrite it" >&2; exit 1; }

# Effective values sshd reads for fork-ci today, so the report matches the live config.
effective() { sshd -T -C user=fork-ci,host=localhost,addr=127.0.0.1 2>/dev/null | grep -i -E "^$1 " || echo "$1 (not reported)"; }
current_shell=$(getent passwd fork-ci | cut -d: -f7)
echo "Current: fork-ci shell is $current_shell; $(effective authorizedkeysfile); $(effective allowtcpforwarding)."

if [[ $mode == --dry-run ]]; then
  echo "Would set fork-ci's shell to /bin/bash."
  echo "Would write one restricted key to $keys, root-owned, outside fork-ci's home."
  echo "Would add $dropin for user fork-ci only, validate with sshd -t, and reload ssh."
  echo 'Dry run only; nothing changed.'
  exit 0
fi

install -d -m 700 -- "$state"
printf '%s\n' "$current_shell" > "$state/shell"
chmod 600 "$state/shell"
usermod -s /bin/bash fork-ci

install -d -m 755 -- "$keydir"
: > "$state/keys"
chmod 600 "$state/keys"
printf 'restrict %s\n' "$key" > "$keys"
chmod 644 "$keys"

: > "$state/dropin"
chmod 600 "$state/dropin"
cat > "$dropin" <<EOF
Match User fork-ci
    AuthorizedKeysFile $keys
    PermitTTY no
    PermitUserRC no
Match all
EOF
chmod 644 "$dropin"

if ! sshd -t || ! systemctl reload ssh; then
  echo 'sshd rejected the crew key setting; rolling back' >&2
  undo
  exit 1
fi
if [[ $(effective authorizedkeysfile) != "authorizedkeysfile $keys" ]]; then
  echo 'sshd does not read the crew key file for fork-ci; rolling back' >&2
  undo
  exit 1
fi
echo "Crew key added to fork-ci. sshd reads $keys for fork-ci."
