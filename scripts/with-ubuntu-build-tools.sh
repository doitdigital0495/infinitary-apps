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
# A relocated GCC needs its own front ends, startup objects and headers even when APT finds them on the host.
for driver in "$stage"/archives/{gcc,g++}-[0-9]*-x86-64-linux-gnu_*.deb; do
  family=$(dpkg-deb -f "$driver" Package)
  family=${family#*-}
  major=${family%%-*}
  version=$(dpkg-deb -f "$driver" Version)
  (
    cd "$stage/archives"
    apt-get --no-allow-unauthenticated download \
      "gcc-$major-x86-64-linux-gnu=$version" "cpp-$major-x86-64-linux-gnu=$version" \
      "cpp-$major=$version" "libgcc-$major-dev=$version" "libstdc++-$major-dev=$version"
  )
  break
done

for package in "$stage"/archives/*.deb; do
  dpkg-deb --extract "$package" "$stage/root"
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
# A staged compiler takes its name even where another is on PATH, so C and C++ come from one tree.
for pair in gcc:cc g++:c++; do
  driver=${pair%:*} name=${pair#*:}
  if [[ -x "$stage/root/usr/bin/$driver" ]] || ! command -v "$name" >/dev/null; then
    ln -s "$(command -v "$driver")" "$stage/root/usr/bin/$name"
  fi
done
# The extracted assembler and linker load their libraries from the staged tree.
export LD_LIBRARY_PATH="$stage/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
"$@"
