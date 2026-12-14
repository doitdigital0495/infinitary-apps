#!/bin/bash
set -euo pipefail

if (( $# == 0 )); then
  echo 'Usage: bash scripts/with-ubuntu-build-tools.sh <command> [args...]' >&2
  exit 2
fi
if (( EUID == 0 )); then
  echo 'Run this helper as a regular user, without sudo.' >&2
  exit 2
fi

. /etc/os-release
if [[ "$ID" != ubuntu || "$VERSION_ID" != 24.04 || "$(dpkg --print-architecture)" != amd64 ]]; then
  echo 'The temporary build toolchain requires Ubuntu 24.04 x64.' >&2
  exit 2
fi

if command -v make >/dev/null && command -v cc >/dev/null && command -v c++ >/dev/null; then
  exec "$@"
fi

if ! libc_status=$(dpkg-query -W -f='${db:Status-Status}' libc6-dev 2>/dev/null) || [[ "$libc_status" != installed ]]; then
  echo 'Install the host libc6-dev package before using the temporary toolchain.' >&2
  exit 2
fi

stage=$(mktemp -d "${TMPDIR:-/tmp}/infinitary-build-tools.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$stage/archives/partial" "$stage/root/usr/bin"

# Use the host's trusted package indexes and native dependency resolver without installing packages.
apt-get --download-only --yes --no-allow-unauthenticated --no-install-recommends --no-upgrade --no-remove \
  -o Debug::NoLocking=1 -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= \
  -o Dir::Cache::Archives="$stage/archives" install make gcc g++ libc6 libc6-dev

shopt -s nullglob
for package in "$stage"/archives/*.deb; do
  dpkg-deb --extract "$package" "$stage/root"
done

# APT can satisfy GCC's exact-version cpp dependency on the host, outside the relocated driver's lookup.
for libexec in "$stage"/root/usr/libexec/gcc/x86_64-linux-gnu/*; do
  host_cc1="${libexec#"$stage/root"}/cc1"
  if [[ -d "$libexec" && ! -e "$libexec/cc1" && -x "$host_cc1" ]]; then
    ln -s -- "$host_cc1" "$libexec/cc1"
  fi
done

# GCC's linker names can point to runtime libraries APT found already installed on the host.
for link in "$stage"/root/usr/lib/gcc/x86_64-linux-gnu/*/*.so; do
  [[ -L "$link" && ! -e "$link" ]] || continue
  target="/$(realpath -m --relative-to="$stage/root" -- "$link")"
  if [[ "$target" == /usr/lib/x86_64-linux-gnu/* && -f "$target" ]]; then
    ln -sfn -- "$target" "$link"
  fi
done

export PATH="$stage/root/usr/bin:$PATH"
# Extracting the packages does not run update-alternatives for node-gyp's compiler names.
command -v cc >/dev/null || ln -s "$(command -v gcc)" "$stage/root/usr/bin/cc"
command -v c++ >/dev/null || ln -s "$(command -v g++)" "$stage/root/usr/bin/c++"
# The extracted assembler and linker load their libraries from the staged tree.
export LD_LIBRARY_PATH="$stage/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
"$@"
