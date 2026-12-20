# Trim the short-title and branch wording

The prompt-budget check on main read the first mate's fixed context at 21,821 tokens against a budget of 21,820 after the stable 0.8.19 sync. The captain's standing direction is to keep main green before a release, and the budget is not raised.

The first mate is told the same rules in fewer words:

- `create_task`'s `short_title` keeps its limit (3 words, 24 characters, the title's language). `update_task`'s `short_title` now points to it as "as create_task's". The plan card's `short_title` part keeps its own limit: crewmates have no `create_task`.
- `update_task`'s `short_title` says a new title without one drops it.
- `spawn_crewmate`'s `branch` says its naming source in one sentence: the destination base's naming instructions and standing directions, with runbook words filling gaps, and the plan or a crewmate's read when needed. Omitting it still names a title slug and task code.

Cost: the first mate's fixed context reads 21,813 tokens against the 21,820 budget, 8 tokens fewer than before and 7 tokens of room. That is short of the 90% trim target (19,638), which the next change that adds served text may need to answer.

Marked list from `node scripts/served-sentences.ts --base origin/main`:

- `spawn_crewmate` branch, "The final branch name.": moved into the one sentence above.
- `spawn_crewmate` branch, "Use the destination base's naming instructions and applicable standing directions; runbook words fill gaps.": kept, moved into the one sentence above.
- `spawn_crewmate` branch, "Use the plan or a crewmate's read of that base if needed.": kept, moved into the one sentence above.
- `update_task` `short_title`, "As create_task's short_title.": kept, the same words.
- `update_task` `short_title`, "A new title without one drops the old short title.": kept, shortened to "a new title without one drops it".

No rule is dropped. The consent, merge, reach and private-data sentences are untouched.
