import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { ProtectedSecrets } from "../../../secrets/protected";
import type { RecoveryFiles } from "../../../secrets/recoveryArchive";
import { SecretsSettings } from "../../../secrets/settings";
import type { IntegrationKeys } from "../../secrets";
import {
  parseSecretReference,
  type StandInOnePasswordData,
  standInOnePasswordClient,
} from "./client";
import { ONEPASSWORD_ID, onePasswordIntegration } from "./onepasswordIntegration";

// Intent: 1Password Integrations kind with no agent actions, hidden service
// account token used only by a signIn broker, stable account summary across
// vault/token changes, pause enforcement, vault listing and write/multi-vault
// warnings, reference resolution without values, live reads with no caching,
// token replacement, and Disconnect forgetting token + links.

const TOKEN_1 = "ops_invented_service_account_token_1";
const TOKEN_2 = "ops_invented_service_account_token_2";
const SECRET_V1 = "op_invented_grafana_v1_secret";
const SECRET_V2 = "op_invented_grafana_v2_rotated";

function makeFixture(dir: string, data: StandInOnePasswordData): string {
  const path = join(dir, "standin-op.json");
  writeFileSync(path, JSON.stringify(data));
  return path;
}

function makeHarness(fixturePath: string, reference = "c-op-test-1", kept?: RecoveryFiles) {
  const dir = scratchDir("op-integration-");
  const custody = disposableCustody();
  const copy = (files: RecoveryFiles): RecoveryFiles => ({
    archive: Buffer.from(files.archive),
    key: Buffer.from(files.key),
  });
  let saved = kept;
  const secrets = new SecretsSettings({
    recovery: {
      chooseSave: async () => async (files) => {
        saved = copy(files);
        return "saved";
      },
      chooseRestore: async () => saved && copy(saved),
    },
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: join(dir, "secrets"),
        custody,
        authentication: { available: async () => true, confirm: async () => true },
        environment: hostEnv,
        initialize,
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
  });
  const keys: IntegrationKeys = {
    shown: () => true,
    reference: (label) => secrets.reference(label),
    keepHidden: (input) => secrets.keepHidden(input),
    programKeys: () => secrets.programKeys(),
    forgetHidden: (ref) => secrets.forgetHidden(ref),
    registerBroker: (broker) => secrets.registerBroker(broker),
    use: (input) => secrets.use(input),
  };
  let connRef: string | undefined = reference;
  let paused = false;
  const forgottenConnections: string[] = [];
  const binding = onePasswordIntegration({
    root: join(dir, "integrations"),
    keys,
    client: standInOnePasswordClient(fixturePath),
    connectionRef: () => connRef,
    isPaused: () => paused,
    forgetLinks: async (connection) => {
      forgottenConnections.push(connection);
      return secrets.forgetLinksForConnection(connection);
    },
    rejoinLinks: () => secrets.rejoinLinks(),
    changed: () => {},
  });
  secrets.registerLinkedSource(binding.linkedSource);
  secrets.setLinkedTargetResolver(async (target) => {
    const verified = await binding.verifyTarget(target);
    return { source: "onepassword", ...verified };
  });
  return {
    binding,
    secrets,
    forgottenConnections,
    backup: () => saved,
    setPaused: (value: boolean) => {
      paused = value;
    },
    clearConnRef: () => {
      connRef = undefined;
    },
  };
}

describe("parseSecretReference", () => {
  it("parses 3-part and 4-part op:// references and rejects invalid strings", () => {
    expect(parseSecretReference("op://Staging/Grafana/token")).toEqual({
      vault: "Staging",
      item: "Grafana",
      field: "token",
    });
    expect(parseSecretReference("  op://Staging/Grafana/API/token?attribute=otp  ")).toEqual({
      vault: "Staging",
      item: "Grafana",
      section: "API",
      field: "token",
    });
    expect(parseSecretReference("https://example.com/a/b/c")).toBeUndefined();
    expect(parseSecretReference("op://VaultOnly/ItemOnly")).toBeUndefined();
    expect(parseSecretReference("op://Vault//field")).toBeUndefined();
  });
});

