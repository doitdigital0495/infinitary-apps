import { HOME } from "@shared/deviceNames";
import { workRequests } from "@shared/work";
import type { TaskIntegrations } from "../integrations";
import type { IntegrationAnswer } from "../integrations/binding";

const integrationAnswerSchema = workRequests["inf:work:use-integration"].response;
type IntegrationWireAnswer = ReturnType<typeof integrationAnswerSchema.parse>;

/** What a computer that runs work asks its home for the integrations command, by work request. */
export type AskHomeForIntegrations = (
  channel: "inf:work:integrations" | "inf:work:use-integration" | "inf:work:ask-integrations-ahead",
  input: object,
  signal?: AbortSignal,
) => Promise<unknown>;

/**
 * What an older home answered, every action whole, as this computer asked
 * for it: the actions without what they do and take, or the one it named.
 */
function narrowed(
  shown: Record<string, unknown>,
  action: string | undefined,
): Record<string, unknown> | IntegrationAnswer {
  const { actions, ...rest } = shown;
  if (!Array.isArray(actions)) return shown;
  if (action === undefined)
    return {
      ...rest,
      actions: actions.map(({ description: _does, input: _input, ...named }) => named),
    };
  const one = actions.find((entry) => entry.name === action);
  return one
    ? { integration: rest.integration, connection: rest.connection, action: one }
    : {
        // i18n-exempt: words served to the crew, which stay English
        text: `${rest.integration} has no action "${action}". Show it without an action for its names.`,
        refused: "invalid",
      };
}

/**
 * The integrations a task's command reaches on a computer that runs work
 * (docs/integrations.md, "On a computer that runs work"): each list and show
 * is asked of the home (`inf:work:integrations`), and each call too
 * (`inf:work:use-integration`). The home answers it with its own integrations
 * and sign-ins under the task's rules, and keeps the answer, so one asked
 * again after a drop is answered once. Nothing of a sign-in is here. The
 * command's `signal` ends a wait it could no longer answer: one never sent
 * then is not sent when the home returns.
 */
export function integrationsAskedOfHome(
  ask: AskHomeForIntegrations,
  homeAsksAhead: () => boolean = () => false,
): TaskIntegrations {
  const asked = async (
    channel:
      | "inf:work:integrations"
      | "inf:work:use-integration"
      | "inf:work:ask-integrations-ahead",
    input: object,
    signal?: AbortSignal,
  ): Promise<IntegrationWireAnswer> =>
    integrationAnswerSchema.parse(await ask(channel, input, signal));
  const words = (answer: IntegrationWireAnswer) => ({
    text: answer.text ?? `${HOME.The} answered nothing.`,
    ...(answer.refused ? { refused: answer.refused } : {}),
  });
  return {
    list: async (signal) => {
      const answer = await asked("inf:work:integrations", {}, signal);
      const rows = answer.data?.integrations;
      if (!Array.isArray(rows)) throw new Error(words(answer).text);
      return rows as Record<string, unknown>[];
    },
    show: async (name, signal, action) => {
      const answer = await asked(
        "inf:work:integrations",
        { name, short: true, ...(action === undefined ? {} : { action }) },
        signal,
      );
      return answer.data ? narrowed(answer.data, action) : words(answer);
    },
    call: async (name, action, input, signal, reason) =>
      words(
        await asked(
          "inf:work:use-integration",
          { name, action, input, ...(reason !== undefined ? { reason } : {}) },
          signal,
        ),
      ),
    // Asked only of a home that keeps rows asked ahead (`integrations-ask-ahead.md`).
    ahead: async (rows, signal) => {
      if (!homeAsksAhead())
        return {
          text: `Refused: ${HOME.the} runs an older Infinitary that cannot ask ahead. Call each action when it is needed; nothing was kept.`,
          refused: "refused",
        };
      const answer = await asked("inf:work:ask-integrations-ahead", { rows }, signal);
      return { ...words(answer), ...(answer.data ? { data: answer.data } : {}) };
    },
  };
}
