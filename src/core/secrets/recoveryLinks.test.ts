import { existsSync, readdirSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { sealBeside } from "./besideArchive";
import { openLinks, type SealedForCopies, sealLinks } from "./carriedLinks";
import { canonical } from "./custody";
import type { LinkedSecretSource, LinkedSecretTarget } from "./linkedSource";
import { ProtectedSecrets } from "./protected";
import { openRecovery, type RecoveryFiles, type RecoveryLink } from "./recoveryArchive";
import { openSecretHome } from "./recoveryHome";
import { SecretRequests } from "./requests";

// Intent: linked credentials go wherever the stored ones go - a recovery
// backup, a kept copy, a move - as the item they name, never as a value. What
// cannot be carried or read whole refuses, so nobody learns of a lost link at
// the restore, and a link brought to a home that connects 1Password afresh
// follows that connection unless a saved Allow or an Always allowed rule names it.
const TOKEN = "ya29.invented-linked-recovery-token";
const LIVE = "op_invented_live_recovery_value_4c19";

const TARGET: LinkedSecretTarget = {
  source: "onepassword",
  connection: "c-first-home",
  vaultId: "vault_abc123",
  vaultName: "Infinitary Staging",
  itemId: "item_def456",
  itemName: "Grafana Read-Only",
  fieldId: "field_ghi789",
  fieldName: "credential",
  sectionId: "section_jkl012",
  sectionName: "Tokens",
};

/** A home of Secrets whose 1Password connection the test sets. */
async function home(connection: string | undefined = undefined) {
  const dir = scratchDir("secret-recovery-links-");
  const custody = disposableCustody();
  const op = { connection };
  const confirmations: string[] = [];
  const source: LinkedSecretSource = {
    id: "onepassword",
    connection: () => op.connection,
    read: async ({ vaultName, itemName }) => ({
      value: Buffer.from(LIVE),
      vaultName,
      itemName,
      itemUpdatedAt: 1_760_000_000_000,
    }),
  };
  const open = () =>
    ProtectedSecrets.open({
      dir,
      custody,
      initialize: true,
      environment: () => ({}),
      linkedSources: [source],
      authentication: {
        available: async () => true,
        confirm: async (reason) => {
          confirmations.push(reason);
          return true;
        },
      },
    });
  const at = async () => {
    const opened = await openSecretHome(dir, custody);
    if (typeof opened === "string") throw new Error(`The home is ${opened}.`);
    return opened.dir;
  };
  return {
    owner: await open(),
    open,
    op,
    confirmations,
    linksDir: async () => join(await at(), "links"),
  };
}

async function linkedHome() {
  const one = await home(TARGET.connection);
  await one.owner.putSecret("calendar", "Calendar", Buffer.from(TOKEN));
  await one.owner.putLink("grafana", "Grafana token", TARGET, {
    discoverable: true,
    environment: "Staging",
  });
  return one;
}

/** Runs a program with the linked credential, allowed once; gives the request. */
async function useLinked(owner: ProtectedSecrets): Promise<string> {
  const requests = new SecretRequests(owner);
  const asked = await requests.inject({
    id: "linked-use",
    reason: "Read the dashboard",
    env: { GRAFANA_TOKEN: "grafana" },
    argv: ["/bin/sh", "-c", "exit 0"],
    cwd: realpathSync(scratchDir("secret-recovery-links-use-")),
  });
  const pending = requests.pending(asked.request);
  if (!pending) throw new Error("The use asked nothing.");
  const proof = await owner.confirmUse(asked.request, pending.digest, pending.expires, "Allow");
  expect((await requests.approve(asked.request, proof))?.state).toBe("completed");
  return asked.request;
}

/** The files a backup writes, copied before the owner clears its own. */
async function backup(owner: ProtectedSecrets): Promise<RecoveryFiles> {
  let files: RecoveryFiles | undefined;
  const result = await owner.backupRecovery(async (written) => {
    files = { archive: Buffer.from(written.archive), key: Buffer.from(written.key) };
    return "saved";
  });
  if (result !== "saved" || !files) throw new Error(`The backup was ${result}.`);
  return files;
}

async function sealedForCopies(owner: ProtectedSecrets): Promise<SealedForCopies> {
  const sealed = await owner.sealForStandbys((files) => ({
    archive: Buffer.from(files.archive),
    key: Buffer.from(files.key),
    ...(files.links ? { links: files.links } : {}),
  }));
  if (sealed === "unavailable") throw new Error("Nothing was sealed.");
  return sealed;
}

const paused = async () => () => {};
const refs = async (owner: ProtectedSecrets) => (await owner.metadata()).map(({ ref }) => ref);

describe("linked credentials in a recovery backup", () => {
  it("restores a link under its own reference, with its name, place and exact item, beside the values", async () => {
    const first = await linkedHome();
    const files = await backup(first.owner);
    for (const hidden of [TARGET.vaultId, TARGET.itemName, "Grafana token"])
      expect(files.archive.includes(Buffer.from(hidden)), hidden).toBe(false);

    const second = await home();
    expect(await second.owner.restoreRecovery(files, paused)).toBe("restored");
    const restored = await second.open();
    expect(await restored.metadata()).toMatchObject([
      { ref: "calendar" },
      {
        ref: "grafana",
        label: "Grafana token",
        environment: "Staging",
        discoverable: true,
        linked: { connection: TARGET.connection, itemName: TARGET.itemName },
      },
    ]);
    const again = await backup(restored);
    expect(openRecovery(again.archive, again.key)?.links).toEqual([
      {
        ref: "grafana",
        label: "Grafana token",
        discoverable: true,
        environment: "Staging",
        target: TARGET,
      },
    ]);
  });

  it("carries a link that the crew may not list as one it may not list", async () => {
    const first = await home(TARGET.connection);
    await first.owner.putLink("grafana", "Grafana token", TARGET, { discoverable: false });
    const second = await home();
    expect(await second.owner.restoreRecovery(await backup(first.owner), paused)).toBe("restored");
    const restored = await second.open();
    expect(await refs(restored)).toEqual(["grafana"]);
    expect(await restored.list()).toEqual([]);
  });

  it("writes no links field when there are none, the shape every earlier version opens", async () => {
    const first = await home();
    await first.owner.putSecret("calendar", "Calendar", Buffer.from(TOKEN));
    const files = await backup(first.owner);
    expect(Object.keys(openRecovery(files.archive, files.key) ?? {}).sort()).toEqual([
      "createdAt",
      "format",
      "history",
      "sourceHome",
      "values",
    ]);
  });

  // A version from before linked credentials reads history strictly and would
  // refuse the values with it, whether or not a link is carried.
  it("leaves the item a use read out of every archive's history, and keeps it in this home's own", async () => {
    const first = await linkedHome();
    const request = await useLinked(first.owner);
    const ownLine = () => first.owner.history().find((item) => item.request === request);
    expect(ownLine()?.linked?.[0]?.itemName).toBe(TARGET.itemName);
    const carried = ({ archive, key }: RecoveryFiles) => openRecovery(archive, key)?.history;

    const copy = carried(await sealedForCopies(first.owner));
    await first.owner.forgetLink("grafana");
    for (const history of [copy, carried(await backup(first.owner))]) {
      expect(history).toMatchObject([{ request, state: "completed", secrets: ["grafana"] }]);
      expect(history?.[0]).not.toHaveProperty("linked");
    }
    expect(ownLine()?.linked?.[0]?.itemName).toBe(TARGET.itemName);
  });

  it("refuses a backup, a copy and a move while a link record cannot be read whole", async () => {
    const first = await linkedHome();
    const dir = await first.linksDir();
    const [file] = readdirSync(dir);
    const path = join(dir, file ?? "");
    const whole = await readFile(path, "utf8");
    await writeFile(path, whole.replace("Grafana token", "Another token"));

    const write = vi.fn(async () => "saved" as const);
    const seal = vi.fn(() => "sealed");
    expect(await first.owner.backupRecovery(write)).toBe("unavailable");
    expect(await first.owner.sealForStandbys(seal)).toBe("unavailable");
    expect(await first.owner.sealedState()).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    expect(seal).not.toHaveBeenCalled();

    await writeFile(path, whole);
    expect(await first.owner.backupRecovery(write)).toBe("saved");
  });
});

describe("linked credentials sealed for a copy or a move", () => {
  it("go beside an archive that holds the values alone, and a takeover starts with both", async () => {
    const first = await linkedHome();
    const sealed = await sealedForCopies(first.owner);
    const archive = openRecovery(sealed.archive, sealed.key);
    expect(archive?.values.map(({ ref }) => ref)).toEqual(["calendar"]);
    expect(archive).not.toHaveProperty("links");
    expect(Buffer.from(sealed.links ?? "", "base64").includes(Buffer.from(TARGET.itemId))).toBe(
      false,
    );

    const second = await home();
    expect(await second.owner.adoptStandby(sealed, paused)).toBe("restored");
    expect(second.confirmations).toEqual([]);
    expect(await refs(await second.open())).toEqual(["calendar", "grafana"]);
  });

  it("change what a copy is made of, so a new, changed or removed link is sealed again", async () => {
    const first = await linkedHome();
    const states = [JSON.stringify(await first.owner.sealedState())];
    await first.owner.putLink("grafana", "Grafana token", { ...TARGET, fieldId: "field_other" });
    states.push(JSON.stringify(await first.owner.sealedState()));
    await first.owner.forgetLink("grafana");
    states.push(JSON.stringify(await first.owner.sealedState()));
    expect(new Set(states).size).toBe(3);
  });

  it("refuse the whole file when they were altered or sealed beside another archive, changing nothing here", async () => {
    const first = await linkedHome();
    const sealed = await sealedForCopies(first.owner);
    const other = await sealedForCopies(first.owner);
    const bytes = Buffer.from(sealed.links ?? "", "base64");
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;

    const second = await home(TARGET.connection);
    await second.owner.putLink("own", "Own token", TARGET);
    for (const links of [bytes.toString("base64"), other.links, "AAAA"])
      expect(await second.owner.adoptStandby({ ...sealed, links }, paused, true)).toBe("invalid");
    expect(await refs(second.owner)).toEqual(["own"]);
    expect(second.confirmations).toEqual([]);
  });

  it("refuse a link under a reference one of the values already has", async () => {
    const first = await linkedHome();
    const sealed = await sealedForCopies(first.owner);
    const [link] = openLinks(sealed, sealed.links ?? "") ?? [];
    if (!link) throw new Error("No link was sealed.");
    const clashing = sealLinks(sealed, [{ ...link, ref: "calendar" }]);
    const second = await home();
    expect(await second.owner.adoptStandby({ ...sealed, links: clashing }, paused)).toBe("invalid");
    expect(await refs(second.owner)).toEqual([]);
  });

  it("bring the links this version knows when a newer home sealed one of another kind with them", async () => {
    const first = await linkedHome();
    const sealed = await sealedForCopies(first.owner);
    const known = openLinks(sealed, sealed.links ?? "") ?? [];
    const newer = {
      ...(known[0] as RecoveryLink),
      ref: "later",
      target: { source: "a-later-one" },
    };
    const links = sealBeside(
      sealed,
      "infinitary-standby-links/1",
      Buffer.from(canonical({ format: 1, links: [newer, ...known] })),
    );
    const second = await home();
    expect(await second.owner.adoptStandby({ ...sealed, links }, paused)).toBe("restored");
    expect(await refs(await second.open())).toEqual(["calendar", "grafana"]);
  });
});

describe("a link brought to a home with a connection of its own", () => {
  async function restoredOn(connection?: string) {
    const first = await linkedHome();
    const second = await home();
    await second.owner.restoreRecovery(await backup(first.owner), paused);
    second.op.connection = connection;
    return { ...second, owner: await second.open() };
  }
  const connectionOf = async (owner: ProtectedSecrets) =>
    (await owner.metadata()).flatMap((entry) =>
      "linked" in entry ? [entry.linked.connection] : [],
    );

  it("waits while 1Password is not connected, then follows the connection made here", async () => {
    const second = await restoredOn();
    expect(await second.owner.rejoinLinks()).toEqual([]);
    expect(await connectionOf(second.owner)).toEqual([TARGET.connection]);

    second.op.connection = "c-second-home";
    expect(await second.owner.rejoinLinks()).toEqual(["grafana"]);
    expect(await connectionOf(second.owner)).toEqual(["c-second-home"]);
    const { archive, key } = await backup(second.owner);
    expect(openRecovery(archive, key)?.links?.[0]).toMatchObject({
      environment: "Staging",
      target: { ...TARGET, connection: "c-second-home" },
    });
    // Once it reads through this home's connection, nothing is written again.
    expect(await second.owner.rejoinLinks()).toEqual([]);
  });

  it("stays where it was when a saved Allow names it", async () => {
    const second = await restoredOn("c-second-home");
    const next = second.owner.proposeAuthority({
      rules: [{ id: "keep", effect: "allow", secret: "grafana", operation: "a".repeat(64) }],
      devices: [],
    });
    if (!next) throw new Error("No proposal.");
    const proof = await second.owner.confirmAuthority(next.digest, Date.now() + 60_000, "Allow");
    if (!proof) throw new Error("No proof.");
    expect(await second.owner.saveAuthority(next.authority, proof)).toBe("stored");
    expect(await second.owner.rejoinLinks()).toEqual([]);
    expect(await connectionOf(second.owner)).toEqual([TARGET.connection]);
  });

  it("stays where it was when an Always allowed rule names it", async () => {
    const second = await restoredOn("c-second-home");
    const next = second.owner.proposeAuthority({
      rules: [],
      devices: [],
      grants: [{ id: "g1", secret: "grafana", projects: ["WEB"], computers: ["home"] }],
    });
    if (!next) throw new Error("No proposal.");
    const proof = await second.owner.confirmAuthority(next.digest, Date.now() + 60_000, "Allow");
    if (!proof) throw new Error("No proof.");
    expect(await second.owner.saveAuthority(next.authority, proof)).toBe("stored");
    expect(await second.owner.rejoinLinks()).toEqual([]);
    expect(await connectionOf(second.owner)).toEqual([TARGET.connection]);
  });

  it("leaves a link alone whose own connection is the one set up here", async () => {
    const first = await linkedHome();
    const before = await first.owner.metadata();
    expect(await first.owner.rejoinLinks()).toEqual([]);
    expect(await first.owner.metadata()).toEqual(before);
    expect(existsSync(await first.linksDir())).toBe(true);
  });
});
