import { beforeEach, describe, expect, it, vi } from "vitest";

// Intent: a read the caller stopped waiting for (timeout or Disconnect) starts no further
// SDK call, and the value is read last so no metadata wait can hold it (INA-7, Infinitary
// reads only linked items and keeps nothing it is not using). The SDK boundary is faked.
const calls: string[] = [];
let initGate: Promise<void> = Promise.resolve();
let metadataGate: Promise<void> = Promise.resolve();

vi.mock("@1password/sdk", () => ({
  DesktopAuth: class {
    constructor(readonly account: string) {}
  },
  createClient: async () => {
    calls.push("create");
    await initGate;
    return {
      vaults: {
        getOverview: async () => {
          calls.push("overview");
          await metadataGate;
          return { title: "Personal" };
        },
      },
      items: {
        list: async () => {
          calls.push("list");
          return [{ id: "i1", title: "Grafana", updatedAt: new Date(5) }];
        },
      },
      secrets: {
        resolve: async (reference: string) => {
          calls.push(`resolve ${reference}`);
          return "invented-value";
        },
      },
    };
  },
}));

import { sdkOnePasswordClient } from "./sdkClient";

const token = Buffer.from("invented-account", "utf8");

beforeEach(() => {
  calls.length = 0;
  initGate = Promise.resolve();
  metadataGate = Promise.resolve();
});

describe("sdkOnePasswordClient.readFieldValue", () => {
  it("resolves only the one field reference, after the names, with its section", async () => {
    const read = await sdkOnePasswordClient("1", "desktop").readFieldValue(
      token,
      "v1",
      "i1",
      "credential",
      "s-prod",
    );
    expect(read?.value.toString("utf8")).toBe("invented-value");
    expect(read).toMatchObject({ vaultName: "Personal", itemName: "Grafana" });
    expect(calls.at(-1)).toBe("resolve op://v1/i1/s-prod/credential");
    expect(calls.filter((call) => call.startsWith("resolve"))).toHaveLength(1);
  });

  it("starts no vault, item or value call when stopped while the prompt is open", async () => {
    let approve: () => void = () => {};
    initGate = new Promise<void>((resolve) => {
      approve = resolve;
    });
    const stop = new AbortController();
    const pending = sdkOnePasswordClient("1", "desktop")
      .readFieldValue(token, "v1", "i1", "credential", undefined, stop.signal)
      .catch((error: unknown) => error);
    stop.abort();
    approve();
    expect(await pending).toBeInstanceOf(Error);
    expect(calls).toEqual(["create"]);
  });

  it("reads no value when stopped during the name lookups", async () => {
    let finish: () => void = () => {};
    metadataGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stop = new AbortController();
    const pending = sdkOnePasswordClient("1", "desktop")
      .readFieldValue(token, "v1", "i1", "credential", undefined, stop.signal)
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(calls).toContain("overview"));
    stop.abort();
    finish();
    expect(await pending).toBeInstanceOf(Error);
    expect(calls.some((call) => call.startsWith("resolve"))).toBe(false);
  });
});
