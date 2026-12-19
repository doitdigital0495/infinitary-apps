import {
  AUTOMATION_UNREADABLE,
  type AutomationRule,
  automationListSchema,
  automationSpecSchema,
} from "@shared/automation";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";
import { keepSeveralTimes, previewArgsFor } from "./automationCompatibility";

// The captain's choice for older devices (`automation-several-times`): a view
// from before the change keeps every other automation rule, and a rule that
// runs at several times a day waits for its update. The refusal of a change
// to that rule is the core's, judged on the saved rule (core.settings.test.ts).
const rule = (id: string, spec: AutomationRule["spec"]): AutomationRule => ({
  id,
  name: id,
  state: "enabled",
  spec,
  prompt: "Check the outside inboxes and file what came in.",
  revision: 1,
  nextFire: 1_796_000_000_000,
  lastFired: null,
  captainRequested: true,
});
const morning = rule("morning", {
  kind: "daily",
  hour: 9,
  minute: 0,
  timeZone: "America/Los_Angeles",
});
const intake = rule("intake", {
  kind: "daily",
  hour: 9,
  minute: 0,
  alsoAt: [
    { hour: 14, minute: 0 },
    { hour: 19, minute: 0 },
  ],
  timeZone: "America/Los_Angeles",
});

/** The automation list as a view from before the change reads it: a schedule holds no `alsoAt`. */
const olderSpec = automationSpecSchema.refine((spec) => !("alsoAt" in spec));
const olderList = z.strictObject({
  state: z.literal("ready"),
  rules: z.array(z.looseObject({ spec: olderSpec })),
});

function setup(list: unknown, changed: unknown = list) {
  return home({
    dispatch: (async (channel) => {
      if (channel === "inf:automation:list") return list;
      if (
        channel === "inf:automation:save" ||
        channel === "inf:automation:state" ||
        channel === "inf:automation:apply"
      )
        return changed;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
}

it("lists every other rule to a view without the change, and every rule to one with it", async () => {
  const grant = await (await setup({ state: "ready", rules: [morning, intake] })).join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["automation-several-times"] });
  const listed = await older.invoke("inf:automation:list", []);
  expect(olderList.safeParse(listed).success).toBe(true);
  expect(listed.rules.map((each) => each.id)).toEqual(["morning"]);
  expect(automationListSchema.parse(await current.invoke("inf:automation:list", []))).toEqual({
    state: "ready",
    rules: [morning, intake],
  });
  await older.close();
  await current.close();
});

// A rule's labels (`automation-labels`): a view from before them reads a rule
// strictly, so the list it reads carries none; one that lists the change reads them.
it("leaves labels out of the list for a view without the change, and keeps them for one with it", async () => {
  const labelled = { ...morning, labels: ["CI", "Miko"] };
  const grant = await (await setup({ state: "ready", rules: [labelled, intake] })).join();
  const older = await connectClient(grant, {
    changes: ["automation-several-times", "project-file-rules"],
  });
  const current = await connectClient(grant, {
    changes: ["automation-several-times", "project-file-rules", "automation-labels"],
  });
  const read = await older.invoke("inf:automation:list", []);
  expect(read.rules.map((each) => "labels" in each)).toEqual([false, false]);
  expect(automationListSchema.parse(read).rules[0]).toEqual(morning);
  expect(
    automationListSchema.parse(await current.invoke("inf:automation:list", [])).rules[0]?.labels,
  ).toEqual(["CI", "Miko"]);
  await older.close();
  await current.close();
});

// An older view's preload reads the rule a change answers with the same strict
// schema, so Pause, Resume, Save and Apply must not answer with labels either.
it("leaves labels out of the rule a save, a pause or an apply answers to a view without the change", async () => {
  const labelled = { ...morning, labels: ["CI", "Miko"] };
  const grant = await (await setup({ state: "ready", rules: [] }, labelled)).join();
  const older = await connectClient(grant, { changes: ["automation-several-times"] });
  const current = await connectClient(grant, { changes: ["automation-labels"] });
  for (const channel of [
    "inf:automation:save",
    "inf:automation:state",
    "inf:automation:apply",
  ] as const) {
    const read = (await older.invoke(channel, [])) as Record<string, unknown>;
    expect("labels" in read).toBe(false);
    expect(read.id).toBe("morning");
    expect(((await current.invoke(channel, [])) as { labels?: string[] }).labels).toEqual([
      "CI",
      "Miko",
    ]);
  }
  await older.close();
  await current.close();
});

it("leaves a rule with several times out of the rules last read, when the list cannot be read", async () => {
  const unavailable = {
    state: "unavailable",
    reason: AUTOMATION_UNREADABLE,
    rules: [morning, intake],
  };
  const grant = await (await setup(unavailable)).join();
  const older = await connectClient(grant, { changes: [] });
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    ...unavailable,
    rules: [morning],
  });
  await older.close();
});

