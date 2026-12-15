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
ssh_dir=$home/.ssh
keys=$ssh_dir/authorized_keys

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
  if [[ -f $state/keys ]]; then
    if [[ -e $keys || -L $keys ]]; then
      [[ -f $keys && ! -L $keys && ! -L $ssh_dir && $(cat -- "$keys") == "restrict $(cat -- "$state/key")" ]] \
        || { echo "$keys no longer holds only the recorded crew key; refusing to remove it" >&2; return 1; }
      rm -f -- "$keys"
    fi
    rm -f -- "$state/keys"
  fi
  if [[ -f $state/ssh-dir ]]; then
    if [[ -d $ssh_dir && ! -L $ssh_dir ]]; then
      rmdir -- "$ssh_dir" || { echo "$ssh_dir is not empty; leaving it and keeping the record" >&2; return 1; }
    fi
    rm -f -- "$state/ssh-dir"
  fi
  if [[ -f $state/shell ]]; then
    previous=$(cat -- "$state/shell")
    if [[ $(getent passwd fork-ci | cut -d: -f7) != "$previous" ]]; then usermod -s "$previous" fork-ci; fi
    rm -f -- "$state/shell"
  fi
  rm -f -- "$state/key"
  rmdir -- "$state" 2>/dev/null || true
}

# undo runs with exit-on-error still on: a failed removal stops here and keeps its record,
# so --remove finishes the job.
rollback() {
  trap - ERR
  echo 'Adding the crew key failed; rolling back. If this stops early, run add-crew-key.sh --remove.' >&2
  undo
  echo 'Rolled back: the crew key and shell are restored.' >&2
  exit 1
}

check_account

if [[ $mode == --remove ]]; then
  [[ -d $state ]] || { echo 'No crew key step is recorded; nothing to remove' >&2; exit 1; }
  undo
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

[[ ! -e $state && ! -L $state ]] || { echo 'A crew key step is already recorded; run --remove first' >&2; exit 1; }
[[ ! -L $ssh_dir ]] || { echo "$ssh_dir is a symlink; refusing to use it" >&2; exit 1; }
[[ ! -e $ssh_dir ]] || { echo "$ssh_dir already exists; refusing to change fork-ci's own key files" >&2; exit 1; }

# sshd's effective policy for fork-ci, read the way sshd reads it. An unreadable policy stops
# the install before any change, and a policy that does not read the account's own
# authorized_keys is refused.
policy=$(sshd -T -C user=fork-ci,host=localhost,addr=127.0.0.1 2>/dev/null) || { echo 'sshd cannot report its policy for fork-ci; nothing changed' >&2; exit 1; }
if grep -q -E '^authorizedkeyscommand ' <<<"$policy" && ! grep -q -E '^authorizedkeyscommand none$' <<<"$policy"; then
  echo 'sshd runs an AuthorizedKeysCommand for fork-ci; refusing to change its key sources' >&2; exit 1
fi
grep -q -E '^authorizedkeysfile .*\.ssh/authorized_keys( |$)' <<<"$policy" || { echo 'sshd does not read .ssh/authorized_keys for fork-ci' >&2; exit 1; }
if allowed=$(grep -E '^allowusers ' <<<"$policy"); then
  grep -q -E '(^| )fork-ci( |$)' <<<"$allowed" || { echo 'sshd AllowUsers does not allow fork-ci' >&2; exit 1; }
fi
if allowed=$(grep -E '^allowgroups ' <<<"$policy"); then
  match=false
  while IFS= read -r group; do
    if grep -q -E "(^| )$group( |$)" <<<"${allowed#allowgroups }"; then match=true; fi
  done < <(id -Gn fork-ci | tr ' ' '\n')
  [[ $match == true ]] || { echo 'sshd AllowGroups does not allow any group of fork-ci' >&2; exit 1; }
fi

current_shell=$(getent passwd fork-ci | cut -d: -f7)
if [[ $mode == --dry-run ]]; then
  echo "Would set fork-ci's shell to /bin/bash (now $current_shell)."
  echo "Would create $ssh_dir and $keys as fork-ci, holding one restricted key. No sshd setting changes and no service reload."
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

# The account writes its own key file, so root never writes into the worker-owned home.
# noclobber makes the write fail if a file appeared since the check above.
: > "$state/ssh-dir"
chmod 600 "$state/ssh-dir"
: > "$state/keys"
chmod 600 "$state/keys"
runuser -u fork-ci -- env -i HOME="$home" PATH=/usr/bin:/bin bash -c 'set -Eeuo pipefail; umask 077; mkdir -- "$HOME/.ssh"; set -C; printf "%s\n" "$1" > "$HOME/.ssh/authorized_keys"' bash "restrict $key"
trap - ERR
echo "Crew key added to fork-ci. sshd reads $keys for fork-ci; no service was reloaded."
