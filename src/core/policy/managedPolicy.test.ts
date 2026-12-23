import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  createManagedPolicy,
  type ManagedPolicyOwner,
  POLICY_POLL_MS,
  POLICY_UNWATCHED_POLL_MS,
} from "./managedPolicy";
import { systemPolicyIo } from "./readPolicy";

/** A watch that never fires, so only the owner's timers can bring a change in. */
const system = vi.hoisted(() => ({ refusing: false }));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  watch: () => {
    if (system.refusing) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    return { on: () => {}, close: () => {} };
  },
}));

let owner: ManagedPolicyOwner | undefined;
let reads = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  reads = 0;
});
afterEach(() => {
  owner?.stop();
  vi.useRealTimers();
});

async function managed(): Promise<string> {
  const folder = scratchDir("infinitary-policy-watch-");
  const io = systemPolicyIo();
  owner = await createManagedPolicy({
    standIns: { policyDir: folder },
    platform: "linux",
    env: {},
    io: {
      ...io,
      readText: (path) => {
        reads++;
        return io.readText(path);
      },
    },
  });
  return join(folder, "managed-policy.json");
}

const browserOff = () => owner?.current().effective.disableBrowser;

describe("a policy folder's watch", () => {
  test("a folder that is watched is read again only at the poll", async () => {
    system.refusing = false;
    const file = await managed();
    writeFileSync(file, '{"disableBrowser":true}');
    const before = reads;
    vi.advanceTimersByTime(POLICY_POLL_MS - 1);
    expect(reads).toBe(before);
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(browserOff()).toBe(true));
  });

  test("a refused watch reads a change within seconds, until a watch is taken", async () => {
    system.refusing = true;
    const file = await managed();
    // The first watches are tried after the owner answers.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(2));
    writeFileSync(file, '{"disableBrowser":true}');
    vi.advanceTimersByTime(POLICY_UNWATCHED_POLL_MS);
    await vi.waitFor(() => expect(browserOff()).toBe(true));

    system.refusing = false;
    vi.advanceTimersByTime(POLICY_UNWATCHED_POLL_MS);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  });
});
