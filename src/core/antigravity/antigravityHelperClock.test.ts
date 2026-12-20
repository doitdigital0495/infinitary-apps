import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startComputerAccounts } from "../helper/accounts";

/**
 * Intent: a work computer's account service keeps its Antigravity reading
 * current on its own five-minute allowance clock, and a closed service reads
 * and publishes nothing more (a weekly reading that ages past the stale limit
 * drops its seat out of the weighted pace).
 */
let folder = "";

/** Every path under a folder with its modified time: changes while a background write lands. */
function snapshot(dir: string): string {
  return readdirSync(dir, { recursive: true })
    .map((name) => `${String(name)}:${statSync(join(dir, String(name))).mtimeMs}`)
    .sort()
    .join("\n");
}

afterEach(async () => {
  vi.useRealTimers();
  // The service's startup writes (the folder's auth and model files) land on
  // their own clock; the folder is removed only once it has held still.
  let last = "";
  let still = 0;
  while (still < 5) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const now = snapshot(folder);
    still = now === last ? still + 1 : 0;
    last = now;
  }
});

async function start() {
  const root = scratchDir("infinitary-helper-clock-");
  folder = root;
  const accountsDir = join(root, "accounts");
  mkdirSync(accountsDir, { recursive: true });
  writeFileSync(
    join(accountsDir, "registry.json"),
    JSON.stringify({
      version: 1,
      accounts: [
        {
          id: "acct_1",
          providerId: ANTIGRAVITY_PROVIDER_ID,
          kind: "subscription_oauth",
          label: "Account 1",
          enabled: true,
          createdAt: 1,
        },
      ],
      pins: { [ANTIGRAVITY_PROVIDER_ID]: "acct_1" },
      oneActiveMigrated: [ANTIGRAVITY_PROVIDER_ID],
    }),
  );
  let reads = 0;
  const readUsage = async () => {
    reads += 1;
    return {
      status: "ok" as const,
      windows: [
        {
          windowId: "seven_day",
          status: "allowed" as const,
          utilization: 0.2,
          resetsAt: 4_000_000_000_000,
          at: Date.now(),
        },
      ],
    };
  };
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "Date"],
  });
  const published = vi.fn();
  const accounts = await startComputerAccounts({
    dataDir: root,
    onAllowance: published,
    antigravity: { readUsage, program: () => undefined },
  });
  // The model-list pass the service starts for a new account writes into the
  // folder; it finishes before the test's work begins.
  await accounts.readModels?.("acct_1");
  return { accounts, published, reads: () => reads };
}

it("reads an Antigravity account on its allowance tick and stops reading once closed", async () => {
  const { accounts, published, reads } = await start();
  const startReads = reads();

  await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
  expect(reads()).toBeGreaterThan(startReads);
  const afterTick = reads();
  const publishedBefore = published.mock.calls.length;

  accounts.close();
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  await accounts.readAllowance("demand");
  expect(reads()).toBe(afterTick);
  expect(published.mock.calls.length).toBe(publishedBefore);
  await accounts.readModels?.("acct_1");
});

it("publishes nothing from a read that was running when it closed", async () => {
  const { accounts, published } = await start();
  await vi.advanceTimersByTimeAsync(1_000);
  const publishedBefore = published.mock.calls.length;

  const running = accounts.readAllowance("pushed");
  accounts.close();
  await running;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(published.mock.calls.length).toBe(publishedBefore);

  // A read asked after close never reaches the sensor, which lists the
  // Antigravity accounts to lay their readings over its snapshot.
  const listed = vi.spyOn(accounts.vault, "list");
  await accounts.readAllowance("pushed");
  expect(listed).not.toHaveBeenCalledWith(ANTIGRAVITY_PROVIDER_ID);
  await accounts.readModels?.("acct_1");
});
