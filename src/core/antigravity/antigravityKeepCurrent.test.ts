import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAccountStore } from "../models/accountStore";
import type { PushedWindow } from "../quota/pushedQuota";
import { AntigravityHome } from "./antigravityHome";
import { KEEP_CURRENT_FIRST_MS, KEEP_CURRENT_MS } from "./antigravityUsage";

/**
 * Intent: a weekly reading must not age past the stale limit unattended - the home's standing
 * allowance read publishes a fresh weekly reading with no turn and no press,
 * and stops with the quota clock that starts it (a stopped home writes
 * nothing, docs/devices.md, "The stop").
 */

const NOW_MS = 1_800_000_000_000;
const WEEKLY: PushedWindow = {
  windowId: "seven_day",
  status: "allowed",
  utilization: 0.2,
  resetsAt: 1_900_000_000_000,
  at: NOW_MS,
};

function homeWithOneAccount() {
  const accountsDir = join(scratchDir("infinitary-keep-current-"), "accounts");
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
  const reads: string[] = [];
  const recorded: string[] = [];
  const refreshed = vi.fn(async () => undefined);
  const home = new AntigravityHome({
    now: () => NOW_MS,
    readUsage: async (account) => {
      if (account) reads.push(account.id);
      return { status: "ok", windows: [WEEKLY] };
    },
  });
  const { vault, served } = createAccountStore(
    { accountsDir },
    {
      backends: [home.backend],
      antigravityOffers: home.offers,
      packaged: false,
      claudeConfigDir: () => join(accountsDir, "no-claude"),
      rail: { protectedIds: () => [] },
      now: () => NOW_MS,
    },
  );
  home.connect(
    vault,
    { record: (accountId) => void recorded.push(accountId) },
    { latest: () => undefined, refresh: refreshed },
    () => {},
    { served, accountsDir },
  );
  return { home, reads, recorded, refreshed };
}

describe("the home's standing Antigravity read", () => {
  afterEach(() => vi.useRealTimers());

  it("publishes a reading on its own once started and nothing after it is stopped", async () => {
    vi.useFakeTimers();
    const { home, reads, recorded, refreshed } = homeWithOneAccount();

    await vi.advanceTimersByTimeAsync(KEEP_CURRENT_MS * 2);
    expect(reads).toEqual([]);

    home.startKeepingCurrent();
    await vi.advanceTimersByTimeAsync(KEEP_CURRENT_FIRST_MS);
    expect(reads).toEqual(["acct_1"]);
    expect(recorded).toEqual(["acct_1"]);
    expect(refreshed).toHaveBeenCalledWith("pushed");

    home.stopKeepingCurrent();
    await vi.advanceTimersByTimeAsync(KEEP_CURRENT_MS * 2);
    expect(reads).toEqual(["acct_1"]);
  });
});
