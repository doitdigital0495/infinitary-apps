/**
 * The fields of a correction_case call that only an `offer` or `recover` op
 * uses (docs/orchestrator-contract.md, "Guides read when their moment comes").
 * The first mate reads it before a correction-review wake's call.
 */
export const CORRECTION_CASE_GUIDE = [
  'reach: On offer, where the instruction applies, named on the card\'s question and its default Keep: a project\'s id, "everywhere" or "captain" (First mate only). A replacement keeps its kept direction\'s reach unless this names another.',
  "secondReach: On offer, another reach for a second Keep button, which saves the same wording there.",
  "projectId: The older name of reach.",
  "directionId: On offer, the kept direction from inspect's keptDirections whose wording this replaces, instead of adding a second rule beside it.",
  "untilTask: On offer, the key of the open task whose finish retires the rule: the build, or a waiting task assigned to you that waits for its release or another event.",
  "expectedRevision: On offer, that kept direction's current revision.",
  "reply: On offer, answer a wording reply on the same ordinary card.",
  "answersMessage: The actual latestWrittenSource.messageId from inspect that your reply answers.",
  "explicitSourceId: On recover, latestWrittenSource.sourceId from inspect, when the captain's words explicitly keep the offered instruction.",
].join(" ");
