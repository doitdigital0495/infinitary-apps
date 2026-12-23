import { REVIEW_BRIEF_OPENING } from "../../../src/core/orchestrator/intentBrief";
import { PROVIDER_FAILED_RETRY_LINE } from "../../../src/core/orchestrator/wakes";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { isTaskRequest, sinceLastUser, spawnedTaskOf } from "../providerRequest";

/**
 * Several crewmates at work at once, each showing another posture, which the
 * app reads for the whole crew in one pass (INA-462's approved plan). One
 * prompt has the first mate start three tasks and a part under the third: one
 * reports a wait on someone outside the crew, one is ready for guidance, one
 * waits with its part, and the part keeps a background command running, as a
 * reviewer does that the journey starts later.
 */
export const CREW_POSTURES_PROMPT = "start the export crew";

export const CREW_POSTURES = {
  vendor: "Ask the vendor for the export",
  sheet: "Lay out the export sheet",
  release: "Release the export",
  part: "Check the export totals",
} as const;
export type PosturedTask = keyof typeof CREW_POSTURES;
/** The project the crew works in: a review reads a commit on the task's branch. */
export const CREW_PROJECT_ID = "repo-exports";

export const VENDOR = "the vendor";
/** The provider refuses the turn that first carries this, so it goes back to its lane. */
export const REFUSED_GUIDANCE = "Add the totals row.";
export const SHEET_GUIDANCE = "Use the new column order.";
/** Ends the declared wait: the report that answers it declares none. */
export const VENDOR_GUIDANCE = "The vendor sent the export.";
/** What a crewmate reports of guidance it was served. */
export const appliedReport = (guidance: string) => `Applied: ${guidance}`;

const GUIDANCE = [REFUSED_GUIDANCE, SHEET_GUIDANCE, VENDOR_GUIDANCE];

const KEEP_WORKING: ScriptedCall = {
  name: "bash",
  args: { command: "tail -f /dev/null", background: true },
};

const FIRST_CALL: Record<PosturedTask, ScriptedCall> = {
  vendor: {
    name: "report",
    args: {
      text: "The export has not arrived yet.",
      work_wait: {
        owner: VENDOR,
        observation: "The vendor has not sent the export.",
        cheapestWay: "Use last week's file.",
        outside: true,
      },
    },
  },
  sheet: { name: "report", args: { text: "The sheet is laid out." } },
  release: { name: "report", args: { text: "The release is ready but for its totals." } },
  part: KEEP_WORKING,
};

export const crewPostures: Scenario = () => {
  let refused = false;
  return ({ body, isFirstmate, wantsStream }) => {
    if (!wantsStream) return undefined;
    const { user, results } = sinceLastUser(body);
    if (isFirstmate) return user.includes(CREW_POSTURES_PROMPT) ? startCrew(results) : undefined;
    // Before the tasks: a reviewer's brief carries its builder's goal line too.
    if (body.includes(REVIEW_BRIEF_OPENING))
      return results.length ? { text: "" } : { calls: [KEEP_WORKING] };
    const task = (Object.keys(CREW_POSTURES) as PosturedTask[]).find((name) =>
      isTaskRequest(body, CREW_POSTURES[name]),
    );
    if (!task) return undefined;
    if (results.length) return { text: "" };
    // A refused message goes again without its words, which the conversation already holds.
    const guidance = user.includes(PROVIDER_FAILED_RETRY_LINE)
      ? [REFUSED_GUIDANCE]
      : GUIDANCE.filter((words) => user.includes(words));
    if (!guidance.length) return { calls: [FIRST_CALL[task]] };
    if (guidance.includes(REFUSED_GUIDANCE) && !refused) {
      refused = true;
      return {
        refusal: {
          status: 400,
          error: { type: "invalid_request_error", message: "The request was refused." },
        },
      };
    }
    return { calls: [{ name: "report", args: { text: appliedReport(guidance.join(" ")) } }] };
  };
};

function startCrew(results: string[]): ScenarioAnswer {
  const start = (task: PosturedTask, more: Record<string, unknown> = {}): ScriptedCall => ({
    name: "spawn_crewmate",
    args: {
      title: CREW_POSTURES[task],
      // `isTaskRequest` knows a crewmate's request by this goal line.
      goal: `Complete the task "${CREW_POSTURES[task]}"`,
      user_words: CREW_POSTURES_PROMPT,
      repo_id: CREW_PROJECT_ID,
      shape: { rigor_ask: "quick" },
      ...more,
    },
  });
  if (results.length === 0) return { calls: [start("vendor"), start("sheet"), start("release")] };
  if (results.length === 3)
    return { calls: [start("part", { parent: spawnedTaskOf(results[2]) ?? "missing" })] };
  return { text: "The export crew is at work." };
}
