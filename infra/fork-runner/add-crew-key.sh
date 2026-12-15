#!/usr/bin/env bash
set -Eeuo pipefail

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
image=$record/home.img
state=$record/crew-key
keydir=/etc/ssh/infinitary-fork-ci
keys=$keydir/authorized_keys
dropin=/etc/ssh/sshd_config.d/50-infinitary-fork-ci.conf

# The account and disk must be the ones provisioning recorded. Any other account, or any
# other mount at the home path, is refused before anything changes.
check_account() {
  [[ -d $record && ! -L $record && $(stat -c '%u:%a' "$record") == 0:700 ]] || { echo 'No owned provisioning record exists' >&2; exit 1; }
  [[ -f $record/uid && ! -L $record/uid ]] || { echo 'The provisioning record names no account' >&2; exit 1; }
  getent passwd fork-ci >/dev/null || { echo 'The fork-ci account does not exist; run provision.sh first' >&2; exit 1; }
  [[ $(id -u fork-ci) == "$(cat -- "$record/uid")" ]] || { echo 'fork-ci is not the recorded account' >&2; exit 1; }
  [[ $(getent passwd fork-ci | cut -d: -f6) == "$home" ]] || { echo 'The fork-ci home does not match the record' >&2; exit 1; }
  mountpoint -q "$home" || { echo 'The fork-ci home is not mounted' >&2; exit 1; }
  source=$(findmnt -n -o SOURCE --mountpoint "$home")
  [[ $source == /dev/loop* && $(losetup -n -O BACK-FILE "$source") == "$image" ]] || { echo 'The fork-ci home is not the recorded disk image' >&2; exit 1; }
}

# Each step writes its marker before it acts, and a marker is removed only after its undo
# succeeds. A failed undo therefore leaves a record that the next --remove retries.
undo() {
  if [[ -f $state/dropin ]]; then
    rm -f -- "$dropin"
    if ! { sshd -t && systemctl reload ssh; }; then
      echo 'sshd did not reload without the crew drop-in; the record is kept, so run --remove again' >&2
      return 1
    fi
    rm -f -- "$state/dropin"
  fi
  if [[ -f $state/keys ]]; then
    if [[ -e $keys || -L $keys ]]; then
      [[ -f $keys && ! -L $keys && $(cat -- "$keys") == "restrict $(cat -- "$state/key")" ]] \
        || { echo "$keys no longer holds only the recorded crew key; refusing to remove it" >&2; return 1; }
      rm -f -- "$keys"
    fi
    rmdir -- "$keydir" 2>/dev/null || true
    rm -f -- "$state/keys"
  fi
  if [[ -f $state/shell ]]; then
    previous=$(cat -- "$state/shell")
    if [[ $(getent passwd fork-ci | cut -d: -f7) != "$previous" ]]; then usermod -s "$previous" fork-ci; fi
    rm -f -- "$state/shell"
  fi
  rm -f -- "$state/key"
  rmdir -- "$state" 2>/dev/null || true
}

rollback() {
  trap - ERR
  echo 'Adding the crew key failed; rolling back' >&2
  if ! undo; then echo 'Rollback is incomplete; run add-crew-key.sh --remove to finish it' >&2; fi
  exit 1
}

check_account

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
[[ ! -e $keydir && ! -L $keydir ]] || { echo "$keydir already exists; refusing to reuse it" >&2; exit 1; }
[[ ! -e $dropin && ! -L $dropin ]] || { echo "$dropin already exists; refusing to overwrite it" >&2; exit 1; }
[[ ! -e $home/.ssh/authorized_keys && ! -L $home/.ssh/authorized_keys ]] || { echo 'fork-ci already has a home authorized_keys; refusing to change its key sources' >&2; exit 1; }
grep -q -E '^Include /etc/ssh/sshd_config.d/\*\.conf' /etc/ssh/sshd_config || { echo 'sshd does not include sshd_config.d; this script will not change sshd' >&2; exit 1; }

# sshd's effective policy for fork-ci. An unreadable policy stops the install before any change.
policy=$(sshd -T -C user=fork-ci,host=localhost,addr=127.0.0.1 2>/dev/null) || { echo "sshd cannot report its policy for fork-ci; nothing changed" >&2; exit 1; }
if grep -q -E '^authorizedkeyscommand ' <<<"$policy" && ! grep -q -E '^authorizedkeyscommand none$' <<<"$policy"; then
  echo 'sshd runs an AuthorizedKeysCommand for fork-ci; refusing to change its key sources' >&2; exit 1
fi
if allowed=$(grep -E '^allowusers ' <<<"$policy"); then
  grep -q -E '(^| )fork-ci( |$)' <<<"$allowed" || { echo 'sshd AllowUsers does not allow fork-ci' >&2; exit 1; }
fi
if allowed=$(grep -E '^allowgroups ' <<<"$policy"); then
  groups_list=$(id -Gn fork-ci | tr ' ' '\n')
  match=false
  while IFS= read -r group; do
    if grep -q -E "(^| )$group( |$)" <<<"${allowed#allowgroups }"; then match=true; fi
  done <<<"$groups_list"
  [[ $match == true ]] || { echo 'sshd AllowGroups does not allow any group of fork-ci' >&2; exit 1; }
fi

current_shell=$(getent passwd fork-ci | cut -d: -f7)
echo "Current: fork-ci shell is $current_shell; sshd reads $(grep -E '^authorizedkeysfile ' <<<"$policy" || echo 'no AuthorizedKeysFile line')."

if [[ $mode == --dry-run ]]; then
  echo "Would set fork-ci's shell to /bin/bash."
  echo "Would create $keydir exclusively and write one restricted key to $keys."
  echo "Would add $dropin for user fork-ci only, validate with sshd -t, reload ssh, and check sshd's effective policy."
  echo 'Dry run only; nothing changed.'
  exit 0
fi

[[ $mode == --install ]] || { echo "$usage" >&2; exit 2; }
trap rollback ERR
install -d -m 700 -- "$state"
printf '%s\n' "$key" > "$state/key"
chmod 600 "$state/key"
printf '%s\n' "$current_shell" > "$state/shell"
chmod 600 "$state/shell"
usermod -s /bin/bash fork-ci

mkdir -m 755 -- "$keydir"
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
sshd -t
systemctl reload ssh
effective=$(sshd -T -C user=fork-ci,host=localhost,addr=127.0.0.1)
grep -q -F -x "authorizedkeysfile $keys" <<<"$effective" || { echo 'sshd does not read the crew key file for fork-ci' >&2; false; }
trap - ERR
echo "Crew key added to fork-ci. sshd reads $keys for fork-ci."
