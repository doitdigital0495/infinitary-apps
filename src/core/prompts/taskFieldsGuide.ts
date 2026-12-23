/**
 * The rules of the task fields a turn rarely sets (docs/orchestrator-contract.md, "Guides read when their moment comes"):
 * create_task's doer and origin, update_task's from and decision_cards, and schedule_prompt's event_waits_for.
 * The first mate reads the task-fields guide before setting one of them.
 */
export const TASK_FIELDS_GUIDE = [
  "doer: firstmate assigns it to you, for work only you can do with your own tools, such as a change in the app: its start (start_now, the captain's Start, or blocked_by closing for when-ready) hands it to you and no crewmate starts on it; close it with settle_task done, why finished, with evidence, or update_task drop with a reason. Omit for crew work.",
  "origin: When this turn read several automation runs, card choices or crewmate reports, or one beside a captain message: the one answered, by automation id, card id or reporting task key, in place of a message.",
  "from: With start_now on a task its crew stopped: where the captain's words to start it are (as override's from); omit for this turn's, or pass reason naming how what the stop waited for cleared instead.",
  "decision_cards: The captain's Decision cards for this task alone: ask waits for them; recommend waits with its crewmate's recommended answers picked; choose takes its crewmate's default action and recommended answers at once and shows a note; project follows the project's",
  "event_waits_for: With on_event: the rule's Only if in plain words; act only on matching events. With the event screen on, an event plainly not that skips your turn and is listed in the rule's history. Omit to act on all.",
].join("\n");
