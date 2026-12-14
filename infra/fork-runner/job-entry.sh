#!/usr/bin/env bash
set -euo pipefail

commit=${1:?A full approved commit is required}
base=${2:?A full approved base is required}
[[ $commit =~ ^[0-9a-f]{40}$ && $base =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid approved commit or base' >&2; exit 2; }
export HOME=/home/job GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
mkdir -p /work
cd /work
git_config=$(mktemp /tmp/fork-ci-gitconfig.XXXXXXXX)
trap 'rm -f -- "$git_config"' EXIT
printf '[safe]\n\tdirectory = /source\n' > "$git_config"
GIT_CONFIG_GLOBAL="$git_config" git clone --no-local --no-checkout /source project
rm -f -- "$git_config"
trap - EXIT
cd project
git checkout --detach "$commit"
[[ $(git rev-parse HEAD) == "$commit" ]]
git cat-file -e "$base^{commit}"
git merge-base --is-ancestor "$base" HEAD
exec bash /opt/fork-ci/linux-checks.sh "$base"
