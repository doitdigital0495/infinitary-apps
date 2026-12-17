#!/usr/bin/env bash
set -euo pipefail

[[ $# == 2 && $1 =~ ^[0-9a-f]{40}$ && ! -e $2 && ! -L $2 ]] || { echo 'Usage: make-bundle.sh FULL_COMMIT NEW_OUTPUT.tar.gz' >&2; exit 2; }
commit=$1
output=$(realpath -m -- "$2")
git cat-file -e "$commit^{commit}"
scratch=$(mktemp -d)
complete=false
cleanup() { rm -rf -- "$scratch"; if [[ $complete != true ]]; then rm -f -- "$output"; fi; }
trap cleanup EXIT
files=(add-crew-key.sh Containerfile README.md intake.py isrg-root-x1.pem job-entry.sh linux-checks.sh provision.sh select-linux.mjs setup.sh verify-sudo.sh worker.py)
paths=()
for file in "${files[@]}"; do paths+=("infra/fork-runner/$file"); done
git archive "$commit" -- "${paths[@]}" | tar -xf - --strip-components=2 -C "$scratch"
chmod 755 "$scratch"
chmod 644 "$scratch"/*
for file in "${files[@]}"; do
  [[ $(head -c 2 "$scratch/$file") != '#!' ]] || chmod 755 "$scratch/$file"
done
(cd "$scratch" && sha256sum "${files[@]}" > SHA256SUMS && chmod 644 SHA256SUMS)
tar -C "$scratch" --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -cf - . | gzip -n > "$output"
complete=true
sha256sum "$output"