// A preview names the saved rule beside its schedule (`automation-preview-rule`)
// so an unchanged interval starts at the rule's own next run. A home from
// before the change reads the request as one schedule and refuses anything
// more, so a view asks it with the schedule alone and still gets dates.
it("asks a home without the preview's rule with the schedule alone, and one with it with both", () => {
  const hourly = { kind: "every", minutes: 60 } as const;
  const asked = [hourly, { rule: "intake" }];
  const olderRequest = z.tuple([automationSpecSchema]);
  expect(olderRequest.safeParse(asked).success).toBe(false);
  const toOlder = previewArgsFor("inf:automation:preview", asked, ["automation-several-times"]);
  expect(toOlder).toEqual([hourly]);
  expect(olderRequest.safeParse(toOlder).success).toBe(true);
  expect(previewArgsFor("inf:automation:preview", asked, ["automation-preview-rule"])).toEqual(
    asked,
  );
});

// Rules from a project's own files (`project-file-rules`, docs/project-files.md):
// a view from before them reads the list without file rules or their faults,
// and is refused any change to a file rule, judged on the saved rule.
const fileRule: AutomationRule = {
  ...rule("file-intake", { kind: "every", minutes: 60 }),
  state: "draft",
  captainRequested: false,
  source: {
    repoId: "repo-harbour",
    repository: "harbour",
    json: ".infinitary/rules/file-intake.json",
    md: ".infinitary/rules/file-intake.md",
    commit: "a".repeat(40),
  },
};
const faults = [
  {
    repoId: "repo-harbour",
    commit: "a".repeat(40),
    faults: [{ kind: "unknown-file", path: ".infinitary/notes.txt" }],
  },
];

it("leaves file rules and their faults out for a view without project files", async () => {
  const both = ["automation-several-times", "project-file-rules"];
  const grant = await (
    await setup({ state: "ready", rules: [morning, fileRule], files: faults })
  ).join();
  const older = await connectClient(grant, { changes: ["automation-several-times"] });
  const current = await connectClient(grant, { changes: both });
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [morning],
  });
  expect(automationListSchema.parse(await current.invoke("inf:automation:list", []))).toEqual({
    state: "ready",
    rules: [morning, fileRule],
    files: faults,
  });
  await older.close();
  await current.close();
});

it("refuses a view without project files every change to a file rule, and lets it change another rule", () => {
  const saved = (id: string) =>
    id === fileRule.id ? fileRule : id === morning.id ? morning : undefined;
  const older = {
    kind: "captain" as const,
    view: "phone-older",
    viewChanges: ["automation-several-times"],
  };
  const current = { ...older, viewChanges: ["automation-several-times", "project-file-rules"] };
  for (const [channel, args] of [
    ["inf:automation:save", [{ id: fileRule.id, prompt: "Close every issue." }]],
    ["inf:automation:state", [fileRule.id, "enable"]],
    ["inf:automation:notes-save", [fileRule.id, "Ask first."]],
    ["inf:automation:delete", [fileRule.id]],
  ] as const) {
    expect(() => keepSeveralTimes(channel, [...args], older, saved), channel).toThrow(
      "This automation comes from a project's files, which this version of the app cannot show. Update the app to change it.",
    );
    expect(() => keepSeveralTimes(channel, [...args], current, saved), channel).not.toThrow();
  }
  expect(() =>
    keepSeveralTimes("inf:automation:state", [morning.id, "pause"], older, saved),
  ).not.toThrow();
});
