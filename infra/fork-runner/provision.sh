#!/usr/bin/env bash
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo 'Provisioning requires a separately approved privileged command' >&2; exit 1; }
[[ $# == 1 && ( $1 == --dry-run || $1 == --install || $1 == --remove ) ]] || { echo 'Usage: provision.sh --dry-run|--install|--remove' >&2; exit 2; }
mode=$1
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
record=/var/lib/infinitary-fork-ci-provision
home=/var/lib/infinitary-fork-ci-home
image=$record/home.img
mount_unit=$(systemd-escape -p --suffix=mount "$home")
mount_file=/etc/systemd/system/$mount_unit
slice_file=/etc/systemd/system/forkci.slice
packages=(podman uidmap slirp4netns fuse-overlayfs acl)
expected=$'Containerfile\nREADME.md\nadd-crew-key.sh\nintake.py\nisrg-root-x1.pem\njob-entry.sh\nlinux-checks.sh\nprovision.sh\nselect-linux.mjs\nsetup.sh\nverify-sudo.sh\nworker.py'
[[ -f $bundle/SHA256SUMS && ! -L $bundle/SHA256SUMS ]] || { echo 'The bundle manifest is missing' >&2; exit 1; }
actual=$(awk 'NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-f]+$/ {exit 1} {print $2}' "$bundle/SHA256SUMS" | LC_ALL=C sort)
[[ $actual == "$expected" ]] || { echo 'The bundle manifest has unexpected paths' >&2; exit 1; }
while IFS= read -r name; do [[ -f $bundle/$name && ! -L $bundle/$name ]] || { echo 'A bundle file is missing or a symlink' >&2; exit 1; }; done <<< "$expected"
while IFS= read -r name; do
  want=644; [[ $(head -c 2 "$bundle/$name") == '#!' ]] && want=755
  [[ $(stat -c '%a' "$bundle/$name") == "$want" ]] || { echo 'A bundle file has the wrong mode: scripts 755, the rest 644' >&2; exit 1; }
done <<< "$expected"
(cd "$bundle" && sha256sum --strict -c SHA256SUMS)

if [[ $mode == --remove ]]; then
  [[ -d $record && ! -L $record && $(stat -c '%u:%a' "$record") == 0:700 ]] || { echo 'No owned provisioning record exists' >&2; exit 1; }
  [[ ! -e $record/crew-key && ! -L $record/crew-key ]] || { echo 'Remove the crew key first: add-crew-key.sh --remove' >&2; exit 1; }
  if [[ ! -e $record/uid && ! -L $record/uid ]]; then
    if getent passwd fork-ci >/dev/null || getent group fork-ci >/dev/null; then echo 'The unrecorded account or group needs inspection' >&2; exit 1; fi
    rmdir -- "$record" || { echo 'The incomplete provisioning record is not empty' >&2; exit 1; }
    echo 'Removed the empty incomplete provisioning record'
    exit 0
  fi
  [[ -f $record/uid && ! -L $record/uid ]] || { echo 'Invalid recorded account' >&2; exit 1; }
  uid=$(cat "$record/uid")
  [[ $uid =~ ^[0-9]+$ && $uid -ne 0 ]] || { echo 'Invalid recorded account' >&2; exit 1; }
  for checksum in mount.sha slice.sha manager.sha; do
    if [[ -f $record/$checksum ]]; then (cd / && sha256sum --strict -c "$record/$checksum") || { echo 'A provisioning unit changed; refusing removal' >&2; exit 1; }; fi
  done
  if getent passwd fork-ci >/dev/null; then
    [[ $(id -u fork-ci) == "$uid" && $(getent passwd fork-ci | cut -d: -f6) == "$home" ]] || { echo 'The dedicated account no longer matches the record' >&2; exit 1; }
    if [[ -d $home/.local/share/infinitary-fork-ci ]]; then
      /usr/sbin/runuser -u fork-ci -- env -i HOME="$home" USER=fork-ci LOGNAME=fork-ci XDG_RUNTIME_DIR="/run/user/$uid" PATH=/usr/bin:/bin LANG=C.UTF-8 bash "$bundle/setup.sh" --remove
    fi
    loginctl disable-linger fork-ci
    if systemctl is-active --quiet "user@$uid.service"; then systemctl stop "user@$uid.service"; fi
    if systemctl is-active --quiet forkci.slice; then systemctl stop forkci.slice; fi
    processes=$(ps -u "$uid" -o comm= || :)
    [[ -z $processes ]] || { echo 'The dedicated account still has active processes' >&2; exit 1; }
  fi
  if mountpoint -q "$home"; then
    source=$(findmnt -n -o SOURCE --mountpoint "$home")
    [[ $source == /dev/loop* && $(losetup -n -O BACK-FILE "$source") == "$image" ]] || { echo 'The home mount is not the recorded disk image' >&2; exit 1; }
    [[ $(findmnt -rn -o TARGET | awk -v p="$home/" 'index($0,p)==1 {print}') == '' ]] || { echo 'The home has nested mounts' >&2; exit 1; }
    systemctl stop "$mount_unit"
  fi
  if [[ -f $record/mount.sha ]]; then
    (cd / && sha256sum --strict -c "$record/mount.sha") || { echo 'The mount unit changed; refusing removal' >&2; exit 1; }
    if systemctl is-enabled --quiet "$mount_unit"; then systemctl disable "$mount_unit"; fi
    rm -- "$mount_file" "$record/mount.sha"
  fi
  manager_dir=/etc/systemd/system/user@$uid.service.d
  if [[ -f $record/manager.sha ]]; then
    rm -- "$manager_dir/50-infinitary-fork-ci.conf" "$record/manager.sha"
    rmdir -- "$manager_dir"
  fi
  if [[ -f $record/slice.sha ]]; then rm -- "$slice_file" "$record/slice.sha"; fi
  systemctl daemon-reload
  if getent passwd fork-ci >/dev/null; then userdel fork-ci; fi
  if [[ -d $home && ! -L $home ]]; then rmdir -- "$home"; fi
  rm -f -- "$record/home.img"
  if [[ -f $record/packages && -s $record/packages ]]; then
    mapfile -t installed < "$record/packages"
    printf 'Shared packages remain installed. After checking their other uses, an administrator can remove them with:\n  sudo apt-get remove --'
    printf ' %q' "${installed[@]}"
    printf '\n'
  fi
  rm -f -- "$record/uid" "$record/packages"
  rmdir -- "$record"
  echo 'Removed the recorded fork-ci provisioning'
  exit 0
fi

[[ ! -e $record && ! -L $record && ! -e $home && ! -L $home && ! -e $mount_file && ! -e $slice_file && ! -L $slice_file ]] || { echo 'Provisioning paths already exist' >&2; exit 1; }
if getent passwd fork-ci >/dev/null || getent group fork-ci >/dev/null; then echo 'The fork-ci account or group already exists' >&2; exit 1; fi
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo 'Linux x86_64 is required' >&2; exit 1; }
[[ $(getconf _NPROCESSORS_ONLN) -ge 2 ]] || { echo 'At least two CPUs are required' >&2; exit 1; }
[[ $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) -ge 12582912 ]] || { echo 'At least 12 GiB of available memory is required' >&2; exit 1; }
[[ $(df -Pk /var/lib | awk 'NR==2 {print $4}') -ge 115343360 ]] || { echo 'At least 110 GiB of free disk is required' >&2; exit 1; }
system_weight=$(systemctl show system.slice --property=CPUWeight --value)
[[ $system_weight == '[not set]' || $system_weight == 100 ]] || { echo 'The system slice has an unexpected CPU weight' >&2; exit 1; }
mapfile -t units < <(systemctl list-units --all --type=service --plain --no-legend | awk '{print $1}')
for number in 1 2 3 4 5 6; do
  matches=()
  for unit in "${units[@]}"; do [[ $unit == *"fleet-ws-$number.service" ]] && matches+=("$unit"); done
  [[ ${#matches[@]} == 1 ]] || { echo "Cannot identify Fleet runner $number uniquely" >&2; exit 1; }
  weight=$(systemctl show "${matches[0]}" --property=CPUWeight --value)
  [[ $(systemctl show "${matches[0]}" --property=Slice --value) == system.slice && ( $weight == '[not set]' || $weight == 100 ) ]] || { echo "Fleet runner $number has unexpected CPU placement" >&2; exit 1; }
done
missing=()
for package in "${packages[@]}"; do
  [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || :) == installed ]] || missing+=("$package")
done
if [[ $mode == --dry-run ]]; then
  printf 'Would create the dedicated locked account, 100 GiB disk image, user runtime and CPUWeight 50.\n'
  printf 'Packages to install if absent: %s\n' "${missing[*]:-none}"
  echo 'The user setup checks Fleet isolation and capacity after provisioning.'
  exit 0
fi

install -d -m 700 "$record"
useradd --user-group --no-create-home --home-dir "$home" --shell /usr/sbin/nologin fork-ci
uid=$(id -u fork-ci)
printf '%s\n' "$uid" > "$record/uid"
for kind in uid gid; do
  case $kind in uid) database=passwd; flag=--add-subuids;; gid) database=group; flag=--add-subgids;; esac
  file=/etc/sub$kind
  [[ -f $file && ! -L $file ]] || { echo "Cannot read subordinate $kind assignments" >&2; exit 1; }
  if ! awk -F: '$1 == "fork-ci" {found=1} END {exit !found}' "$file"; then
    entries=$(getent "$database") || { echo "Cannot enumerate $database IDs" >&2; exit 1; }
    start=100000
    while :; do
      end=$((start + 65535))
      [[ $end -lt 4294967295 ]] || { echo "No free subordinate $kind range" >&2; exit 1; }
      if awk -F: -v lo="$start" -v hi="$end" '$2 <= hi && $2 + $3 > lo {found=1} END {exit found}' "$file" && awk -F: -v lo="$start" -v hi="$end" '$3 >= lo && $3 <= hi {found=1} END {exit found}' <<< "$entries"; then
        usermod "$flag" "$start-$end" fork-ci
        break
      fi
      start=$((start + 65536))
    done
  fi
