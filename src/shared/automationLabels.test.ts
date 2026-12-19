/**
 * Grouping automations by label (the automation-labels part of the captain's
 * approved plan; docs/automation.md, "Labels") on the captain's 19 automations,
 * which the first mate named "Group: name" before labels existed: the
 * grouping reads the saved labels and never a name's prefix.
 */
import { expect, it } from "vitest";
import { normalizeAutomationLabels } from "./automation";
import { automationGroups, automationLabelsInUse, NO_LABEL_KEY } from "./automationWords";

const REAL: { name: string; labels?: string[] }[] = [
  { name: "Backup: Revisit the second M.2 choice", labels: ["Backup"] },
  { name: "Finance: Daily bookkeeping and snapshot", labels: ["Finance"] },
  { name: "Finance: Quarterly VAT pre-check", labels: ["Finance"] },
  { name: "Fleet: Balance crew work across computers", labels: ["Fleet"] },
  { name: "Heartbeat", labels: ["Fleet"] },
  { name: "Fleet: Infinitary Inbox events", labels: ["Fleet"] },
  { name: "Fleet: Morning review and Miko shipping speed", labels: ["Fleet"] },
  { name: "Fleet: Stuck and circling tasks check", labels: ["Fleet"] },
  { name: "Geris: Daily board", labels: ["Geris"] },
  { name: "Miko: Board, critical path and speed-ups", labels: ["Miko"] },
  { name: "Miko: CI failure on main", labels: ["CI", "Miko"] },
  { name: "Miko: Daily CI/CD check", labels: ["CI", "Miko"] },
  { name: "Miko: Hetzner ECC worker delivery watch", labels: ["Miko"] },
  { name: "Miko: Portal deploy result", labels: ["Miko"] },
  { name: "Miko: Start more work within RAM and CPU", labels: ["Miko"] },
  { name: "Miko: Start the CI one-week remeasure", labels: ["CI", "Miko"] },
  { name: "Personal: ClickUp agent inbox", labels: ["Personal"] },
  { name: "Personal: ClickUp daily triage", labels: ["Personal"] },
  { name: "Personal: DAE morning briefing", labels: ["Personal"] },
];

it("lists a heading per label, alphabetical with its count, a rule with two labels under both", () => {
  const groups = automationGroups(REAL);
  expect(groups?.map((group) => [group.label, group.rules.length])).toEqual([
    ["Backup", 1],
    ["CI", 3],
    ["Finance", 2],
    ["Fleet", 5],
    ["Geris", 1],
    ["Miko", 7],
    ["Personal", 3],
  ]);
  const ci = groups?.find((group) => group.label === "CI");
  expect(ci?.rules.map((rule) => rule.name)).toEqual([
    "Miko: CI failure on main",
    "Miko: Daily CI/CD check",
    "Miko: Start the CI one-week remeasure",
  ]);
});

it("puts a rule with no label under No label, last, even when its name has a prefix that matches a label", () => {
  const groups = automationGroups([...REAL, { name: "Miko: Not labelled yet" }]);
  const last = groups?.at(-1);
  expect(last?.label).toBeNull();
  expect(last?.key).toBe(NO_LABEL_KEY);
  expect(last?.rules.map((rule) => rule.name)).toEqual(["Miko: Not labelled yet"]);
  expect(groups?.find((group) => group.label === "Miko")?.rules).toHaveLength(7);
});

it("leaves the list flat while no rule carries a label", () => {
  expect(automationGroups(REAL.map(() => ({})))).toBeNull();
});

it("joins labels that differ only in case under the first spelling met", () => {
  const groups = automationGroups([{ labels: ["miko"] }, { labels: ["Miko"] }]);
  expect(groups?.map((group) => [group.label, group.rules.length])).toEqual([["miko", 2]]);
});

it("suggests each label in use once, alphabetical", () => {
  expect(automationLabelsInUse(REAL)).toEqual([
    "Backup",
    "CI",
    "Finance",
    "Fleet",
    "Geris",
    "Miko",
    "Personal",
  ]);
});

it("normalizes labels: trimmed, one spelling per name, alphabetical, at most 8 of 1 to 32 characters", () => {
  expect(normalizeAutomationLabels(["  Fleet", "miko", "Miko", "Backup"])).toEqual([
    "Backup",
    "Fleet",
    "miko",
  ]);
  expect(normalizeAutomationLabels(["x".repeat(32)])).toHaveLength(1);
  expect(() => normalizeAutomationLabels(["x".repeat(33)])).toThrow("1 to 32");
  expect(() => normalizeAutomationLabels(["", "a"])).toThrow("1 to 32");
  expect(() => normalizeAutomationLabels(Array.from({ length: 9 }, (_, i) => `l${i}`))).toThrow(
    "at most 8",
  );
  expect(normalizeAutomationLabels(Array.from({ length: 8 }, (_, i) => `l${i}`))).toHaveLength(8);
});
