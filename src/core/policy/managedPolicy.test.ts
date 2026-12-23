import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  createManagedPolicy,
  type ManagedPolicyOwner,
  POLICY_POLL_MS,
  POLICY_UNWATCHED_POLL_MS,
} from "./managedPolicy";
import { POLICY_DROP_IN } from "./readPolicy";

/** A watch that never fires, so only the owner's timers can bring a change in. */
const system = vi.hoisted(() => ({ refusing: false, watched: [] as string[] }));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  watch: (folder: string) => {
    if (system.refusing) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    system.watched.push(folder);
    return { on: () => {}, close: () => {} };
  },
}));

let owner: ManagedPolicyOwner | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  system.watched = [];
});
afterEach(() => {
  owner?.stop();
  vi.useRealTimers();
});

async function managed(): Promise<string> {
  const folder = scratchDir("infinitary-policy-watch-");
  // The last folder a pass visits, so its watch marks the end of the first pass.
  mkdirSync(join(folder, POLICY_DROP_IN));
  owner = await createManagedPolicy({
    standIns: { policyDir: folder },
    platform: "linux",
    env: {},
  });
  return join(folder, "managed-policy.json");
}

const browserOff = () => owner?.current().effective.disableBrowser;

describe("a policy folder's watch", () => {
  test("a folder that is watched is read again only at the poll", async () => {
    system.refusing = false;
    const file = await managed();
    await vi.waitFor(() => expect(system.watched).toContain(join(file, "..", POLICY_DROP_IN)));
    if (!owner) throw new Error("no owner");
    const read = vi.spyOn(owner, "refresh");
    writeFileSync(file, '{"disableBrowser":true}');
    // Half the poll, since waiting above moved the fake clock a little.
    vi.advanceTimersByTime(POLICY_POLL_MS / 2);
    expect(read).not.toHaveBeenCalled();
    vi.advanceTimersByTime(POLICY_POLL_MS / 2);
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