describe("onePasswordIntegration", () => {
  it("connects with a hidden token, reports write & multi-vault warnings, exposes zero agent actions, resolves references and reads live", async () => {
    const dir = scratchDir("op-fixture-");
    const data: StandInOnePasswordData = {
      token: TOKEN_1,
      vaults: [
        {
          id: "v-staging",
          name: "Infinitary Staging",
          items: [
            {
              id: "i-grafana",
              title: "Grafana Read-Only",
              updatedAt: 1_760_000_000_000,
              fields: [
                {
                  id: "f-token",
                  label: "credential",
                  sectionId: "sec-api",
                  sectionName: "API",
                  value: SECRET_V1,
                },
              ],
            },
          ],
        },
        {
          id: "v-extra",
          name: "Extra Vault",
          items: [],
        },
      ],
    };
    const fixture = makeFixture(dir, data);
    const { binding, secrets, forgottenConnections, setPaused, clearConnRef } =
      makeHarness(fixture);

    // Invalid token refuses and keeps nothing.
    await expect(binding.connect(Buffer.from("ops_wrong_token", "utf8"))).rejects.toThrow();
    expect(binding.connections()).toEqual([]);

    // Valid token connects, lists vaults, warns on multi-vault, and exposes 0 agent actions.
    const connected = await binding.connect(Buffer.from(TOKEN_1, "utf8"));
    expect(connected.connected).toBe(true);
    expect(connected.multiVault).toBe(true);
    expect(connected.vaults.map((v) => v.name)).toEqual(["Infinitary Staging", "Extra Vault"]);

    const rows = binding.connections();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.account).toBeNull();
    expect(rows[0]!.actions).toEqual([]);
    expect(rows[0]!.events).toEqual([]);
    expect(rows[0]!.onepassword?.multiVault).toBe(true);

    // Service account token is hidden from the crew catalog.
    const view = await secrets.view();
    expect(view.entries.some((e) => e.kept === true)).toBe(true);
    expect(await secrets.commandFor({ task: "t1" }).list()).toEqual([]);

    // Resolve op:// reference to IDs without returning any value.
    const resolved = await binding.resolveReference(
      "op://Infinitary Staging/Grafana Read-Only/API/credential",
    );
    expect(resolved).toEqual({
      connection: "c-op-test-1",
      vaultId: "v-staging",
      vaultName: "Infinitary Staging",
      itemId: "i-grafana",
      itemName: "Grafana Read-Only",
      fieldId: "f-token",
      fieldName: "credential",
      sectionId: "sec-api",
      sectionName: "API",
    });
    expect(JSON.stringify(resolved)).not.toContain(SECRET_V1);

    // Live read returns SECRET_V1, then SECRET_V2 after rotation (no caching).
    const read1 = await binding.linkedSource.read({ source: "onepassword", ...resolved });
    expect(read1?.value.toString("utf8")).toBe(SECRET_V1);
    expect(read1?.itemUpdatedAt).toBe(1_760_000_000_000);
    read1?.value.fill(0);

    data.vaults[0]!.items[0]!.fields[0]!.value = SECRET_V2;
    data.vaults[0]!.items[0]!.updatedAt = 1_760_000_090_000;
    writeFileSync(fixture, JSON.stringify(data));
    const read2 = await binding.linkedSource.read({ source: "onepassword", ...resolved });
    expect(read2?.value.toString("utf8")).toBe(SECRET_V2);
    expect(read2?.itemUpdatedAt).toBe(1_760_000_090_000);
    read2?.value.fill(0);

    // Pausing the row stops both live reads and picker calls.
    setPaused(true);
    expect(await binding.linkedSource.read({ source: "onepassword", ...resolved })).toBeUndefined();
    await expect(binding.listVaults()).rejects.toThrow(/paused/i);
    await expect(
      binding.resolveReference("op://Infinitary Staging/Grafana Read-Only/API/credential"),
    ).rejects.toThrow(/paused/i);
    setPaused(false);

    // Replace token with a bad token fails without breaking the active connection.
    await expect(binding.replaceToken(Buffer.from("ops_bad", "utf8"))).rejects.toThrow();
    expect(binding.status().connected).toBe(true);

    // Replace token with TOKEN_2 (now single vault) keeps the stable account
    // summary and updates warnings cleanly without breaking existing links.
    data.token = TOKEN_2;
    data.vaults = [data.vaults[0]!];
    writeFileSync(fixture, JSON.stringify(data));
    const replaced = await binding.replaceToken(Buffer.from(TOKEN_2, "utf8"));
    expect(replaced.multiVault).toBe(false);
    expect(binding.connections()[0]!.account).toBeNull();
    const readAfterReplace = await binding.linkedSource.read({
      source: "onepassword",
      ...resolved,
    });
    expect(readAfterReplace?.value.toString("utf8")).toBe(SECRET_V2);
    readAfterReplace?.value.fill(0);

    // Disconnect removes links (stamped by core via verifyTarget) and forgets the hidden token.
    const { connection: _ignored, ...targetInput } = resolved;
    await secrets.putLink({
      label: "Grafana",
      environment: "Staging",
      target: { source: "onepassword", ...targetInput },
    });
    expect((await secrets.view()).entries.some((e) => e.linked !== undefined)).toBe(true);
    await binding.remove(ONEPASSWORD_ID);
    clearConnRef();
    expect(forgottenConnections).toEqual(["c-op-test-1"]);
    expect(binding.connections()).toEqual([]);
    const afterDisconnect = await secrets.view();
    expect(afterDisconnect.entries).toEqual([]);
    expect(await binding.linkedSource.read({ source: "onepassword", ...resolved })).toBeUndefined();
  });

  // Intent: a backup restored on another computer brings its links, while
  // 1Password is connected there afresh and so under another reference.
  it("reads a link a restored backup brought once 1Password is connected here, and not before", async () => {
    const { fixture, target, backup } = await backupWithLink();
    const second = makeHarness(fixture, "c-op-second", backup);
    await second.secrets.view();
    await second.secrets.action({ kind: "restore-recovery" });
    expect(await linkedThrough(second)).toEqual(["c-op-first"]);
    const carried = { ...target, connection: "c-op-first" };
    expect(await second.binding.linkedSource.read(carried)).toBeUndefined();

    await second.binding.connect(Buffer.from(TOKEN_1, "utf8"));
    expect(await linkedThrough(second)).toEqual(["c-op-second"]);
    const live = await second.binding.linkedSource.read({ ...target, connection: "c-op-second" });
    expect(live?.value.toString("utf8")).toBe(SECRET_V1);
    live?.value.fill(0);
  });

  // Intent: no connect follows here, so opening the restored Secrets is what
  // points the link at this home's connection. The backup's service account
  // token sits under the reference that connection names, since both homes made
  // it from the same entry name, so the link reads with nothing connected again.
  it("points a restored link at the 1Password already connected here, which reads it at once", async () => {
    const { fixture, target, backup } = await backupWithLink();
    const second = makeHarness(fixture, "c-op-second", backup);
    await second.binding.connect(Buffer.from(TOKEN_1, "utf8"));
    await second.secrets.action({ kind: "restore-recovery" });
    expect(await linkedThrough(second)).toEqual(["c-op-second"]);
    const live = await second.binding.linkedSource.read({ ...target, connection: "c-op-second" });
    expect(live?.value.toString("utf8")).toBe(SECRET_V1);
    live?.value.fill(0);
  });
});

/** A backup of a home that linked one credential through its own connection, `c-op-first`. */
async function backupWithLink() {
  const target = {
    source: "onepassword" as const,
    vaultId: "v-staging",
    vaultName: "Infinitary Staging",
    itemId: "i-grafana",
    itemName: "Grafana Read-Only",
    fieldId: "f-token",
    fieldName: "credential",
  };
  const fixture = makeFixture(scratchDir("op-fixture-"), {
    token: TOKEN_1,
    vaults: [
      {
        id: target.vaultId,
        name: target.vaultName,
        items: [
          {
            id: target.itemId,
            title: target.itemName,
            fields: [{ id: target.fieldId, label: target.fieldName, value: SECRET_V1 }],
          },
        ],
      },
    ],
  });
  const first = makeHarness(fixture, "c-op-first");
  await first.binding.connect(Buffer.from(TOKEN_1, "utf8"));
  await first.secrets.putLink({ label: "Grafana", environment: "Staging", target });
  await first.secrets.action({ kind: "backup-recovery" });
  return { fixture, target, backup: first.backup() };
}

async function linkedThrough({ secrets }: ReturnType<typeof makeHarness>) {
  return (await secrets.view()).entries.flatMap((entry) => entry.linked?.connection ?? []);
}
