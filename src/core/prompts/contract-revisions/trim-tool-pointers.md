# Trim the tool pointers and seven repeats

The prompt-budget check on main read the first mate's fixed context at 21,841 tokens against a budget of 21,820 after integrations were listed by group. The budget is not raised.

The first mate is told the same rules in fewer words:

- A field that takes what another tool's field of the same name takes says "As create_task's." or "As spawn_crewmate's.", without repeating its own name. `update_task`'s `blocked_by` keeps its longer form, which a test holds.
- Seven repeats go, each still said in the home named below.

Cost: the first mate's fixed context reads 21,629 tokens, 212 fewer, with 191 of room. A crewmate's text is unchanged. That is short of the 90% trim target (19,638): what is left to cut is passages only some turns need, and moving one into a guide or a wake is a change of its own (`docs/orchestrator-contract.md`, "How a trim works").

Marked list from `node scripts/served-sentences.ts`:

- The pointers, 40 sentences on `emit_card`, `spawn_crewmate`, `steer_crewmate`, `interrupt_crewmate`, `settle_task`, `create_task`, `update_task`, `link_tasks`, `schedule_prompt`, `flag_missed_escalation`, `flag_duplicate`, `record_knowledge`, `use_integration`, `app_change`, `personalize` and `install_plugin`: kept. "As create_task's origin." is now "As create_task's." on the field `origin`, and so for each name; words after the pointer, such as ", before start; empty clears it", are the same.
- Core, operate, "a card only when something needs the captain": moved to the output contract, "A card is allowed only when work cannot move forward without a captain decision, or the captain cannot move forward without seeing that fact."
- `create_task`, "when-ready can start now; declare blocked_by.": moved to its `start_policy`, "when-ready starts when blocks/holds clear.", and its `blocked_by`, "Required for when-ready; [] declares none."
- `update_task`, "Use replaced_by for replacement": moved to its `replaced_by`, "With drop: task (key or id) doing its work". "Use settle_task for started work." is kept.
- `link_tasks` `from` and `to`, "Edge's starting task (id or key)" and "Edge's target task (id or key)": moved to its description, "Record a typed edge between tasks (ids or keys). blocks: `to` neither starts nor merges until `from` closes".
- `open_work` `next`, "The next part an earlier read named": moved to its description, "For long reads pass the named next for remaining parts."
- `personalize` `evidence` and `surface`, "The captain's words that asked for this" and "A surface id from your-surfaces": moved to its description, "with evidence of their words" and "Name a surface by id from your-surfaces."
- `app_change` `computer`, "For a window's own setting (window true in app_state): the Mac, by name or id, that controls this one" and "Omit it for this computer.": moved to `app_state`'s `computer`, "For a window's own setting (window true): the computer, by name or id, that controls this one" and "Omit it for this computer.", which it now points to. "whose window the captain means, usually the one captain_at names" is kept.

No rule is dropped, and no protected sentence or test wording is touched.
