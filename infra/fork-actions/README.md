# Fork GitHub Actions Allowlist

This directory holds the fork-only GitHub Actions settings, workflow allowlist and repository variables for running check workflows on free GitHub-hosted runners on a public fork while keeping upstream-only workflows disabled.

## What is tracked

- `allowlist.json`: declares `requirePublic: true`, Actions permissions (`enabled: true`, `allowed_actions: "all"`), fork pull request contributor approval policy (`all_external_contributors`), the merge settings of its pull requests (`repoSettings`: merge commits only, so an upstream sync keeps its history and upstream's release tags stay ancestors of fork main, which `scripts/fork-release.ts resolve` needs for the rollback target), the 25 active workflows (`activeWorkflows`): the check and verification workflows and the fork's own dispatch-only `fork-release.yml` (`docs/alpha.md`), and the repository variables those workflows read (`variables`):
  - `MAC_QUEUES` sends the phone check's jobs (`phone` and `phone_small`) to GitHub's free standard `xcode-27` Macs.
  - `PHONE_MAC_PACE` is `5`: those Macs take four to five times the minutes of the phone Macs the phone check's limits and deadlines were measured on, so its jobs, steps and gate deadlines stretch five times (`docs/testing.md`, "Native phone checks"). Its longest job then stays inside GitHub's 360-minute limit for a hosted job, which `tests/fork-actions.test.ts` checks.
  - `PHONE_SMALL_MAC` is `skip-simulators`: those Macs' 3 processors are below the 4 one simulated device needs, so each phone job there runs the phone's Swift package tests, builds the app and runs any part on the Mac itself, and skips its simulator passes, naming each one in its log, an annotation and its step summary (`docs/testing.md`, "Native phone checks"). A bigger Mac on those queues runs every pass again with no change here.
- `../../scripts/fork-actions-apply.ts`: reads saved `github_read` JSON responses (with no tokens or network calls), refuses upstream (`infinitary-labs/*`) or non-public repositories, plans any `github_write` calls needed (`--plan`), and verifies zero drift (`--verify`). It creates or rewrites only the variables it tracks and leaves the fork's other variables alone.

## After an upstream sync

Workflows newly added by upstream arrive `active` on GitHub. After syncing a fork with upstream, the crew re-applies and verifies the allowlist through `github_read` and `github_write`:

1. Read the current fork state with `github_read` and save the responses to temp files:
   - `GET /repos/<owner>/infinitary-apps`
   - `GET /repos/<owner>/infinitary-apps/actions/permissions`
   - `GET /repos/<owner>/infinitary-apps/actions/permissions/fork-pr-contributor-approval`
   - `GET /repos/<owner>/infinitary-apps/actions/workflows?per_page=100`
   - `GET /repos/<owner>/infinitary-apps/actions/variables?per_page=30`
2. Plan the required writes:
   ```bash
   node scripts/fork-actions-apply.ts --plan \
     --repo-file repo.json \
     --permissions-file permissions.json \
     --approval-file approval.json \
     --workflows-file workflows.json \
     --variables-file variables.json
   ```
3. Run each returned `PUT`, `POST` or `PATCH` write through `github_write`.
4. Read the same endpoints back with `github_read` and verify zero drift:
   ```bash
   node scripts/fork-actions-apply.ts --verify \
     --repo-file repo.json \
     --permissions-file permissions.json \
     --approval-file approval.json \
     --workflows-file workflows.json \
     --variables-file variables.json
   ```

## Known hosted-runner gaps on a fork

With `LINUX_RUNNER`, `LINUX_QUEUES`, `MAC_RUNNER` and `WINDOWS_RUNNER` left unset, and `MAC_QUEUES` naming only the phone check's queues, check workflows (`ci.yml`, `docs-site.yml`, `verify.yml`, etc.) default to GitHub-hosted runners (`ubuntu-24.04`, `macos-15`, `windows-2025`), and `phone.yml`'s `native-phone` jobs run on hosted `xcode-27` Macs at `PHONE_MAC_PACE`, without their simulator passes (`PHONE_SMALL_MAC`), except:

- `phone.yml`'s `scene-evidence` job, which falls back to the self-hosted `mini-mac` label while `MAC_QUEUES` names no `light` queue.
- `windows.yml` (fresh Windows 11 jobs at lines 613 and 862 request `shell-pc-win11` runner labels that have no hosted fallback).

Both start on the fork only by manual dispatch (`workflow_dispatch`): `phone.yml`'s one caller `ios-release.yml` is disabled, and `windows.yml`'s callers are `batch-checks.yml` (for `infinitary-batch/*` pull requests) and the disabled `contributors.yml`. Ordinary pull request checks are unaffected.
