#!/usr/bin/env bash
set -euo pipefail

usage() { echo 'Usage: bash setup.sh --dry-run|--install|--remove' >&2; exit 2; }
[[ $# == 1 ]] || usage
case "$1" in --dry-run|--install|--remove) mode=$1;; *) usage;; esac
[[ $(id -u) != 0 && $(id -un) == fork-ci ]] || { echo 'A dedicated unprivileged fork-ci account is required' >&2; exit 1; }
[[ ${HOME:-} == /* && -d $HOME && ! -L $HOME && -O $HOME ]] || { echo 'The dedicated home is not a trusted directory' >&2; exit 1; }
[[ $(stat -c '%a' "$HOME") == 700 ]] || { echo 'The dedicated home must be private' >&2; exit 1; }
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# Account and home checks come first. The bundle is then validated before any install-specific host check.
# Removal skips the bundle checks, because the installed copy is stored 0600; removal must still work from that copy.
if [[ $mode != --remove ]]; then
  [[ -f $bundle/SHA256SUMS && ! -L $bundle/SHA256SUMS ]] || { echo 'The bundle manifest is missing' >&2; exit 1; }
  expected=$'Containerfile\nREADME.md\nadd-crew-key.sh\nintake.py\njob-entry.sh\nlinux-checks.sh\nprovision.sh\nselect-linux.mjs\nsetup.sh\nverify-sudo.sh\nworker.py'
  actual=$(awk 'NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ {exit 1} {print $2}' "$bundle/SHA256SUMS" | LC_ALL=C sort)
  [[ $actual == "$expected" ]] || { echo 'The bundle manifest has unexpected paths' >&2; exit 1; }
  while IFS= read -r name; do
    [[ -f $bundle/$name && ! -L $bundle/$name ]] || { echo 'A bundle file is missing or a symlink' >&2; exit 1; }
  done <<< "$expected"
  while IFS= read -r name; do
    want=644; [[ $(head -c 2 "$bundle/$name") == '#!' ]] && want=755
    [[ $(stat -c '%a' "$bundle/$name") == "$want" ]] || { echo 'A bundle file has the wrong mode: scripts 755, the rest 644' >&2; exit 1; }
  done <<< "$expected"
  (cd "$bundle" && sha256sum --strict -c SHA256SUMS)
fi
cd -- "$HOME"
[[ ${XDG_RUNTIME_DIR:-} == /run/user/$(id -u) && -d $XDG_RUNTIME_DIR && ! -L $XDG_RUNTIME_DIR && -O $XDG_RUNTIME_DIR ]] || { echo 'The dedicated user runtime is unavailable' >&2; exit 1; }
[[ -x /usr/bin/podman ]] || { echo 'Podman is unavailable' >&2; exit 1; }
command -v python3 >/dev/null
p() { env -i HOME="$HOME" USER=fork-ci LOGNAME=fork-ci XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus" PATH=/usr/bin:/bin LANG=C.UTF-8 /usr/bin/podman "$@" 9>&-; }
state=$HOME/.local/share/infinitary-fork-ci
for parent in "$HOME/.local" "$HOME/.local/share" "$state"; do
  [[ ! -L $parent ]] || { echo 'A state path is a symlink' >&2; exit 1; }
  [[ ! -e $parent || -O $parent ]] || { echo 'A state path has another owner' >&2; exit 1; }
done
podman_args=(--root "$state/storage" --runroot "$XDG_RUNTIME_DIR/fork-ci" --storage-driver overlay)

if [[ $mode == --remove ]]; then
  [[ -d $state && -f $state/.fork-ci-state && ! -L $state/.fork-ci-state && $(cat "$state/.fork-ci-state") == fork-ci-state-v1 ]] || { echo 'No owned fork-ci state to remove' >&2; exit 1; }
  python3 - "$state" "$XDG_RUNTIME_DIR" <<'PY'
import fcntl, os, shutil, subprocess, sys
state, runtime = sys.argv[1:]
fd = os.open(os.path.join(state, 'worker.lock'), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'r+') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    env = {'HOME': os.environ['HOME'], 'USER': 'fork-ci', 'LOGNAME': 'fork-ci',
           'XDG_RUNTIME_DIR': runtime, 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=' + runtime + '/bus',
           'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}
    command = ['/usr/bin/podman', '--root', os.path.join(state, 'storage'),
               '--runroot', os.path.join(runtime, 'fork-ci'), '--storage-driver', 'overlay', 'ps', '-aq']
    if subprocess.run(command, env=env, check=True, capture_output=True, text=True).stdout.strip():
        raise SystemExit('Remove remaining fork-ci containers first')
    runroot = os.path.join(runtime, 'fork-ci')
    if os.path.islink(runroot):
        raise SystemExit('The private runtime path is a symlink')
    subprocess.run(command[:-2] + ['system', 'reset', '--force'], env=env, check=True)
    shutil.rmtree(state)
    if os.path.isdir(runroot):
        shutil.rmtree(runroot)
PY
  echo 'Removed the dedicated fork-ci state'
  exit 0
fi

[[ ! -e $state ]] || { echo 'The dedicated state already exists; refusing to replace it' >&2; exit 1; }
policy=/run/infinitary-fork-ci-policy
[[ -d $policy && ! -L $policy && $(stat -c '%u:%a' "$policy") == 0:755 && -f $policy/uid && ! -L $policy/uid && $(stat -c '%u:%a' "$policy/uid") == 0:644 ]] || { echo 'A privileged no-sudo policy verification is required' >&2; exit 1; }
read -r policy_uid policy_pid policy_started extra < "$policy/uid"
[[ $policy_uid == "$(id -u)" && $policy_pid =~ ^[0-9]+$ && $policy_started =~ ^[0-9]+$ && -z ${extra:-} && -d /proc/$policy_pid && $(stat -c '%u' "/proc/$policy_pid") == 0 && $(awk '{print $22}' "/proc/$policy_pid/stat") == "$policy_started" ]] || { echo 'The privileged policy verification is no longer active' >&2; exit 1; }
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo 'Linux x86_64 is required' >&2; exit 1; }
[[ $(getconf _NPROCESSORS_ONLN) -ge 2 ]] || { echo 'At least two CPUs are required' >&2; exit 1; }
system_weight=$(systemctl show system.slice --property=CPUWeight --value)
[[ $(systemctl show forkci.slice --property=CPUWeight --value) == 50 && $(systemctl show "user@$(id -u).service" --property=Slice --value) == forkci.slice && ( $system_weight == '[not set]' || $system_weight == 100 ) ]] || { echo 'The worker and system slices do not have the expected CPU weights' >&2; exit 1; }
available_kib=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
[[ $available_kib =~ ^[0-9]+$ && $available_kib -ge 12582912 ]] || { echo 'At least 12 GiB of available memory is required' >&2; exit 1; }
[[ $(findmnt -n -o TARGET --target "$HOME") == "$HOME" ]] || { echo 'The dedicated home must be its own mounted filesystem' >&2; exit 1; }
read -r disk_kib available_kib < <(df -Pk "$HOME" | awk 'NR==2 {print $2,$4}')
[[ $disk_kib =~ ^[0-9]+$ && $disk_kib -ge 94371840 && $available_kib =~ ^[0-9]+$ && $available_kib -ge 83886080 ]] || { echo 'The dedicated filesystem needs roughly 100 GB capacity and 80 GiB free' >&2; exit 1; }
for file in /etc/subuid /etc/subgid; do
  awk -F: -v user="$(id -un)" '
    NF == 3 && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ {start[NR]=$2; end[NR]=$2+$3; owner[NR]=$1; if ($1==user) {n++; ownstart=$2; ownend=$2+$3; count=$3}}
    END {if (n!=1 || ownstart<1 || count<65536) exit 1; for (i in start) if (owner[i]!=user && start[i]<ownend && end[i]>ownstart) exit 1}
  ' "$file" || { echo "Missing or overlapping subordinate IDs in $file" >&2; exit 1; }
  read -r range_start range_count < <(awk -F: -v user="$(id -un)" '$1 == user {print $2,$3}' "$file")
  case $file in
    /etc/subuid) database=passwd;;
    /etc/subgid) database=group;;
  esac
  getent "$database" | awk -F: -v start="$range_start" -v end="$((range_start + range_count))" '$3 >= start && $3 < end {overlap=1} END {exit overlap}' || { echo "Subordinate IDs overlap an existing $database entry" >&2; exit 1; }
done
mapfile -t units < <(systemctl list-units --all --type=service --plain --no-legend | awk '{print $1}')
for number in 1 2 3 4 5 6; do
  matches=()
  for unit in "${units[@]}"; do [[ $unit == *"fleet-ws-$number.service" ]] && matches+=("$unit"); done
  [[ ${#matches[@]} == 1 ]] || { echo "Cannot identify Fleet runner $number uniquely" >&2; exit 1; }
  fleet_weight=$(systemctl show "${matches[0]}" --property=CPUWeight --value)
  [[ $(systemctl show "${matches[0]}" --property=Slice --value) == system.slice && ( $fleet_weight == '[not set]' || $fleet_weight == 100 ) ]] || { echo "Fleet runner $number does not use the expected system slice and default CPU weight" >&2; exit 1; }
  directory=$(systemctl show "${matches[0]}" --property=WorkingDirectory --value)
  directory=${directory#!}
  [[ -f $policy/fleet && ! -L $policy/fleet && $(stat -c '%u:%a' "$policy/fleet") == 0:644 ]] || { echo 'A privileged Fleet folder verification is required' >&2; exit 1; }
  recorded=
  # grep exits 1 for no match and 2 for an error; only a clean count of exactly one record passes.
  if [[ $directory == /* && $directory != *$'\n'* ]]; then recorded=$(grep -cFx -- "$number $directory" "$policy/fleet") || [[ $? == 1 ]] || recorded=; fi
  [[ ${recorded:-} == 1 ]] || { echo "Fleet runner $number's directory was not verified by the privileged check" >&2; exit 1; }
done

isrg_cert=/usr/share/ca-certificates/mozilla/ISRG_Root_X1.crt
isrg_sha256=22b557a27055b33606b6559f37703928d3e4ad79f110b407d04986e1843543d1
[[ -f $isrg_cert && ! -L $isrg_cert && -r $isrg_cert ]] || { echo 'The host ISRG Root X1 certificate is unavailable' >&2; exit 1; }
printf '%s  %s\n' "$isrg_sha256" "$isrg_cert" | sha256sum --strict -c - >/dev/null || { echo 'The host ISRG Root X1 certificate does not match the pinned checksum' >&2; exit 1; }

if [[ $mode == --dry-run ]]; then
  echo 'Would create private fork-ci state and build the pinned image without changing Fleet or GitHub'
  exit 0
fi

mkdir -p -m 700 "$HOME/.local/share"
mkdir -m 700 "$state"
exec 9>"$state/worker.lock"
flock -n 9
printf '%s\n' fork-ci-state-v1 > "$state/.fork-ci-state"
chmod 600 "$state/.fork-ci-state"
complete=false
cleanup() {
  if [[ $complete != true ]]; then
    if [[ ! -d $state/storage ]] || p "${podman_args[@]}" system reset --force; then
      rm -rf -- "$state"
    else
      echo 'Private storage cleanup failed; use --remove after resolving the error' >&2
    fi
  fi
}
trap cleanup EXIT
cp -- "$bundle"/{add-crew-key.sh,Containerfile,README.md,intake.py,job-entry.sh,linux-checks.sh,provision.sh,select-linux.mjs,setup.sh,verify-sudo.sh,worker.py,SHA256SUMS} "$state/"
chmod 600 "$state"/*
mkdir -m 700 "$state/build-context"
for file in Containerfile job-entry.sh linux-checks.sh select-linux.mjs; do
  install -m 644 "$bundle/$file" "$state/build-context/$file"
done
install -m 644 "$isrg_cert" "$state/build-context/isrg-root-x1.pem"
printf '%s  %s\n' "$isrg_sha256" "$state/build-context/isrg-root-x1.pem" | sha256sum --strict -c - >/dev/null || { echo 'The staged ISRG Root X1 certificate does not match the pinned checksum' >&2; exit 1; }
[[ $(p "${podman_args[@]}" info --format '{{.Host.Security.Rootless}}') == true ]] || { echo 'Podman is not rootless' >&2; exit 1; }
for kind in uid gid; do
  case $kind in uid) local_id=$(id -u);; gid) local_id=$(id -g);; esac
  read -r start count < <(awk -F: -v user="$(id -un)" '$1 == user {print $2,$3}' "/etc/sub$kind")
  expected_map=$(printf '0 %s 1\n1 %s %s' "$local_id" "$start" "$count")
  actual_map=$(p "${podman_args[@]}" unshare cat "/proc/self/${kind}_map" | awk '{print $1,$2,$3}')
  [[ $actual_map == "$expected_map" ]] || { echo "Unexpected $kind namespace mapping" >&2; exit 1; }
done
p "${podman_args[@]}" build --tag localhost/infinitary-fork-ci "$state/build-context"
rm -rf -- "$state/build-context"
image_id=$(p "${podman_args[@]}" image inspect --format '{{.Id}}' localhost/infinitary-fork-ci)
image_id=${image_id#sha256:}
[[ $image_id =~ ^[0-9a-f]{64}$ ]] || { echo 'The built image ID is invalid' >&2; exit 1; }
printf 'sha256:%s\n' "$image_id" > "$state/image.id"
chmod 600 "$state/image.id"
p "${podman_args[@]}" run --rm --read-only --read-only-tmpfs=false --network=none \
  --cpus=4 --memory=12g --pids-limit=1024 --shm-size=2g --timeout=120 \
  --volume /work --volume /home/job --tmpfs /tmp:rw,suid,mode=1777,size=1g \
  --tmpfs /run:rw,mode=755,size=64m \
  "$(cat "$state/image.id")" bash -euc '
    test "$(id -u):$(id -g)" = 2000:2000
    test -r /opt/fork-ci/job-entry.sh && test -r /opt/fork-ci/linux-checks.sh && test -r /opt/fork-ci/select-linux.mjs
    test -w /work && test -w /home/job
    test "$(sudo -n id -u):$(sudo -n id -g)" = 0:0
    test "$(cat /sys/fs/cgroup/memory.max)" = 12884901888
    awk "{if (\$1 == \"max\" || \$1 > 4 * \$2) exit 1}" /sys/fs/cgroup/cpu.max
    test "$(cat /sys/fs/cgroup/pids.max)" -le 1024
    test "$(df -B1 --output=size /dev/shm | tail -1 | awk "{print \$1}")" = 2147483648
  '
complete=true
trap - EXIT
echo 'Fork CI worker files are ready; no job has been started'
