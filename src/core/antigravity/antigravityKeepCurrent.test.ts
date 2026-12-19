import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { type QuotaSnapshotView, READING_STALE_AFTER_MS } from "@shared/quota";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAccountStore } from "../models/accountStore";
import { PushedQuotaStore } from "../quota/pushedQuota";
import { QuotaService } from "../quota/quotaService";
import { openInMemoryDatabase } from "../storage/db";
import { AntigravityHome } from "./antigravityHome";
import type { UsageRead } from "./antigravityUsage";

/**
 * Intent: an Antigravity weekly reading must not age past the stale limit
 * (READING_STALE_AFTER_MS) with nobody looking, or its seat drops out of the
 * weighted pace. The home's quota clock keeps it current, one missed read
 * recovers on the next tick, and a stopped clock publishes nothing.
 */

const TICK_MS = 5 * 60_000;
const RESET_MS = 4_000_000_000_000;

function world() {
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
  const state: { next: () => Promise<UsageRead> | UsageRead; reads: number } = {
    reads: 0,
    next: () => ({ status: "ok", windows: [window()] }),
  };
  const window = () => ({
    windowId: "seven_day",
    status: "allowed" as const,
    utilization: 0.2,
    resetsAt: RESET_MS,
    at: Date.now(),
  });
  const pushed = new PushedQuotaStore();
  const home = new AntigravityHome({
    readUsage: async () => {
      state.reads += 1;
      const answer = state.next();
      return answer;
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
    },
  );
  const published: QuotaSnapshotView[] = [];
  // The row as the panel reads it: the pushed reading with its age.
  const snapshot = (): QuotaSnapshotView => {
    const weekly = pushed.windowsFor("acct_1").find((w) => w.windowId === "seven_day");
    return {
      generatedAt: new Date().toISOString(),
      fetchedAt: Date.now(),
      providers: weekly
        ? [
            {
              provider: "antigravity",
              accountId: "acct_1",
              accountLabel: "acct_1",
              label: "Antigravity",
              status: "ok",
              stale: Date.now() - weekly.at > READING_STALE_AFTER_MS,
              measuredAt: weekly.at,
              windows: [
                { id: "seven_day", label: "Weekly", percentRemaining: 80, resetsAtMs: RESET_MS },
              ],
            },
          ]
        : [],
    };
  };
  const quota = new QuotaService({
    db: openInMemoryDatabase(),
    refresh: async () => ({ snapshot: snapshot(), catalog: { generatedAt: "", models: [] } }),
    broadcast: (view) => published.push(view),
    onInterval: () => void home.tick(),
  });
  home.connect(vault, pushed, quota, () => {}, { served, accountsDir });
  return { home, quota, state, published };
}

describe("the home's standing Antigravity read on the quota clock", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the published weekly row inside the stale limit for hours, through one missed read", async () => {
    vi.useFakeTimers();
    const { home, quota, state, published } = world();
    quota.start();
    home.startKeepingCurrent();

    let failNext = false;
    const answer = state.next;
    state.next = () => {
      if (failNext) {
        failNext = false;
        return { status: "unreadable", detail: "timed out" };
      }
      return answer();
    };

    // Ticks 1-4 (to minute 20): the first read lands at minute 5.
    await vi.advanceTimersByTimeAsync(TICK_MS * 4);
    // The read due at minute 25 fails; the tick at minute 30 recovers it.
    failNext = true;
    for (let tick = 5; tick <= 36; tick++) await vi.advanceTimersByTimeAsync(TICK_MS);

    const rows = published.flatMap((view) => view.providers).filter((row) => row.measuredAt);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.stale === false)).toBe(true);
    expect(state.reads).toBeGreaterThanOrEqual(8);
    quota.stop();
    home.stopKeepingCurrent();
  });

  it("reads nothing before the clock starts and nothing after it stops, and keeps a read still running", async () => {
    vi.useFakeTimers();
    const { home, quota, state, published } = world();
    await vi.advanceTimersByTimeAsync(TICK_MS * 6);
    expect(state.reads).toBe(0);

    let release: (read: UsageRead) => void = () => {};
    state.next = () => new Promise<UsageRead>((resolve) => (release = resolve));
    quota.start();
    home.startKeepingCurrent();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(state.reads).toBe(1);
    const before = published.length;

    quota.stop();
    home.stopKeepingCurrent();
    release({
      status: "ok",
      windows: [
        {
          windowId: "seven_day",
          status: "allowed",
          utilization: 0.2,
          resetsAt: RESET_MS,
          at: Date.now(),
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(TICK_MS * 10);
    expect(state.reads).toBe(1);
    expect(published.length).toBe(before);
  });
});
