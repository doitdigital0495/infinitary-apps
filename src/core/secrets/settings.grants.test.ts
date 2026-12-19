import { GRANT_HOME_COMPUTER } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// Intent: the captain's slice 3 of the 1Password plan - the switch on a
// crew-visible Secrets row is saved and removed only under this computer's
// fresh confirmation, names at least one project and one computer the home
// lists, and a home that lists none offers no switch (docs/secrets.md,
// "Always allowed"). Custody and confirmation are disposable stand-ins.
const CHOICES = {
  projects: [
    { key: "WEB", name: "Website" },
    { key: "DOCS", name: "Docs" },
  ],
  computers: [
    { id: GRANT_HOME_COMPUTER, label: "Studio" },
    { id: "work-1", label: "Workstation" },
  ],
};

async function fixture(options: { choices?: boolean; confirm?: boolean } = {}) {
  let confirms = 0;
  // Replaces the credential while the person confirms, as a window or another run could.
  const replace = { next: false };
  const custody = disposableCustody();
  const dir = scratchDir("secrets-grants-settings-");
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({}),
        authentication: {
          available: async () => true,
          confirm: async () => {
            confirms += 1;
            if (replace.next) {
              replace.next = false;
              const entry = (await settings.view()).entries[0];
              if (!entry) throw new Error("No entry to replace.");
              await settings.put({
                ref: entry.ref,
                label: entry.label,
                value: "other-invented-token",
                expectedVersion: entry.version,
                expectedRevision: entry.revision,
                environment: "",
              });
            }
            return options.confirm ?? true;
          },
        },
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
    taskOpen: () => true,
    taskTitle: (task) => task,
    ...(options.choices === false ? {} : { grantChoices: () => CHOICES }),
  });
  await settings.put({
    ref: "deploy-key",
    label: "Deploy key",
    value: "invented-deploy-token",
    expectedVersion: 0,
    expectedRevision: null,
    environment: "",
  });
  return { settings, replace, confirms: () => confirms };
}

/** The action a window sends: the row it shows names the credential it saw. */
async function allow(settings: SecretsSettings, projects: string[], computers: string[]) {
  const row = (await settings.view()).entries[0];
  if (!row) throw new Error("No row shown.");
  return {
    kind: "allow-always" as const,
    ref: row.ref,
    version: row.version,
    revision: row.revision,
    projects,
    computers,
  };
}

describe("the Always allowed switch on a Secrets row", () => {
  it("saves the picked projects and computers under one confirmation, and Asks you removes them under another", async () => {
    const { settings, confirms } = await fixture();
    const before = confirms();
    const saved = await settings.action(
      await allow(settings, ["WEB"], [GRANT_HOME_COMPUTER, "work-1"]),
    );
    expect(saved.grants).toMatchObject([
      { secret: "deploy-key", projects: ["WEB"], computers: [GRANT_HOME_COMPUTER, "work-1"] },
    ]);
    expect(saved.grantChoices).toEqual(CHOICES);
    expect(confirms() - before).toBe(1);

    const changed = await settings.action(
      await allow(settings, ["WEB", "DOCS"], [GRANT_HOME_COMPUTER]),
    );
    expect(changed.grants).toHaveLength(1);
    expect(changed.grants?.[0]).toMatchObject({ projects: ["WEB", "DOCS"] });

    const removed = await settings.action({ kind: "stop-allow-always", ref: "deploy-key" });
    expect(removed.grants).toEqual([]);
    expect(confirms() - before).toBe(3);
  });

  it("saves nothing when the confirmation is refused", async () => {
    const { settings } = await fixture({ confirm: false });
    const view = await settings.action(await allow(settings, ["WEB"], [GRANT_HOME_COMPUTER]));
    expect(view.grants).toEqual([]);
  });

  it("asks nothing and saves nothing for no project, no computer or one the home does not list", async () => {
    const { settings, confirms } = await fixture();
    const before = confirms();
    for (const [projects, computers] of [
      [[], [GRANT_HOME_COMPUTER]],
      [["WEB"], []],
      [["NOPE"], [GRANT_HOME_COMPUTER]],
      [["WEB"], ["invented-computer"]],
    ] as const) {
      const view = await settings.action(await allow(settings, [...projects], [...computers]));
      expect(view.grants).toEqual([]);
    }
    expect(confirms()).toBe(before);
  });

  it("saves nothing when the credential was replaced after the row was read", async () => {
    const { settings, replace } = await fixture();
    replace.next = true;
    const view = await settings.action(await allow(settings, ["WEB"], [GRANT_HOME_COMPUTER]));
    expect(view.grants).toEqual([]);
  });

  it("asks nothing when the row shown names a credential that was replaced before the click", async () => {
    const { settings, confirms } = await fixture();
    const shown = await allow(settings, ["WEB"], [GRANT_HOME_COMPUTER]);
    const row = (await settings.view()).entries[0];
    if (!row) throw new Error("No row shown.");
    await settings.put({
      ref: row.ref,
      label: row.label,
      value: "replacement-invented-token",
      expectedVersion: row.version,
      expectedRevision: row.revision,
      environment: "",
    });
    const before = confirms();
    const view = await settings.action(shown);
    expect(view.grants).toEqual([]);
    expect(confirms()).toBe(before);
  });

  it("offers no switch where the home lists no projects and computers", async () => {
    const { settings } = await fixture({ choices: false });
    const view = await settings.action(await allow(settings, ["WEB"], [GRANT_HOME_COMPUTER]));
    expect(view.grants).toBeUndefined();
    expect(view.grantChoices).toBeUndefined();
  });
});
