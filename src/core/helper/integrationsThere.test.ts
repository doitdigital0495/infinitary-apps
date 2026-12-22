import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standInIntegration } from "../integrations/providers/standIn";
import { IntegrationsService } from "../integrations/service";
import { IntegrationSettingsStore } from "../integrations/store";
import { answerCall, type CallbackReach, type CallingTask } from "../placed/placedCallbacks";
import type { PlacedSession } from "../placed/placedSession";
import { integrationsAskedOfHome } from "./integrationsThere";

/**
 * Source: the approved plan of INA-426 ("show <name> lists names, effect and
 * rule without schemas; show <name> <action> gives the full schema") in every
 * setup: a crewmate on a computer that runs work, with that computer or its
 * home still on a version from before the groups
 * (`src/shared/contract-changes/integration-action-groups.md`).
 */
function home() {
  const dir = scratchDir("fm-integrations-there-");
  const folder = join(dir, "stand-in");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "notes.txt"), "split");
  const service = new IntegrationsService({
    bindings: [standInIntegration({ dir: folder })],
    store: new IntegrationSettingsStore(join(dir, "integrations")),
  });
  const session = {
    callbacks: { integrations: service.forTask("task-1") },
  } as unknown as PlacedSession;
  const placed: CallingTask = {
    task: "task-1",
    deviceId: "studio",
    ledger: { begin: () => {} } as unknown as CallingTask["ledger"],
    live: async () => session,
  };
  const reach = { host: () => undefined } as unknown as CallbackReach;
  return (channel: Parameters<typeof answerCall>[2], input: object) =>
    answerCall(reach, placed, channel, { input });
}

const RENAME = { name: "rename_note", group: "change_notes", effect: "changes", rule: "ask" };
const RENAME_WHOLE = {
  ...RENAME,
  description: "Give a note another name.",
  input: expect.objectContaining({ required: ["note", "to"] }),
};
type Shown = { actions: { name: string }[] };
const renameIn = (shown: unknown) =>
  (shown as Shown).actions.find((action) => action.name === "rename_note");

describe("a connection's actions as a computer that runs work shows them", () => {
  it("names them without schemas and gives one whole", async () => {
    const there = integrationsAskedOfHome(home());
    expect(renameIn(await there.show("stand-in"))).toEqual(RENAME);
    expect(await there.show("stand-in", undefined, "rename_note")).toMatchObject({
      action: RENAME_WHOLE,
    });
    expect(await there.show("stand-in", undefined, "burn_note")).toMatchObject({
      refused: "invalid",
    });
  });

  it("gives every action whole to a computer that cannot ask for one", async () => {
    const answered = (await home()("inf:work:integrations", { name: "stand-in" })) as {
      data: Shown;
    };
    expect(answered.data.actions).toHaveLength(11);
    expect(renameIn(answered.data)).toEqual(RENAME_WHOLE);
  });

  it("narrows what an older home, which answers every action whole, sent it", async () => {
    const answer = home();
    // An older home reads neither `short` nor `action`.
    const there = integrationsAskedOfHome((channel, input) =>
      answer(channel, { name: (input as { name?: string }).name }),
    );
    expect(renameIn(await there.show("stand-in"))).toEqual(RENAME);
    expect(await there.show("stand-in", undefined, "rename_note")).toMatchObject({
      integration: "Stand-in",
      action: RENAME_WHOLE,
    });
    expect(await there.show("stand-in", undefined, "burn_note")).toMatchObject({
      refused: "invalid",
    });
  });
});
