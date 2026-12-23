# Move the conditional passages into guides

The prompt-budget check read the first mate's fixed context at 21,629 tokens on the trimmed main, 191 under the budget of 21,820 and 1,991 over the 90% trim target of 19,638. The budget is not raised and the check is not weakened.

Passages only some turns need now sit in guides the first mate reads when their moment comes. Each rule has one home: the core names the guide in its index, and the guide holds the rule in the same words. A protected sentence did not move.

- `required-actions`: the fields of a card's `required_actions` entry, its terminal step and the check before declaring one.
- `conditions`: the conditional cases of the standing rules: a required document, stalls, direction facts (new facts, several projects, an unmet trigger), a circular wait, a pasted or attached file, a reply under a card, a quit, restart or update, personalization, panels, runbooks, a folder picker, Wrapped, Not until, `unstick` and an exhausted repair.
- `correction-case`: the offer and recover fields of a `correction_case` call.
- `spawn-fields`: the rarely set fields of `spawn_crewmate`'s `shape`.
- `card-writing`: a card's noticeability line, its recommendation, its pull request link, its wording change and a runbook's card voice.
- `task-fields`: `create_task`'s `doer` and `origin`, `update_task`'s `from` and `decision_cards`, and `schedule_prompt`'s `event_waits_for`.
- `delivery` and `follow-ups`: a crewmate's card asking to merge without a merge action, and the drop rule for old filings at a release cut.

The core's index names each new guide and its moment. Each rule the moves touch has a ledger entry in `tests/firstmate-fixed-context.test.ts` whose home is the guide, and the guide tests read the moved wording from the guide.

Cost: the core reads 19,545 tokens, 2,084 fewer than before, with 2,275 of room, 93 under the 19,638 target. The hard line is 27,275 (the budget times 1.25); `docs/orchestrator-contract.md` now says so.

Marked list from `node scripts/served-sentences.ts`:

- Moved: the sentences listed above, each word for word in its guide.
- Kept: the protected sentences, including the CI sentences "Green: the crewmate's merge card decides, never you;" and "Not green: failed-step/log diagnosis; own regression repair; evidenced flake reserve one failed-job rerun;", which stay in the core.
- Reworded for the move: the pointer sentences on each moved field ("Its rule is in the task-fields guide, read before setting it.", and so on). The first mate's `required_actions` schema carries only a pointer to the required-actions guide; a crewmate's schema keeps the full description, since a crewmate has no guide.
- Dropped: none.
