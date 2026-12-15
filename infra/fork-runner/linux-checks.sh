#!/usr/bin/env bash
set -euo pipefail

base=${1:?A full approved base commit is required}
[[ $base =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid base commit' >&2; exit 2; }
git cat-file -e "$base^{commit}"
git merge-base --is-ancestor "$base" HEAD
export RUNNER_TEMP=/tmp
export SCREEN=2560x1600x24
export GOTMPDIR=/work/go-tmp
mkdir -p "$GOTMPDIR"

completed=()
run_check() { local name=$1; shift; "$@"; completed+=("$name"); }
run_check install env NPM_PACKAGE_CONFIG_NODE_GYP_NODEDIR=/opt/node pnpm install --frozen-lockfile
selection=$(node /opt/fork-ci/select-linux.mjs "$base")
readonly selection
SELECTION="$selection" node -e 'const s=JSON.parse(process.env.SELECTION); console.log(JSON.stringify(s,null,2)); if(s.missing.length) {console.error("Required non-Linux or sweep proof is unavailable"); process.exit(78)}'
journey_list=$(SELECTION="$selection" node -e 'for(const p of JSON.parse(process.env.SELECTION).journeys) console.log(p)')
journeys=()
if [[ -n $journey_list ]]; then mapfile -t journeys <<< "$journey_list"; fi
probe_list=$(SELECTION="$selection" node -e 'for(const p of JSON.parse(process.env.SELECTION).probes) console.log(p)')
probes=()
if [[ -n $probe_list ]]; then mapfile -t probes <<< "$probe_list"; fi
browser=false
build=false
if SELECTION="$selection" node -e 'process.exit(JSON.parse(process.env.SELECTION).paths.browser ? 0 : 1)'; then browser=true; fi
if SELECTION="$selection" node -e 'process.exit(JSON.parse(process.env.SELECTION).paths.build ? 0 : 1)'; then build=true; fi

required=(install release-notes file-sizes phone-contract typecheck code-check languages go-helper go-licenses browser-install edited-tests reached-tests)
if ((${#probes[@]})); then required+=(reached-probes); fi
if [[ $browser == true ]]; then required+=(browser-tests); fi
if [[ $build == true ]] || ((${#journeys[@]})); then required+=(build sandbox browser-media); fi
if [[ $build == true ]]; then required+=(critical-path critical-skips window-methods window-skips); fi
if ((${#journeys[@]})); then required+=(selected-journeys selected-skips selection-complete); fi

run_check release-notes bash scripts/release-notes-change.sh "$base"
run_check file-sizes node scripts/file-sizes.ts --headroom --base "$base"
run_check phone-contract node scripts/phone-contract-flag.ts --base "$base"
run_check typecheck pnpm typecheck
run_check code-check pnpm check
run_check languages bash scripts/languages-on-main.sh "$base"
run_check go-helper bash -c 'cd tailscale-helper && GOTOOLCHAIN=local go test -v -tags ts_omit_logtail -count=1 ./...'
run_check go-licenses node scripts/generate-tailscale-licenses.ts --check
run_check browser-install pnpm exec playwright install --only-shell chromium
run_check edited-tests pnpm test:repeats --base "$base" --workers 2
run_check reached-tests node scripts/unit-repeats.ts --reach --base "$base" --run
if ((${#probes[@]})); then
  run_check reached-probes pnpm test --project probe "${probes[@]}"
fi
if [[ $browser == true ]]; then
  run_check browser-tests pnpm test --project browser
fi

if [[ $build == true ]] || ((${#journeys[@]})); then
  run_check build pnpm build
  sandbox=$(node -p 'require("node:path").join(require("node:path").dirname(require("electron")), "chrome-sandbox")')
  test -f "$sandbox"
  sudo -n install -o root -g root -m 4755 "$sandbox" /tmp/fork-ci-chrome-sandbox
  test -u /tmp/fork-ci-chrome-sandbox
  rm "$sandbox"
  export CHROME_DEVEL_SANDBOX=/tmp/fork-ci-chrome-sandbox
  completed+=(sandbox)
  run_check browser-media pnpm exec playwright install ffmpeg
fi
if [[ $build == true ]]; then
  export PLAYWRIGHT_JSON_OUTPUT_FILE=playwright-report/source-results.json
  run_check critical-path scripts/on-screen.sh node scripts/journey-runs.ts --base "$base" --files tests/e2e/critical-path.spec.ts --alone-out playwright-report/alone -- --project=desktop
  run_check critical-skips node scripts/untagged-skips.ts "$PLAYWRIGHT_JSON_OUTPUT_FILE"
  export PLAYWRIGHT_JSON_OUTPUT_FILE=playwright-report/window-methods-results.json
  run_check window-methods scripts/on-screen.sh node scripts/journey-runs.ts --base "$base" --files tests/e2e/phase0-guardrails.spec.ts --alone-out playwright-report/alone-window-methods
  run_check window-skips node scripts/untagged-skips.ts "$PLAYWRIGHT_JSON_OUTPUT_FILE"
fi
if ((${#journeys[@]})); then
  export PLAYWRIGHT_JSON_OUTPUT_FILE=playwright-report/selected-results.json
  run_check selected-journeys scripts/on-screen.sh node scripts/journey-runs.ts --base "$base" --files "${journeys[*]}" --alone-out playwright-report/alone-selected
  run_check selected-skips node scripts/untagged-skips.ts "$PLAYWRIGHT_JSON_OUTPUT_FILE"
  run_check selection-complete node scripts/affected-journeys.ts --request --base "$base" --ran "${journeys[*]}"
fi
[[ ${required[*]} == "${completed[*]}" ]] || { echo 'Selected and completed Linux checks differ' >&2; exit 1; }
printf 'Selected and completed Linux checks: %s\n' "${completed[*]}"