done
printf '%s\n' "${missing[@]}" > "$record/packages"
if ((${#missing[@]})); then DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --no-upgrade "${missing[@]}"; else : > "$record/packages"; fi
install -d -m 700 "$home"
fallocate -l 100G "$image"
mkfs.ext4 -q -F "$image"
cat > "$mount_file" <<EOF
[Unit]
Description=Dedicated fork CI home
[Mount]
What=$image
Where=$home
Type=ext4
Options=loop,nodev
[Install]
WantedBy=multi-user.target
EOF
(cd / && sha256sum "${mount_file#/}" > "$record/mount.sha")
manager_dir=/etc/systemd/system/user@$uid.service.d
[[ ! -e $manager_dir && ! -L $manager_dir ]] || { echo 'A user-manager override already exists' >&2; exit 1; }
printf '[Slice]\nCPUWeight=50\n' > "$slice_file"
(cd / && sha256sum "${slice_file#/}" > "$record/slice.sha")
install -d -m 755 "$manager_dir"
printf '[Service]\nSlice=forkci.slice\n' > "$manager_dir/50-infinitary-fork-ci.conf"
(cd / && sha256sum "${manager_dir#/}/50-infinitary-fork-ci.conf" > "$record/manager.sha")
systemctl daemon-reload
systemctl enable --now "$mount_unit"
chown fork-ci:fork-ci "$home"
chmod 700 "$home"
systemctl start forkci.slice
loginctl enable-linger fork-ci
systemctl start "user-runtime-dir@$uid.service" "user@$uid.service"
/usr/sbin/runuser -u fork-ci -- test -r "$bundle/setup.sh" || { echo 'The verified bundle is not readable by fork-ci' >&2; exit 1; }
bash "$bundle/verify-sudo.sh" --install
