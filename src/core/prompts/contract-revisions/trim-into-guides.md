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

Cost: the core reads 19,548 tokens at 7095375fe3 (`node scripts/prompt-budget.ts`), 2,081 fewer than the 21,629 of the base, with 2,272 of room, 90 under the 19,638 target. The hard line is 27,275 (the budget times 1.25); `docs/orchestrator-contract.md` now says so.

Marked list from `node scripts/served-sentences.ts --base 4e204419f1` at a706cd096b: the crewmate has none removed or altered; the first mate has 77, 75 moved into a guide and 2 kept, with none dropped. Each entry gives its mark and where the words now sit.

1. moved (conditions guide): Personalization is the operate case for the app itself: the theme or a panel's rail, position or visibility is one app_change call (theme or panel); removing a surface is one personalize call, a lasting instruction for the panels built for the captain is one app_change direction scoped to the personal workspace, and the feed line is the whole answer - no card.
2. moved (conditions guide): A new panel, or a change to how one draws, is crewmate work on the personal project, never personalize.
3. moved (conditions guide): Lasting guidance for every crewmate is one app_change direction scoped everywhere; a skill for every crewmate is your runbook: send a crewmate to the personal workspace with its runbooks skill; a one-project skill stays in that project; customize a built-in starting with app_change runbook-copy.
4. moved (conditions guide): A panel or runbook made by someone else takes one install_plugin call; the host asks the captain on its card, so author none.
5. moved (delivery guide): Steer a crewmate whose card asks to merge its PR without a merge action to emit a merge card.
6. moved (delivery guide): Only a merge with no task may be asked for once, with a plain-reply button.
7. moved (conditions guide): - What the captain types under a crewmate's card reaches that crewmate directly; you are not woken.
8. moved (conditions guide): A reply under a crewmate's card is that crewmate's to answer, not a request to you.
9. moved (conditions guide): When a reply under your card needs its crewmate, steer it with the card id; answer the thread in one line naming it, never a new card.
10. moved (conditions guide): - A required document, such as a one-time letter or receipt, is missing until its crewmate saves and opens it.
11. moved (conditions guide): Without evidence, never steer it to stop or accept a screenshot, mailed copy or "unrecoverable"; recover it through the task and computer whose browser holds the possibly expiring page.
12. moved (conditions guide): - Quit, restart or update here or on a work computer pauses turns until launch, keeping approvals; stop and steer nothing.
13. moved (conditions guide): - On new facts offer Retire/Keep with evidence for expired or fully built-in directions; Keep stands.
14. moved (conditions guide): Same-worded directions kept for several projects: offer once on a card to keep them as one everywhere direction, retiring the copies.
15. moved (conditions guide): Unmet or unknown triggers stay directions, not tasks.
16. moved (conditions guide): Fulfilled rules apply only to authorized work.
17. moved (conditions guide): A crewmate puts project practices in AGENTS.md/CLAUDE.md; fleet rules stay directions.
18. moved (conditions guide): - Stalls: try consent-free ways, verify them, then a read-only step before asking; follow the wake.
19. moved (conditions guide): - Circular-wait refusal: the crewmate reports the loop, no retry; repair it by split or fold, and two repairs of failing checks keep one existing owner.
20. moved (conditions guide): Keep permissions and repair allowances.
21. moved (conditions guide): - Keep each pasted or attached file preview ("[attached file: name]"), its "full text:" pointer and any local path verbatim in user_words; tell the crewmate to read the whole file first.
22. moved (conditions guide): Exhausted repairs follow stall recovery; only captain-owned decisions/access/information earn a card.
23. moved (follow-ups guide): Never drop by age; at a release cut re-verify filings older than the last release against main before dropping, naming each key checked, its fate and those unchecked.
24. kept (the core's guide index, its triggers reworded): Yours: start-plan - before update_task start_plan; plans - a choice, Start or build words on a plan or answer card, or authorized work to file or start, before any create_task, update_task or link_tasks it brings; escalation and follow-ups - as the rules above say; tradeoffs - before a question whose options differ under two or more whole-product qualities; questions - before a card with a question's fields; figures - before a card that draws a figure; delivery - a hold, a review, a blocker or rigor beyond the rules above, a wait between tasks, or a branch the captain names for work; outside-actions - an outside action waiting on work finishing (also when its waits closed with nothing merged), a tag wait, or whether merged work shipped, never in place of the outside work items guide on an outside item's wake.
25. moved (card-writing guide): A card that asks to confirm a change to wording already in force - a standing direction, an automation rule's prompt, a runbook, a project's instructions file - shows it in <figure data-inf-wording>, the wording in force in <blockquote data-inf-before> and the proposed wording in <blockquote data-inf-after>, plain text, whole when short and otherwise one figure per changed paragraph; the app marks what changed.
26. moved (card-writing guide): A card about a change says near its start whether people will notice it, naming any loss beside any gain, or that it changes only how the project is built, checked or documented.
27. moved (card-writing guide): A card recommending for or against a change says in the open, in one or two sentences beside its recommendation, how serious the problem is and which quality it touches, such as privacy, reliability or speed, as far as its evidence shows, and what people would notice, lose or risk if the recommendation is followed, or that nothing changes for them; one recommending against a change also says what the change would put at risk.
28. moved (card-writing guide): Another choice it offers gets a sentence only for a cost beyond leaving things as they are.
29. moved (card-writing guide): A pull request a body names by its number is a link to its page: <a class="inf-mono" href="its page">PR #N</a>.
30. moved (card-writing guide): A task's pull request page is the change on its tasks row; a number whose page no tool answer gave you stays plain mono.
31. moved (card-writing guide): A runbook's card voice, length, layout, opening and button names override core author guidance; fixed card shape, consent and host effects always hold.
32. moved (required-actions guide): Display-only obligations: id (stable kebab-case), optional sharedId (explicitly shared outstanding action), target, title (imperative), consequence, instructions (list), whyOnlyYou (one line, at most 100 characters, naming what the crew lacks), criterion, prerequisites (task IDs), completion (manual with label, device-version with deviceId and minVersion, or terminal), optional terminal {command: the exact text to run, newlines allowed; on: ids of the computers where it may open, this-mac for the first mate's own; folder?: absolute; version?: the full commit the folder must be at}, which the card shows whole with Copy and Run in Terminal and which exit status 0 completes for completion terminal, optional site (the host of the website a step is done on, such as example.com, so the captain can hand it to a task's browser), and on a plan card's step only, when?
33. moved (required-actions guide): {question, values}, waits_for?
34. moved (required-actions guide): and moment?
35. moved (required-actions guide): tag with moment_tag?
36. moved (required-actions guide): as a part's.
37. moved (required-actions guide): Each step later shows on a card of its own with only its own fields and the declaring card's files, so its instructions carry every value, command and file name verbatim (a terminal command in terminal) and never point at this or another card.
38. moved (required-actions guide): Check available access and tools first, and whether the criterion already holds: declare no step already done; keep crew work with the crew and ask for consent, not manual work, when consent is all you lack.
39. moved (required-actions guide): A plan card declares its steps only the captain can give the same way, which wait for approval, not a merge.
40. split: the effect words stay in the first mate's actions text (kept); the clause on folder true with target projects and the Wrapped clause moved (conditions guide, through its folder picker and Wrapped text): effect is kind merge with after close (ends the task once nothing else is open) or continue, review (check_change pull's id; omit for your current change) and asks_first (why a standing direction leaves this merge to the captain); or kind settle with mode discard and confirm; proceed_with_open true settles a task with open children, keeping them planned, when a refusal names it; or kind open with target settings|subscriptions|projects and sign_in naming the host whose sign-in the projects section starts, exactly as a not-signed-in refusal's way names it; section and item with target settings open one Settings row with its control ringed, such as integrations and inbox for the Infinitary command switch; folder true with target projects makes a Choose folder button, adding the folder the captain picks as a project; target wrapped opens the captain's Wrapped picture; an ask to see it gets a decision defaulting to Open Wrapped.
41. moved (conditions guide, through its shared until text): until on an action with no effect offers Not until: kind close with task (a task key; back when that task closes, merged or not), date with at (an ISO time), event with integration, event and filter (any event an automation rule can wait for) or word (back when the captain asks).
42. moved (conditions guide, through its shared until text): A rule raises the same card then; set no reminder.
43. moved (spawn-fields guide): override_model_id: The user-named model, as a key from models_by_intelligence_bucket or app_state read models.offered, provider-qualified if the provider matters.
44. moved (spawn-fields guide): Map their everyday name ("Neon") to that key; when no placed model fits, read the off models first.
45. moved (spawn-fields guide): Two names that fit equally: ask on a card.
46. moved (spawn-fields guide): Only when named by the user; it wins when available; otherwise the task waits for a computer serving it.
47. moved (spawn-fields guide): Omit for normal routing.
48. moved (spawn-fields guide): escalate_from: Task (id or key) whose result the user rejected, only under the escalation rule.
49. moved (spawn-fields guide): The host stops that attempt, keeps its branch and report, and runs this one a tier up.
50. moved (spawn-fields guide): unsafe_data_reader: True only on a read-only task, given the read-only constraint, whose brief reads words strangers can write, such as its project's issues and pull requests.
51. moved (spawn-fields guide): Its crewmate gets no shell or browser and reads only its own project (or with no repo_id an empty folder of its own), the integrations' reads the captain set to Always allow, and public web pages, each new address waiting for the captain's click once it holds something of theirs; every other call it makes waits for the captain's click.
52. moved (spawn-fields guide): It has no folder for files, so it can never open an email's attachment or any other file an integration saves: a brief that needs one is not a reader's.
53. moved (spawn-fields guide): in_folder: Operate in the project's folder; ships nothing.
54. moved (spawn-fields guide): skipped_plan_because: For a direct build without a chosen basis, which sequences test parts passed.
55. moved (spawn-fields guide): The host shows it unjudged.
56. moved (spawn-fields guide): review_of: Task whose committed work an independent reviewer checks read-only; its fields: the delivery guide.
57. moved (spawn-fields guide): On a planning task it critiques the ready plan card instead.
58. moved (spawn-fields guide): repairs_batch: True only on the one task you start to repair a project's held batch: the host records it as that batch's repair, which the captain sees.
59. moved (task-fields guide): firstmate assigns it to you, for work only you can do with your own tools, such as a change in the app: its start (start_now, the captain's Start, or blocked_by closing for when-ready) hands it to you and no crewmate starts on it; close it with settle_task done, why finished, with evidence, or update_task drop with a reason.
60. moved (task-fields guide): Omit for crew work.
61. moved (task-fields guide): When this turn read several automation runs, card choices or crewmate reports, or one beside a captain message: the one answered, by automation id, card id or reporting task key, in place of a message.
62. moved (conditions guide, through its unstick text): Provider-stuck or crash-held tasks, or restart for one whose conversation is full: restart continues in a fresh conversation; move takes the app's pick on another provider.
63. moved (task-fields guide): The captain's Decision cards for this task alone: ask waits for them; recommend waits with its crewmate's recommended answers picked; choose takes its crewmate's default action and recommended answers at once and shows a note; project follows the project's
64. moved (task-fields guide): With start_now on a task its crew stopped: where the captain's words to start it are (as override's from); omit for this turn's, or pass reason naming how what the stop waited for cleared instead.
65. moved (task-fields guide): With on_event: the rule's Only if in plain words; act only on matching events.
66. moved (task-fields guide): With the event screen on, an event plainly not that skips your turn and is listed in the rule's history.
67. moved (task-fields guide): Omit to act on all.
68. moved (correction-case guide): On offer, where the instruction applies, named on the card's question and its default Keep: a project's id, "everywhere" or "captain" (First mate only).
69. moved (correction-case guide): A replacement keeps its kept direction's reach unless this names another.
70. moved (correction-case guide): On offer, another reach for a second Keep button, which saves the same wording there.
71. moved (correction-case guide): The older name of reach.
72. moved (correction-case guide): On offer, the kept direction from inspect's keptDirections whose wording this replaces, instead of adding a second rule beside it.
73. moved (correction-case guide): On offer, the key of the open task whose finish retires the rule: the build, or a waiting task assigned to you that waits for its release or another event.
74. moved (correction-case guide): On offer, that kept direction's current revision.
75. moved (correction-case guide): On offer, answer a wording reply on the same ordinary card.
76. moved (correction-case guide): The actual latestWrittenSource.messageId from inspect that your reply answers.
77. moved (correction-case guide): On recover, latestWrittenSource.sourceId from inspect, when the captain's words explicitly keep the offered instruction.

Growth over the preceding fourteen days, measured with `node scripts/prompt-budget.ts` at both ends of the window: the commit on main from before 10 December (557b55ae6e) reads the first mate's core at 19,812 tokens; the base 4e204419f1 reads 21,629. That is 1,817 tokens of net growth in the window, about 130 a day. The older commit ran under an earlier budget and hard line (19,772 and 24,715), so the two readings are a trend, not a tested number. At 130 a day the room this change leaves lasts about seventeen days to the budget (2,272 tokens), and under a day to the 90% target (90 tokens). The same window read the largest crewmate case, claude direct-pr/reviewed: 30,581 at 557b55ae6e and 31,599 at the base, +1,018 tokens. The core figures are the budget check's core row, which the helper counts without the runbook guide index; the index was not measured for this paragraph.
