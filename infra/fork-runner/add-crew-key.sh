#!/usr/bin/env bash
set -Eeuo pipefail

[[ $(id -u) == 0 ]] || { echo 'Adding the crew key requires a separately approved privileged command' >&2; exit 1; }
usage='Usage: add-crew-key.sh --dry-run|--install "ssh-ed25519 KEY COMMENT" CREW_ADDRESS | --remove'
valid_ipv4() {
  [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  local octet; local IFS=.
  for octet in $1; do (( 10#$octet <= 255 )) || return 1; done
}
case ${1-} in
  --dry-run|--install) [[ $# == 3 ]] && valid_ipv4 "$3" || { echo "$usage" >&2; exit 2; } ;;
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

# The worker runs its own file operations; root never reads or writes inside the home.
# Removal is refused unless the key file holds only the recorded line, and .ssh is removed
# only when it is empty. The worker's exit status tells root whether cleanup finished.
cleanup='set -Eeuo pipefail
keys=$HOME/.ssh/authorized_keys
if [[ -f $keys && ! -L $keys ]]; then
  [[ $(cat -- "$keys") == "$1" ]] || { echo "the key file no longer holds only the recorded key" >&2; exit 3; }
  rm -f -- "$keys"
elif [[ -e $keys || -L $keys ]]; then
  echo "the key path is not a plain file" >&2; exit 3
fi
if [[ -d $HOME/.ssh && ! -L $HOME/.ssh ]]; then rmdir -- "$HOME/.ssh"; fi'

# The worker creates .ssh itself and removes it again if its own write fails. It reports
# "created" on its output only after its own mkdir succeeds, so root removes .ssh later
# only when this install made it; a .ssh that already existed is never touched.
install_script='set -Eeuo pipefail
umask 077
mkdir -- "$HOME/.ssh"
echo created
trap '"'"'rmdir -- "$HOME/.ssh"'"'"' ERR
set -C
printf "%s\n" "$1" > "$HOME/.ssh/authorized_keys"'

# Root restores the login shell first, so new command sessions are refused even if a later file cleanup
# fails. The shell does not stop key authentication: a key still in place keeps logging in until cleanup
# succeeds. Connections already open keep working. Each marker is removed only after its step succeeds,
# so a failed step is retried by --remove.
undo() {
  if [[ -f $state/shell ]]; then
    previous=$(cat -- "$state/shell")
    if [[ $(getent passwd fork-ci | cut -d: -f7) != "$previous" ]]; then usermod -s "$previous" fork-ci; fi
    rm -f -- "$state/shell"
  fi
  if [[ -f $state/keys ]]; then
    # Only a worker that reported its own .ssh creation owns .ssh; otherwise cleanup would
    # touch a directory this install never made.
    # grep exits 0 when the worker reported creation and 1 when it did not; any other status
    # (an unreadable or missing marker) keeps the record, since absence is not proven.
    created_rc=0
    grep -qx -- created "$state/worker" || created_rc=$?
    case $created_rc in
      0)
        runuser -u fork-ci -- env -i HOME="$home" PATH=/usr/bin:/bin bash -c "$cleanup" bash "restrict $(cat -- "$state/key")" \
          || { echo 'The worker could not remove its key file or .ssh; the record is kept, so run add-crew-key.sh --remove again' >&2; exit 1; } ;;
      1) ;;
      *) echo 'The worker record cannot be read; nothing was removed and the record is kept' >&2; exit 1 ;;
    esac
    rm -f -- "$state/keys" "$state/worker"
  fi
  rm -f -- "$state/key"
  rmdir -- "$state" 2>/dev/null || true
}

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

# sshd's policy for fork-ci, read for the crew's own address, which the third argument
# gives: the address sshd sees the crew's login from. The key file must be one of the
# AuthorizedKeysFile tokens exactly, so a longer path that merely ends the same way is refused.
# An unreadable policy stops the install before any change.
# The context sshd would see for the crew's login. Each part must be unambiguous, or the
# install refuses before any change: one global IPv4 address on this host (the listener the
# crew reaches), one configured port, listeners only on sshd's defaults for that port (sshd -T
# prints those even when no ListenAddress is set), and no reverse name for the crew's address
# (sshd then matches the address itself).
crew_addr=$3
addrs=$(ip -o -4 addr show scope global 2>/dev/null | awk '{ split($4, a, "/"); print a[1] }')
[[ $(wc -l <<<"$addrs") == 1 && -n $addrs ]] || { echo 'This host needs exactly one global IPv4 address for the crew login; nothing changed' >&2; exit 1; }
laddr=$addrs
# The config sshd reads by default must be plain files and a plain drop-in folder before the first sshd -T
# read: a link would send that read to a file no check times, so the links are refused first.
config_files_are_plain() {
  local f
  shopt -s nullglob
  [[ ! -L /etc/ssh/sshd_config && ! -L /etc/ssh/sshd_config.d ]] || return 1
  for f in /etc/ssh/sshd_config.d/*.conf; do
    [[ ! -L $f ]] || return 1
  done
}
config_files_are_plain || { echo 'A config file or drop-in folder sshd reads is a symbolic link, which this check cannot time; nothing changed' >&2; exit 1; }
# sshd -T fails on a cold socket (ssh.socket listening, no sshd started since boot) because /run/sshd
# does not exist yet. The check does not start sshd to get around that, so it refuses and changes nothing.
sshd_effective=$(sshd -T 2>/dev/null) || { reason=$(sshd -T 2>&1 >/dev/null | tr -d '\r' | tail -n 1 || true); echo "sshd cannot report its config (${reason:-no reason given}); nothing changed" >&2; exit 1; }
ports=$(awk '$1 == "port" { print $2 }' <<<"$sshd_effective")
[[ $(wc -l <<<"$ports") == 1 && -n $ports ]] || { echo 'sshd must listen on exactly one port; nothing changed' >&2; exit 1; }
lport=$ports
listeners=$(awk '$1 == "listenaddress" { print $2 }' <<<"$sshd_effective")
grep -q -v -x -F -e "[::]:$lport" -e "0.0.0.0:$lport" <<<"$listeners" && { echo 'sshd listens on an address other than its defaults; refusing to guess its listener, nothing changed' >&2; exit 1; }
# The policy read below describes the listener the crew reaches only if that listener runs sshd's
# default configuration. Two owners qualify: sshd itself, started without -f, or systemd's socket for
# ssh.service, which starts that same default sshd on demand (Ubuntu's default). Any other owner stops here.
# A running sshd keeps the config it loaded when it started. Its policy matches the files on disk only if no
# config file changed after that start, so this refuses when one did or when the start time cannot be read.
loaded_config_is_current() {
  local pid=$1 rest start_ticks btime ticks start_epoch f mtime
  rest=$(sed 's/^.*) //' "/proc/$pid/stat" 2>/dev/null) || return 1
  start_ticks=$(awk '{ print $20 }' <<<"$rest")
  btime=$(awk '$1 == "btime" { print $2 }' /proc/stat)
  ticks=$(getconf CLK_TCK) || return 1
  [[ $start_ticks =~ ^[0-9]+$ && $btime =~ ^[0-9]+$ && $ticks =~ ^[1-9][0-9]*$ ]] || return 1
  start_epoch=$(( btime + start_ticks / ticks ))
  shopt -s nullglob
  # The folder's own time changes when a drop-in is removed, which no file's time shows.
  # A symlink is refused: its own time says nothing about the file OpenSSH reads through it.
  for f in /etc/ssh/sshd_config /etc/ssh/sshd_config.d /etc/ssh/sshd_config.d/*; do
    [[ ! -L $f ]] || return 1
    mtime=$(stat -c %Y "$f") || return 1
    (( mtime < start_epoch )) || return 1
  done
}
# The files loaded_config_is_current times are the only config sshd reads unless an Include names another path,
# whose changes no check here sees. So only Ubuntu's default include passes: it reads *.conf entries, which
# that check already times. Any other Include, including one in a drop-in, refuses. OpenSSH accepts the keyword
# with a space or an equals sign after it, so both spellings are matched.
includes_are_default() {
  local targets t rc=0 lines files=()
  shopt -s nullglob
  # Only the files OpenSSH reads by default are scanned: sshd_config and the *.conf drop-ins. Each is refused
  # before it is opened when it is a symlink or unreadable, so no link is followed unseen. The drop-in folder
  # is refused too: a link there would redirect every *.conf entry the glob finds.
  [[ ! -L /etc/ssh/sshd_config.d ]] || return 1
  for f in /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf; do
    [[ ! -L $f ]] || return 1
    files+=("$f")
  done
  [[ -r /etc/ssh/sshd_config ]] || return 1
  # grep exits 1 when no line matches, which is no Include; any other failure refuses.
  lines=$(grep -h -i -E '^[[:space:]]*include([[:space:]]|=)' "${files[@]}") || rc=$?
  (( rc <= 1 )) || return 1
  # read -a splits the words without globbing them, so the pattern itself is compared.
  while read -r -a targets; do
    for t in "${targets[@]}"; do
      case $t in /etc/ssh/sshd_config.d/\*.conf) ;; *) return 1 ;; esac
    done
  done < <(sed -E 's/^[[:space:]]*[Ii][Nn][Cc][Ll][Uu][Dd][Ee][[:space:]]*=?[[:space:]]*//' <<<"$lines")
}
endpoint=$(ss -H -ltnp 2>/dev/null | awk -v a="$laddr:$lport" -v w="0.0.0.0:$lport" -v v="[::]:$lport" '$4 == a || $4 == w || $4 == v' | head -n 1)
[[ -n $endpoint ]] || { echo 'Nothing listens for the crew on this address and port; nothing changed' >&2; exit 1; }
owner=$(sed -n 's/.*users:(("\([^"]*\)",pid=\([0-9]*\).*/\1 \2/p' <<<"$endpoint")
read -r owner_name owner_pid <<<"$owner" || true
case ${owner_name-} in
  sshd)
    [[ $(readlink -f "/proc/$owner_pid/exe" 2>/dev/null) == /usr/sbin/sshd ]] || { echo 'The listener on the crew endpoint is not /usr/sbin/sshd; nothing changed' >&2; exit 1; }
    cmdline=$(tr '\0' ' ' 2>/dev/null < "/proc/$owner_pid/cmdline") && [[ -n $cmdline ]] || { echo 'The sshd on the crew endpoint has no readable command line; nothing changed' >&2; exit 1; }
    grep -q -E '(^| )-[^ ]*[fo]' <<<"$cmdline" && { echo 'The sshd on the crew endpoint runs with -f or -o, which change its policy; nothing changed' >&2; exit 1; }
    includes_are_default || { echo 'sshd reads a config file outside sshd_config.d/*.conf, which this check cannot time; nothing changed' >&2; exit 1; }
    loaded_config_is_current "$owner_pid" || { echo 'The sshd on the crew endpoint loaded its config before a config file changed; nothing changed' >&2; exit 1; }
    ;;
  systemd)
    unit=$(systemctl show -p ExecStart --value ssh.service 2>/dev/null) && [[ -n $unit ]] || { echo 'The socket for the crew endpoint has no readable ssh.service; nothing changed' >&2; exit 1; }
    grep -q -E '(^| )-[^ ]*[fo]' <<<"$unit" && { echo 'ssh.service runs sshd with -f or -o, which change its policy; nothing changed' >&2; exit 1; }
    # ExecStart shows $SSHD_OPTS unexpanded, so the unit's definition and its environment file decide what runs.
    catted=$(systemctl cat ssh.service 2>/dev/null) && [[ -n $catted ]] || { echo 'ssh.service has no readable definition; nothing changed' >&2; exit 1; }
    grep -q -E '(^| )-[^ ]*[fo]' <<<"$catted" && { echo 'ssh.service or a drop-in runs sshd with -f or -o; nothing changed' >&2; exit 1; }
    [[ $(grep -c -E '^[[:space:]]*ExecStart=' <<<"$catted") == 1 ]] || { echo 'ssh.service has more than one ExecStart, from a drop-in; nothing changed' >&2; exit 1; }
    grep -q -E '^[[:space:]]*Environment=' <<<"$catted" && { echo 'ssh.service sets its own environment; nothing changed' >&2; exit 1; }
    manager_env=$(systemctl show-environment 2>/dev/null) || { echo 'The systemd manager environment cannot be read; nothing changed' >&2; exit 1; }
    grep -q -E '^SSHD_OPTS=' <<<"$manager_env" && { echo 'The systemd manager sets SSHD_OPTS, which sshd takes as arguments; nothing changed' >&2; exit 1; }
    while read -r envfile; do
      envfile=${envfile#EnvironmentFile=}; envfile=${envfile#-}
      [[ -e $envfile && ! -r $envfile ]] && { echo "$envfile is unreadable; nothing changed" >&2; exit 1; }
      [[ -r $envfile ]] || continue
      opts=$(sed -n 's/^[[:space:]]*SSHD_OPTS=//p' "$envfile" | tail -n 1 | tr -d "\"'")
      [[ -z $opts ]] || { echo "$envfile sets SSHD_OPTS, which sshd takes as arguments; nothing changed" >&2; exit 1; }
    done < <(sed -n 's/^[[:space:]]*\(EnvironmentFile=\)/\1/p' <<<"$catted")
    # With Accept=no the socket is handed to ssh.service's own sshd, so that process's argv is the launch
    # the crew reaches. Its argv is read here, not the unit text, which leaves $SSHD_OPTS unexpanded.
    [[ $(systemctl show -p Accept --value ssh.socket 2>/dev/null) == no ]] || { echo 'ssh.socket does not hand its listener to ssh.service (Accept=no); nothing changed' >&2; exit 1; }
    activated=$(systemctl show -p Service --value ssh.socket 2>/dev/null)
    [[ -z $activated || $activated == ssh.service ]] || { echo "ssh.socket activates $activated, not ssh.service; nothing changed" >&2; exit 1; }
    main=$(systemctl show -p MainPID --value ssh.service 2>/dev/null)
    if [[ $main =~ ^[1-9][0-9]*$ ]]; then
      # Continuous SSH: the running sshd's own argv and config are the launch and policy the crew reaches.
      [[ $(readlink -f "/proc/$main/exe" 2>/dev/null) == /usr/sbin/sshd ]] || { echo 'The running ssh.service process is not /usr/sbin/sshd; nothing changed' >&2; exit 1; }
      cmdline=$(tr '\0' ' ' 2>/dev/null < "/proc/$main/cmdline") && [[ -n $cmdline ]] || { echo 'The running ssh.service sshd has no readable command line; nothing changed' >&2; exit 1; }
      grep -q -E '(^| )-[^ ]*[fo]' <<<"$cmdline" && { echo 'The running ssh.service sshd was started with -f or -o; nothing changed' >&2; exit 1; }
      includes_are_default || { echo 'sshd reads a config file outside sshd_config.d/*.conf, which this check cannot time; nothing changed' >&2; exit 1; }
      loaded_config_is_current "$main" || { echo 'The running ssh.service sshd loaded its config before a config file changed; nothing changed' >&2; exit 1; }
    else
      # Cold socket: no sshd has run since boot, so no running policy exists to read. The unit text is not a
      # policy, so this refuses rather than read the unit as if sshd had loaded it.
      echo 'ssh.socket starts sshd on demand and no sshd is running, so the policy the crew reaches cannot be read yet; nothing changed' >&2; exit 1
    fi
    listen=$(systemctl show -p Listen --value ssh.socket 2>/dev/null | sed 's/ ([A-Za-z]*)//g; s/,//g')
    [[ -n $listen ]] || { echo 'ssh.socket has no readable listen addresses; nothing changed' >&2; exit 1; }
    while read -r item; do
      [[ $item =~ ^(\[::\]|0\.0\.0\.0):$lport$ ]] || { echo 'ssh.socket listens on an address other than the wildcard for this port; nothing changed' >&2; exit 1; }
    done < <(tr ' ' '\n' <<<"$listen" | grep .)
    ;;
  *) echo 'The listener on the crew endpoint is neither sshd nor its socket; nothing changed' >&2; exit 1 ;;
