import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { onePasswordHarness } from "../../../../../tests/helpers/onePasswordHarness";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { LinkedSecretUnavailable } from "../../../secrets/linkedSource";
import type { StandInOnePasswordData } from "./client";
import { OnePasswordStore } from "./store";

// Intent: the captain's own 1Password account links through the SDK's desktop
// sign-in (INA-7 part second-connection): only the account name is kept, as a
// hidden entry; Infinitary reads only linked items; a check never raises
// 1Password's prompt; a use waiting on the prompt ends unavailable after the
// request lifetime with words naming the computer where 1Password waits; and
// Settings says so where no app or no screen exists.
const ACCOUNT = "invented-team.1password.example";
const TOKEN = "ops_invented_service_account_token_for_desktop_test";
const VALUE = "op_invented_desktop_value_3d9f";

function data(prompt?: "hang"): StandInOnePasswordData {
  return {
    token: TOKEN,
    desktop: { account: ACCOUNT, ...(prompt ? { prompt } : {}) },
    vaults: [
      {
        id: "v-personal",
        name: "Personal",
        items: [
          {
            id: "i-grafana",
            title: "Grafana",
            updatedAt: 1_760_000_000_000,
            fields: [{ id: "f-token", label: "credential", value: VALUE }],
          },
        ],
      },
      { id: "v-other", name: "Other", items: [] },
    ],
  };
}

const TARGET = {
  source: "onepassword" as const,
  connection: "c-op-test-1",
  vaultId: "v-personal",
  vaultName: "Personal",
  itemId: "i-grafana",
  itemName: "Grafana",
  fieldId: "f-token",
  fieldName: "credential",
};

