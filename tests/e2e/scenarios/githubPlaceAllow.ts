import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { WRITE_ANSWERED_LEAD } from "../../../src/core/orchestrator/deliveryWakes";
import { browserShellMessages } from "../browserScript";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool, providerMessages, sinceLastUser } from "../providerRequest";

/** One named GitHub action a crewmate calls, and the words of its input that tell it from the others. */
export type GitHubCall = {
  action: "create_issue" | "delete_comment";
  method: "POST" | "DELETE";
  path: string;
  body?: string;
  own: string;
};

const LAB = "/repos/octo/meterlab";
const BOX = "/repos/octo/meterbox";

export function createIssue(project: string, title: string): GitHubCall {
  const path = `${project}/issues`;
  return {
    action: "create_issue",
    method: "POST",
    path,
    body: JSON.stringify({ title }),
    own: title,
  };
}

export function deleteComment(project: string, comment: number): GitHubCall {
  const path = `${project}/issues/comments/${comment}`;
  return { action: "delete_comment", method: "DELETE", path, own: path };
}

/** The call as the integrations command takes it. */
export function inputOf({ method, path, body }: GitHubCall): object {
  return { method, path, ...(body === undefined ? {} : { body }) };
}

/**
 * A crewmate changes one GitHub project through the app's sign-in (INF-7339
 * piece 1, `integration-place-allow.spec.ts`): a brief carrying this marker
 * makes each of these calls once, in order, each in its own shell. A call
 * kept for the captain makes it report that it waits on the card; the
 * captain's answer, or a call that ran, moves it to the next. After the last
 * it reports what it heard after the prefix.
 */
export const GITHUB_PLACE_MARKER = "add the meter notes to meterlab through GitHub";
export const GITHUB_PLACE_REPORT_PREFIX = "GitHub answered: ";
export const GITHUB_PLACE_REASON = "Add the meter notes you asked for to meterlab.";
export const GITHUB_PLACE_CALLS = [
  createIssue(LAB, "Meter notes for the hall"),
  createIssue(LAB, "Meter notes for the cellar"),
  createIssue(LAB, "Meter notes for the roof"),
  deleteComment(LAB, 1),
] as const;

/**
 * Always allow here (INF-7339 piece 2, `integration-place-always.spec.ts`):
 * one task files the readings, and the captain keeps its place; a second
 * task then files one in the same project, one in another project, and
 * removes a comment in the first.
 */
export const GITHUB_ALWAYS_MARKER = "file the meter readings in meterlab through GitHub";
export const GITHUB_ALWAYS_REASON = "File the meter readings you asked for in meterlab.";
export const GITHUB_ALWAYS_CALLS = [createIssue(LAB, "Meter readings")] as const;
export const GITHUB_LATER_MARKER = "follow up on the meter readings through GitHub";
export const GITHUB_LATER_REASON = "Follow up on the meter readings you asked for.";
export const GITHUB_LATER_CALLS = [
  createIssue(LAB, "Odd meter readings"),
  createIssue(BOX, "Late meter readings"),
  deleteComment(LAB, 1),
] as const;

function commandOf(call: GitHubCall, reason: string): string {
  return `${INTEGRATIONS_COMMAND} call GitHub ${call.action} '${JSON.stringify(inputOf(call))}' --reason '${reason}'`;
}

/**
 * Whether the conversation already carries this call. Its command sits in the
 * request escaped once or twice, so the call's own words are found by the
 * quote that ends them: two issues in one project share a path.
 */
export function issued(body: string, call: GitHubCall): boolean {
  return new RegExp(`"${call.own}\\\\*"`).test(body);
}

/** A crewmate whose brief carries `marker` makes `calls` in order, as the file's head says. */
function githubWrites(marker: string, reason: string, calls: readonly GitHubCall[]): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream || !body.includes(marker)) return undefined;
      const current = sinceLastUser(body);
      if (calledTool(current.tail, "report")) return { text: "Waiting for the captain." };
      const next = (heard: string): ScenarioAnswer => {
        const call = calls.find((one) => !issued(body, one));
        if (!call)
          return {
            calls: [{ name: "report", args: { text: `${GITHUB_PLACE_REPORT_PREFIX}${heard}` } }],
          };
        return { calls: [{ name: "bash", args: { command: commandOf(call, reason) } }] };
      };
      const answered =
        current.user.includes(WRITE_ANSWERED_LEAD) ||
        current.user.startsWith("[fm-op] the captain's click on ask");
      if (answered && !calledTool(current.tail, "bash")) return next(current.user);
      if (!calledTool(body, "bash")) return next("");
      // The shell can answer before the app does: read its kept answer with the
      // bare command, as the Notes scenarios do (INF-3046).
      const shell = browserShellMessages(providerMessages(body));
      if (shell.pending) return { text: "The integrations command is still running." };
      const answer = shell.readings.findLast((message) => message.role === "tool")?.text ?? "";
      if (/^running: /m.test(answer) || /^code: BUSY$/m.test(answer))
        return { calls: [{ name: "bash", args: { command: INTEGRATIONS_COMMAND } }] };
      const ask = /approval card for ask (ia[a-f0-9]+)/.exec(answer)?.[1];
      if (ask)
        return {
          calls: [
            {
              name: "report",
              args: {
                text: "The app is asking for this action.",
                summary: "The app is asking for this action.",
                waiting_on_captain: {
                  reason: "Choose whether the action may run",
                  card_id: `integration-ask-${ask}`,
                },
              },
            },
          ],
        };
      return next(answer);
    };
}

export const githubPlaceAllow = githubWrites(
  GITHUB_PLACE_MARKER,
  GITHUB_PLACE_REASON,
  GITHUB_PLACE_CALLS,
);
export const githubAlwaysHere = githubWrites(
  GITHUB_ALWAYS_MARKER,
  GITHUB_ALWAYS_REASON,
  GITHUB_ALWAYS_CALLS,
);
export const githubLaterCalls = githubWrites(
  GITHUB_LATER_MARKER,
  GITHUB_LATER_REASON,
  GITHUB_LATER_CALLS,
);