esac
# A reverse name matters only when sshd looks names up for the login (usedns yes); sshd -T reports that setting.
usedns=$(awk '$1 == "usedns" { print $2 }' <<<"$sshd_effective")
if [[ $usedns != no ]] && getent hosts "$crew_addr" >/dev/null; then
  echo 'The crew address has a reverse name; sshd would match that name, which this check cannot read, nothing changed' >&2; exit 1
fi
policy=$(sshd -T -C user=fork-ci,host=$crew_addr,addr=$crew_addr,laddr=$laddr,lport=$lport 2>/dev/null) || { echo 'sshd cannot report its policy for fork-ci; nothing changed' >&2; exit 1; }
if grep -q -E '^(denyusers|denygroups) ' <<<"$policy"; then
  echo 'sshd sets DenyUsers or DenyGroups; refusing to evaluate them here, nothing changed' >&2; exit 1
fi
if grep -q -E '^authorizedkeyscommand ' <<<"$policy" && ! grep -q -E '^authorizedkeyscommand none$' <<<"$policy"; then
  echo 'sshd runs an AuthorizedKeysCommand for fork-ci; refusing to change its key sources' >&2; exit 1
fi
found=false
if files=$(grep -E '^authorizedkeysfile ' <<<"$policy"); then
  for token in ${files#authorizedkeysfile }; do
    [[ $token == .ssh/authorized_keys ]] && found=true
  done
fi
[[ $found == true ]] || { echo 'sshd does not read exactly .ssh/authorized_keys for fork-ci' >&2; exit 1; }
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
# The record is claimed before rollback is armed: a failed claim means another step owns the
# record, so this invocation must leave it and the account untouched.
mkdir -m 700 -- "$state" 2>/dev/null || { echo 'Another crew key step holds the record; nothing changed' >&2; exit 1; }
trap rollback ERR
printf '%s\n' "$key" > "$state/key"
chmod 600 "$state/key"
printf '%s\n' "$current_shell" > "$state/shell"
chmod 600 "$state/shell"
usermod -s /bin/bash fork-ci

: > "$state/keys"
chmod 600 "$state/keys"
: > "$state/worker"
chmod 600 "$state/worker"
runuser -u fork-ci -- env -i HOME="$home" PATH=/usr/bin:/bin bash -c "$install_script" bash "restrict $key" > "$state/worker"
trap - ERR
echo "Crew key added to fork-ci; no service was reloaded. Local install only: access is proven by the crew's login as fork-ci."