describe("1Password own-account connection", () => {
  it("links with only the account name, shows no vault list or token, and reads linked items live", async () => {
    const { binding, secrets } = onePasswordHarness(data());

    await expect(binding.connectDesktop("wrong-account")).rejects.toThrow();
    expect(binding.connections()).toEqual([]);

    const status = await binding.connectDesktop(` ${ACCOUNT} `);
    expect(status).toMatchObject({ connected: true, mode: "desktop", account: ACCOUNT });
    // 1Password grants the whole account; Infinitary keeps no vault list and warns of none.
    expect(status.vaults).toEqual([]);
    expect(status.multiVault).toBe(false);

    const [row] = binding.connections();
    expect(row?.actions).toEqual([]);
    expect(row?.onepassword).toEqual({
      vaults: [],
      multiVault: false,
      mode: "desktop",
      account: ACCOUNT,
    });

    // The one hidden entry holds the account name, and the crew's catalog lists nothing.
    expect((await secrets.view()).entries.filter((entry) => entry.kept === true)).toHaveLength(1);
    expect(await secrets.commandFor({ task: "t1" }).list()).toEqual([]);

    const read = await binding.linkedSource.read(TARGET);
    expect(read?.value.toString("utf8")).toBe(VALUE);
    read?.value.fill(0);

    // A second connection or a token replacement is refused while the account is linked.
    await expect(binding.connectDesktop(ACCOUNT)).rejects.toThrow(/already connected/);
    await expect(binding.replaceToken(Buffer.from(TOKEN, "utf8"))).rejects.toThrow(
      /no token to replace/,
    );
  });

  it("a check never calls 1Password, since that would raise its prompt unasked", async () => {
    const calls: string[] = [];
    const { binding } = onePasswordHarness(data(), {
      desktopClient: (stand) => ({
        listVaults: (...args) => {
          calls.push("list");
          return stand.listVaults(...args);
        },
        listItems: stand.listItems,
        getItemFields: stand.getItemFields,
        readFieldValue: stand.readFieldValue,
      }),
    });
    await binding.connectDesktop(ACCOUNT);
    expect(calls).toEqual(["list"]);
    await binding.check("onepassword");
    expect(calls).toEqual(["list"]);
    expect(binding.connections()[0]?.health).toBe("ok");
  });

  it("a read waiting on the prompt ends after the request lifetime naming the computer, and a late value is zero-filled", async () => {
    const late: Buffer[] = [];
    const { binding } = onePasswordHarness(data(), {
      promptMs: 40,
      desktopClient: (stand) => ({
        ...stand,
        // The person answers the prompt only after the wait ended.
        readFieldValue: async (...args) => {
          const value = await stand.readFieldValue(...args);
          await new Promise((resolve) => setTimeout(resolve, 120));
          if (value) late.push(value.value);
          return value;
        },
      }),
    });
    await binding.connectDesktop(ACCOUNT);

    const failure = await binding.linkedSource.read(TARGET).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LinkedSecretUnavailable);
    expect(failure).toMatchObject({ reason: "onepassword-prompt", where: "Test Workstation" });

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(late).toHaveLength(1);
    expect(late[0]?.every((byte) => byte === 0)).toBe(true);
  });

  it("a read that timed out is told to stop, so it starts no further SDK call", async () => {
    let signal: AbortSignal | undefined;
    const { binding } = onePasswordHarness(data(), {
      promptMs: 40,
      desktopClient: (stand) => ({
        ...stand,
        readFieldValue: (token, vaultId, itemId, fieldId, sectionId, aborter) => {
          signal = aborter;
          return new Promise<never>(() => {});
        },
      }),
    });
    await binding.connectDesktop(ACCOUNT);
    await binding.linkedSource.read(TARGET).catch(() => undefined);
    expect(signal?.aborted).toBe(true);
  });

  it("Disconnect stops a read still waiting on the prompt", async () => {
    let signal: AbortSignal | undefined;
    const { binding } = onePasswordHarness(data(), {
      desktopClient: (stand) => ({
        ...stand,
        readFieldValue: (_token, _vault, _item, _field, _section, aborter) => {
          signal = aborter;
          return new Promise<never>(() => {});
        },
      }),
    });
    await binding.connectDesktop(ACCOUNT);
    const reading = binding.linkedSource.read(TARGET);
    await vi.waitFor(() => expect(signal).toBeDefined());
    await binding.remove("onepassword", "c-op-test-1");
    expect(signal?.aborted).toBe(true);
    // The wait ends with the disconnect, not after the prompt lifetime, and without prompt help.
    await expect(reading).resolves.toBeUndefined();
  });

  it("links by pasted reference without reading any value and saves the section", async () => {
    const reads: string[] = [];
    let listedFields = 0;
    const withSections = data();
    const item = withSections.vaults[0]?.items[0];
    if (!item) throw new Error("fixture item missing");
    item.fields = [
      { id: "credential", label: "credential", sectionId: "s-prod", value: "prod-value" },
      { id: "credential2", label: "credential", sectionId: "s-test", value: "test-value" },
    ];
    const { binding, secrets } = onePasswordHarness(withSections, {
      desktopClient: (stand) => ({
        ...stand,
        getItemFields: (...args) => {
          listedFields += 1;
          return stand.getItemFields(...args);
        },
        readFieldValue: async (token, vaultId, itemId, fieldId, ...rest) => {
          reads.push(`${vaultId}/${itemId}/${fieldId}`);
          return stand.readFieldValue(token, vaultId, itemId, fieldId, ...rest);
        },
      }),
    });
    await binding.connectDesktop(ACCOUNT);
    await expect(binding.getItemFields("v-personal", "i-grafana")).rejects.toThrow(/reference/);

    const preview = await binding.resolveReference("op://Personal/Grafana/s-test/credential");
    expect(preview).toMatchObject({
      vaultId: "v-personal",
      itemId: "i-grafana",
      fieldId: "credential",
      sectionId: "s-test",
    });
    // The save verifier is the same for Settings and an ask card: it keeps the section.
    const saved = await binding.verifyTarget(preview);
    expect(saved).toMatchObject({ fieldId: "credential", sectionId: "s-test" });
    // Neither step read a value or listed fields.
    expect(reads).toEqual([]);
    expect(listedFields).toBe(0);

    const { connection: _connection, ...target } = saved;
    const view = await secrets.putLink({
      label: "Grafana",
      environment: "Dev",
      target: { source: "onepassword", ...target },
    });
    expect(view.saved).toBeDefined();
    expect(view.entries.some((entry) => entry.ref === view.saved?.ref && entry.linked)).toBe(true);
    // Neither Save nor the verifier read a value. Delivery from the stored link, where the
    // section picks between two fields of one name, is the Settings journey's.
    expect(reads).toEqual([]);
  });

  it("a picker call waiting on a prompt nobody answers fails with words naming the computer", async () => {
    const stalled = onePasswordHarness(data("hang"), { promptMs: 40 });
    await expect(stalled.binding.connectDesktop(ACCOUNT)).rejects.toThrow(
      /did not answer on Test Workstation/,
    );
    expect(stalled.binding.connections()).toEqual([]);
    expect((await stalled.secrets.view()).entries).toEqual([]);
  });

  it("where 1Password's app or a screen is missing it refuses and says which", async () => {
    const noApp = onePasswordHarness(data(), { desktopState: "no-app" });
    await expect(noApp.binding.connectDesktop(ACCOUNT)).rejects.toThrow(/not installed/);
    expect(await noApp.binding.desktopSupport()).toEqual({
      state: "no-app",
      computer: "Test Workstation",
    });
    const noScreen = onePasswordHarness(data(), { desktopState: "no-screen" });
    await expect(noScreen.binding.connectDesktop(ACCOUNT)).rejects.toThrow(/no screen/);
    expect(noScreen.binding.connections()).toEqual([]);
    const deferred = onePasswordHarness(data(), { desktopState: "deferred" });
    await expect(deferred.binding.connectDesktop(ACCOUNT)).rejects.toThrow(/not offered yet/);
    expect(deferred.binding.connections()).toEqual([]);
  });

  it("Disconnect forgets the hidden account name and every link", async () => {
    const { binding, secrets } = onePasswordHarness(data());
    await binding.connectDesktop(ACCOUNT);
    const { connection: _connection, ...target } = TARGET;
    await secrets.putLink({ label: "Grafana", environment: "Dev", target });
    expect((await secrets.view()).entries.some((entry) => entry.linked !== undefined)).toBe(true);
    await binding.remove("onepassword", "c-op-test-1");
    expect(binding.connections()).toEqual([]);
    expect((await secrets.view()).entries).toEqual([]);
  });

  it("keeps a service account's saved record in the shape an earlier build reads", () => {
    const dir = scratchDir("op-store-");
    const store = new OnePasswordStore(dir);
    store.write({
      mode: "service-account",
      keyRef: "k1",
      connectedAt: 1,
      vaults: [{ id: "v1", name: "Personal" }],
      multiVault: false,
    });
    const saved = JSON.parse(readFileSync(join(dir, "onepassword.json"), "utf8")) as object;
    expect(Object.keys(saved).sort()).toEqual([
      "connectedAt",
      "keyRef",
      "multiVault",
      "vaults",
      "version",
    ]);
    expect(store.read()?.mode).toBe("service-account");
  });

  it("a service account saved by another window while the prompt waited is not overwritten", async () => {
    let otherWindow: () => void = () => {};
    const { binding, dir } = onePasswordHarness(data(), {
      desktopClient: (stand) => ({
        ...stand,
        listVaults: async (...args) => {
          otherWindow();
          return stand.listVaults(...args);
        },
      }),
    });
    otherWindow = () =>
      new OnePasswordStore(join(dir, "integrations")).write({
        mode: "service-account",
        keyRef: "k-other",
        connectedAt: 1,
        vaults: [],
        multiVault: false,
      });
    await expect(binding.connectDesktop(ACCOUNT)).rejects.toThrow(/another window/);
    expect(binding.status().mode).toBe("service-account");
  });
});
