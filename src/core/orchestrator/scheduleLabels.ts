import { automationLabelsKept, normalizeAutomationLabels } from "@shared/automation";
import type { ScheduleRecord } from "../storage/scheduleStore";

/** The record's labels field for labels a caller gave, normalized; nothing when none. */
export function keptLabels(given?: readonly string[]): { labels?: string[] } {
  return automationLabelsKept(given && normalizeAutomationLabels(given));
}

/**
 * A rule with its labels replaced (docs/automation.md, "Labels"), and the
 * Activity line saying so; undefined when the labels already read the same.
 * Labels name a rule and change nothing it runs, so the record keeps its
 * revision, text and schedule: the Scheduler saves it without taking back a
 * waiting delivery, on a rule from a file and on the Heartbeat rule alike.
 */
export function relabelled(
  record: ScheduleRecord,
  given: readonly string[],
  name: string,
): { next: ScheduleRecord; line: string } | undefined {
  const labels = normalizeAutomationLabels(given);
  if (labels.join("\u0000") === (record.labels ?? []).join("\u0000")) return undefined;
  const { labels: _before, ...rest } = record;
  // i18n-exempt: an Activity line, written in English like the rule lines beside it in the Scheduler
  const what = labels.length > 0 ? `labelled ${labels.join(", ")}` : "labels cleared";
  // i18n-exempt: the same Activity line
  return {
    next: { ...rest, ...automationLabelsKept(labels) },
    line: `Automation ${what} - ${name}`,
  };
}
