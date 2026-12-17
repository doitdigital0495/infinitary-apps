# Fork GitHub Actions Allowlist

This directory holds the fork-only GitHub Actions settings and workflow allowlist for running check workflows on free GitHub-hosted runners on a public fork while keeping upstream-only workflows disabled.

## What is tracked

- `allowlist.json`: declares the required public-repo Actions permissions (`enabled: true`, `allowed_actions: "all"`), fork pull request contributor approval policy (`all_external_contributors`), and the 23 active check/verification workflows (`activeWorkflows`).
- `../../scripts/fork-actions-apply.ts`: applies and verifies the settings and workflow enable/disable states against GitHub's REST API, refusing upstream (`infinitary-labs/*`) or non-public repositories.

## After an upstream sync

Workflows newly added by upstream arrive `active` on GitHub. After syncing a fork with upstream, re-apply and verify the allowlist:

```bash
GITHUB_TOKEN=... node scripts/fork-actions-apply.ts --repo <owner>/infinitary-apps --apply
```

To verify without changing anything:

```bash
GITHUB_TOKEN=... node scripts/fork-actions-apply.ts --repo <owner>/infinitary-apps --verify
```

## Known hosted-runner gaps on a fork

With `LINUX_RUNNER`, `LINUX_QUEUES`, `MAC_RUNNER`, `MAC_QUEUES`, and `WINDOWS_RUNNER` left unset, check workflows (`ci.yml`, `docs-site.yml`, `verify.yml`, etc.) default to GitHub-hosted runners (`ubuntu-24.04`, `macos-15`, `windows-2025`), except:

- `phone.yml` (`native-phone` job) reads `fromJSON(vars.MAC_QUEUES)` with no fallback and fails when `MAC_QUEUES` is unset.
- `windows.yml` (fresh Windows 11 jobs) requests `shell-pc-win11` runner labels that have no hosted fallback.
