# Credits past the allowance

Provider answers the credits fact, and Codex's saved resets, are read from (`docs/quota.md`, "Credits past the allowance").
Each file is one whole answer as the provider sends it, read by `src/core/quota/credits.test.ts`, `src/core/claude/claudeEvents.test.ts` and their neighbours.

- `claude-usage.json`: Claude's usage reading of a Max account with extra usage switched off, captured live.
- `codex-usage-credits.json`: ChatGPT's Codex usage reading of a Pro account with credits and one saved reset that does not apply yet (`docs/quota.md`, "Saved resets"), captured live and trimmed of the account's identity.
- `codex-reset-details.json`: one available and one redeemed reset, adapted from the [official Codex client’s reset-details contract test](https://github.com/openai/codex/blob/8f32b721518ed23248d81ecf653317182acb3951/codex-rs/backend-client/src/client/rate_limit_resets_tests.rs), not a live capture. The usage capture’s reported count and this response both describe one available reset.
- `claude-rate-limit-*.json`: the reading the Claude client pushes mid-session, on extra usage and out of credits, written from the client's published `SDKRateLimitInfo` type, not captured live.
- `claude-rate-limit-credits-required.json`: the reading the client pushes when the model asked for needs usage credits and they are spent while the plan window still has room: `rejected` against that window with `errorCode` `credits_required`, written from the same type, not captured live.
