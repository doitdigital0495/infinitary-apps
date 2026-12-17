# Fork GitHub Actions Allowlist

This directory holds the fork-only GitHub Actions settings and workflow allowlist for running check workflows on free GitHub-hosted runners on a public fork while keeping upstream-only workflows disabled.

## What is tracked

- `allowlist.json`: declares `requirePublic: true`, Actions permissions (`enabled: true`, `allowed_actions: "all"`), fork pull request contributor approval policy (`all_external_contributors`), and the 23 active check/verification workflows (`activeWorkflows`).
- `../../scripts/fork-actions-apply.ts`: reads saved `github_read` JSON responses (with no tokens or network calls), refuses upstream (`infinitary-labs/*`) or non-public repositories, plans any `github_write` calls needed (`--plan`), and verifies zero drift (`--verify`).

## After an upstream sync

Workflows newly added by upstream arrive `active` on GitHub. After syncing a fork with upstream, the crew re-applies and verifies the allowlist through `github_read` and `github_write`:

1. Read the current fork state with `github_read` and save the responses to temp files:
   - `GET /repos/<owner>/infinitary-apps`
   - `GET /repos/<owner>/infinitary-apps/actions/permissions`
   - `GET /repos/<owner>/infinitary-apps/actions/permissions/fork-pr-contributor-approval`
   - `GET /repos/<owner>/infinitary-apps/actions/workflows?per_page=100`
2. Plan the required writes:
   ```bash
   node scripts/fork-actions-apply.ts --plan \
     --repo-file repo.json \
     --permissions-file permissions.json \
     --approval-file approval.json \
     --workflows-file workflows.json
   ```
3. Run each returned `PUT` write through `github_write`.
4. Read the same endpoints back with `github_read` and verify zero drift:
   ```bash
   node scripts/fork-actions-apply.ts --verify \
     --repo-file repo.json \
     --permissions-file permissions.json \
     --approval-file approval.json \
     --workflows-file workflows.json
   ```

## Known hosted-runner gaps on a fork

With `LINUX_RUNNER`, `LINUX_QUEUES`, `MAC_RUNNER`, `MAC_QUEUES`, and `WINDOWS_RUNNER` left unset, check workflows (`ci.yml`, `docs-site.yml`, `verify.yml`, etc.) default to GitHub-hosted runners (`ubuntu-24.04`, `macos-15`, `windows-2025`), except:

- `phone.yml` (`native-phone` job at line 330 reads `fromJSON(vars.MAC_QUEUES)` with no fallback and fails when `MAC_QUEUES` is unset; `scene-evidence` job at line 670 falls back to the self-hosted `mini-mac` label).
- `windows.yml` (fresh Windows 11 jobs at lines 613 and 862 request `shell-pc-win11` runner labels that have no hosted fallback).

Both gap workflows start on the fork only by manual dispatch (`workflow_dispatch`): `phone.yml`'s one caller `ios-release.yml` is disabled, and `windows.yml`'s callers are `batch-checks.yml` (for `infinitary-batch/*` pull requests) and the disabled `contributors.yml`. Ordinary pull request checks are unaffected.
