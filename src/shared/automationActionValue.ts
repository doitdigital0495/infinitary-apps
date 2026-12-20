import type { AutomationList } from "./automation";
import { cutText } from "./textCut";

/**
 * The automation lines' current value in `app_state`: every rule as an edit
 * reads it, with the last run and failing mark Settings shows from the same
 * record, or, `brief`, by id, label and state alone.
 */
export function automationValue(current: unknown, brief = false): Record<string, unknown> {
  const list = current as AutomationList;
  return {
    rules: list.rules.map((rule) =>
      brief
        ? { id: rule.id, label: rule.name ?? cutText(rule.prompt, 80), state: rule.state }
        : {
            id: rule.id,
            name: rule.name,
            state: rule.state,
            spec: rule.spec,
            prompt: rule.prompt,
            projectId: rule.projectId,
            ...(rule.standingStarts ? { standingStarts: rule.standingStarts } : {}),
            ...(rule.labels ? { labels: rule.labels } : {}),
            nextFire: rule.nextFire,
            lastFired: rule.lastFired,
            captainRequested: rule.captainRequested,
            ...(rule.stopped ? { stopped: rule.stopped } : {}),
            ...(rule.failing ? { failing: rule.failing } : {}),
            ...(rule.source
              ? {
                  source: {
                    repository: rule.source.repository,
                    files: [rule.source.json, rule.source.md],
                    commit: rule.source.commit,
                  },
                }
              : {}),
            ...(rule.pending ? { pending: rule.pending } : {}),
          },
    ),
    ...(list.state === "unavailable" ? { unavailable: list.reason } : {}),
  };
}
