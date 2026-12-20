import type { AutomationRule } from "@shared/automation";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AutomationLabels } from "./AutomationLabels";

// The captain's ask (group automations on labels): a rule's page shows its
// labels as chips, each removable, and Add a label; a rule that already
// carries the most labels offers no more.
const rule = (labels?: string[]): AutomationRule => ({
  id: "r1",
  name: "ClickUp daily triage",
  state: "enabled",
  spec: { kind: "daily", hour: 9, minute: 0, timeZone: "UTC" },
  prompt: "Triage the ClickUp inbox.",
  ...(labels ? { labels } : {}),
  revision: 1,
  nextFire: 1_796_000_000_000,
  lastFired: null,
  captainRequested: true,
});

it("shows each label as a chip with a remove, and Add a label", () => {
  const markup = renderToStaticMarkup(
    <AutomationLabels
      rule={rule(["Personal", "ClickUp"])}
      inUse={["ClickUp", "Miko", "Personal"]}
    />,
  );
  expect(markup).toContain(m.settingsAutomationLabels());
  expect(markup).toContain('data-automation-label="Personal"');
  expect(markup).toContain('data-automation-label="ClickUp"');
  expect(markup).toContain(m.settingsAutomationRemoveLabel({ label: "Personal" }));
  expect(markup).toContain(m.settingsAutomationAddLabel());
});

it("offers Add a label on a rule with no label, and none on a rule with 8", () => {
  expect(renderToStaticMarkup(<AutomationLabels rule={rule()} inUse={[]} />)).toContain(
    m.settingsAutomationAddLabel(),
  );
  const eight = Array.from({ length: 8 }, (_, index) => `label ${index}`);
  expect(renderToStaticMarkup(<AutomationLabels rule={rule(eight)} inUse={eight} />)).not.toContain(
    m.settingsAutomationAddLabel(),
  );
});
