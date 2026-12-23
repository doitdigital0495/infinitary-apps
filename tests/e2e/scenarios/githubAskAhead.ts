import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { WRITE_ANSWERED_LEAD } from "../../../src/core/orchestrator/deliveryWakes";
import { browserShellMessages } from "../browserScript";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool, providerMessages, sinceLastUser } from "../providerRequest";
import { createIssue, deleteComment, type GitHubCall, inputOf, issued } from "./githubPlaceAllow";

/**
 * A crewmate asks ahead for its job's GitHub calls (INF-7339 piece 3,
 * `integration-ask-ahead.spec.ts`): a brief carrying this marker first asks
 * ahead with `GITHUB_AHEAD_ROWS`, reports that it waits on the app's card,
 * and once it hears the captain's answer makes `GITHUB_AHEAD_CALLS` in
 * order, each in its own shell. Each call is one row's action in that row's
 * project, never the row's own example. A call kept for the captain makes it
 * report that it waits on that card.
 */
export const GITHUB_AHEAD_MARKER = "file the meter notes in meterlab and meterbox through GitHub";
export const GITHUB_AHEAD_REASON = "File the meter notes you asked for in meterlab and meterbox.";
export const GITHUB_AHEAD_ROWS = [
  createIssue("/repos/octo/meterlab", "Notes"),
  createIssue("/repos/octo/meterbox", "Notes"),
  deleteComment("/repos/octo/meterlab", 1),
] as const;
export const GITHUB_AHEAD_CALLS = [
  createIssue("/repos/octo/meterlab", "Meter notes for the lab"),
  createIssue("/repos/octo/meterbox", "Meter notes for the box"),
  deleteComment("/repos/octo/meterlab", 2),
] as const;

const AHEAD_COMMAND = `${INTEGRATIONS_COMMAND} ask-ahead '${JSON.stringify(
  GITHUB_AHEAD_ROWS.map((row) => ({
    name: "GitHub",
    action: row.action,
    input: inputOf(row),
    reason: GITHUB_AHEAD_REASON,
  })),
)}'`;

function commandOf(call: GitHubCall): string {
  return `${INTEGRATIONS_COMMAND} call GitHub ${call.action} '${JSON.stringify(inputOf(call))}' --reason '${GITHUB_AHEAD_REASON}'`;
}

const waiting = (card: string): ScenarioAnswer => ({
  calls: [
    {
      name: "report",
      args: {
        text: "The app is asking for this.",
        summary: "The app is asking for this.",
        waiting_on_captain: { reason: "Choose what the job may do", card_id: card },
      },
    },
  ],
});

export const githubAskAhead: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(GITHUB_AHEAD_MARKER)) return undefined;
    const current = sinceLastUser(body);
    if (calledTool(current.tail, "report")) return { text: "Waiting for the captain." };
    const next = (): ScenarioAnswer => {
      const call = GITHUB_AHEAD_CALLS.find((one) => !issued(body, one));
      if (!call) return { calls: [{ name: "report", args: { text: "Every call ran or asked." } }] };
      return { calls: [{ name: "bash", args: { command: commandOf(call) } }] };
    };
    const answered =
      current.user.includes(WRITE_ANSWERED_LEAD) ||
      current.user.startsWith("[fm-op] the captain's click on ask");
    if (answered && !calledTool(current.tail, "bash")) return next();
    if (!calledTool(body, "bash"))
      return { calls: [{ name: "bash", args: { command: AHEAD_COMMAND } }] };
    // The shell can answer before the app does: read its kept answer with the
    // bare command, as the Notes scenarios do (INF-3046).
    const shell = browserShellMessages(providerMessages(body));
    if (shell.pending) return { text: "The integrations command is still running." };
    const answer = shell.readings.findLast((message) => message.role === "tool")?.text ?? "";
    if (/^running: /m.test(answer) || /^code: BUSY$/m.test(answer))
      return { calls: [{ name: "bash", args: { command: INTEGRATIONS_COMMAND } }] };
    const ahead = /approval card for this task/.test(answer) && /\b(ia[a-f0-9]{12})\b/.exec(answer);
    if (ahead) return waiting(`integration-ask-${ahead[1]}`);
    const ask = /approval card for ask (ia[a-f0-9]+)/.exec(answer)?.[1];
    if (ask) return waiting(`integration-ask-${ask}`);
    return next();
  };
