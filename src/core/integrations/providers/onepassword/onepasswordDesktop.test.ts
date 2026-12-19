import { describe, expect, it } from "vitest";
import { onePasswordHarness } from "../../../../../tests/helpers/onePasswordHarness";
import { LinkedSecretUnavailable } from "../../../secrets/linkedSource";
import type { StandInOnePasswordData } from "./client";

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
    expect(noApp.binding.desktopSupport()).toEqual({
      state: "no-app",
      computer: "Test Workstation",
    });
    const noScreen = onePasswordHarness(data(), { desktopState: "no-screen" });
    await expect(noScreen.binding.connectDesktop(ACCOUNT)).rejects.toThrow(/no screen/);
    expect(noScreen.binding.connections()).toEqual([]);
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
});
