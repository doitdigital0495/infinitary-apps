import { AUTOMATION_UNREADABLE, type AutomationRule } from "@shared/automation";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import {
  automationApplyOf,
  automationFilesOf,
  automationNotesOf,
  automationRuleOf,
  automationRulesOf,
} from "../automationViews";
import type { CoreServices } from "../coreServices";
import { automationHistoryOf } from "./automationHistory";

type AutomationHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:automation:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * Settings → Automation's channels (docs/automation.md, "One owner"). The
 * core dispatcher validates requests and authority before these calls;
 * `say` takes the Scheduler's words for the trail of a catalog change.
 */
export function automationHandlers(
  services: CoreServices,
  say: (text: string) => void,
): AutomationHandlers {
  /** The automation rules as last read: what an unreadable list answers with (docs/automation.md). */
  let lastRules: AutomationRule[] = [];
  return {
    "inf:automation:list": () => {
      try {
        lastRules = automationRulesOf(services);
        return { state: "ready" as const, rules: lastRules, ...automationFilesOf(services) };
      } catch {
        // Unreadable is never empty: the rules last read stay, marked so.
        return { state: "unavailable" as const, reason: AUTOMATION_UNREADABLE, rules: lastRules };
      }
    },
    "inf:automation:history": (id) => automationHistoryOf(services, id),
    "inf:automation:apply": (id, commit) => automationApplyOf(services, id, commit),
    "inf:automation:preview": (spec, options) => ({
      dates: services.scheduler.preview(spec, options),
    }),
    // A new rule is a draft until the review's Turn on (`enable`).
    // A linked rule taking its place in an event again answers once its
    // first look did, as it stands then (docs/automation.md, "A rule that
    // ends a hold"); every other save answers at once.
    "inf:automation:save": async (rule) => {
      const record = rule.id
        ? services.scheduler.update(
            rule.id,
            {
              name: rule.name,
              spec: rule.spec,
              prompt: rule.prompt,
              projectId: rule.projectId ?? null,
              ...(rule.reconnect === true ? { reconnect: true } : {}),
              ...(rule.standingStarts ? { standingStarts: rule.standingStarts } : {}),
            },
            { enable: rule.enable === true, say },
          )
        : services.scheduler.create(rule.spec, rule.prompt, true, rule.name, rule.projectId, {
            draft: rule.enable !== true,
            ...(rule.standingStarts ? { standingStarts: rule.standingStarts } : {}),
            say,
          });
      return automationRuleOf(services, await services.scheduler.armed(record));
    },
    "inf:automation:state": async (id, change) =>
      automationRuleOf(
        services,
        change === "pause"
          ? services.scheduler.pause(id, { say })
          : await services.scheduler.armed(services.scheduler.resume(id, { say })),
      ),
    "inf:automation:notes": (id, versions) =>
      (versions === "all"
        ? services.scheduler.notesHistory(id)
        : [services.scheduler.notes(id)].filter((notes) => notes !== undefined)
      ).map((notes) => automationNotesOf(services, notes)),
    // The captain's own edit or clear; a notes save makes no new revision.
    "inf:automation:notes-save": (id, text) => {
      const saved = services.scheduler.saveNotes(id, text, { by: "captain" }, { say });
      return saved ? automationNotesOf(services, saved) : null;
    },
    // Labels change no revision and take back nothing (docs/automation.md, "Labels").
    "inf:automation:labels": (id, labels) =>
      automationRuleOf(services, services.scheduler.setLabels(id, labels, { say })),
    "inf:automation:pause-all": () => ({ paused: services.scheduler.pauseAll({ say }) }),
    "inf:automation:delete": (id) => {
      services.scheduler.cancel(id, { say });
      return { id };
    },
    "inf:automation:kept": () => services.keptRunning.list(),
    "inf:automation:kept-check": (id) => services.keptRunning.check(id),
    "inf:automation:kept-remove": (id) => services.keptRunning.remove(id, { say }),
    // Its own feed line: after Forget it is the one place still naming a job that may run.
    "inf:automation:kept-forget": (id) =>
      services.keptRunning.forget(id, {
        say: (text) => services.broadcastEvent({ type: "personalized", actor: "captain", text }),
      }),
  };
}
