import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import type { QuotaSnapshotView } from "@shared/quota";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAccountStore } from "../models/accountStore";
import { PushedQuotaStore, pushedProviderViews } from "../quota/pushedQuota";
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
const READ_MS = 2_000;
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
  const state: {
    next: () => Promise<UsageRead> | UsageRead;
    reads: number;
    utilization: number;
  } = {
    reads: 0,
    utilization: 0.2,
    next: () => ({ status: "ok", windows: [window()] }),
  };
  const window = () => ({
    windowId: "seven_day",
    status: "allowed" as const,
    utilization: state.utilization,
    resetsAt: RESET_MS,
    at: Date.now(),
  });
  const pushed = new PushedQuotaStore();
  const home = new AntigravityHome({
    readUsage: async () => {
      state.reads += 1;
      // A read takes a moment: the reading is stamped when it lands.
      await new Promise((resolve) => setTimeout(resolve, READ_MS));
      return state.next();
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
  // The row as the panel reads it: the app's own projection of the pushed reading.
  const snapshot = (): QuotaSnapshotView => ({
    generatedAt: new Date().toISOString(),
    fetchedAt: Date.now(),
    providers: pushedProviderViews(
      [
        {
          accountId: "acct_1",
          accountLabel: "acct_1",
          quotaId: "antigravity",
          providerLabel: "Antigravity",
        },
      ],
      (id) => pushed.windowsFor(id),
      Date.now(),
    ),
  });
  const quota = new QuotaService({
    db: openInMemoryDatabase(),
    refresh: async () => ({ snapshot: snapshot(), catalog: { generatedAt: "", models: [] } }),
    broadcast: (view) => published.push(view),
    onInterval: () => void home.tick(),
  });
  home.connect(vault, pushed, quota, () => {}, { served, accountsDir });
  return { home, quota, state, published, pushed };
}

describe("the home's standing Antigravity read on the quota clock", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the published weekly row current for hours through a missed read and a late tick", async () => {
    vi.useFakeTimers();
    const { home, quota, state, published, pushed } = world();
    quota.start();
    home.startKeepingCurrent();

    // The first read due (minute 25) fails, and the tick after it runs a few seconds late.
    let failNext = false;
    const answer = state.next;
    state.next = () => {
      if (failNext) {
        failNext = false;
        return { status: "unreadable", detail: "timed out" };
      }
      return answer();
    };
    await vi.advanceTimersByTimeAsync(TICK_MS * 4 + 1);
    failNext = true;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    vi.setSystemTime(Date.now() + 3_000);
    // The recovering read lands between ticks and its value reaches the broadcast
    // at once, not on the next ordinary refresh.
    state.utilization = 0.7;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await vi.advanceTimersByTimeAsync(READ_MS + 1);
    const latest = published.at(-1)?.providers[0]?.windows.find((w) => w.id === "seven_day");
    expect(latest?.percentRemaining).toBeCloseTo(30, 5);
    for (let tick = 0; tick < 30; tick++) await vi.advanceTimersByTimeAsync(TICK_MS);

    const rows = published
      .flatMap((view) => view.providers)
      .filter((row) => row.windows.length > 0);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.stale === false)).toBe(true);
    // The weekly window kept being replaced, not left at its first reading.
    expect(Date.now() - (pushed.windowsFor("acct_1")[0]?.at ?? 0)).toBeLessThan(TICK_MS * 4);
    expect(state.reads).toBeGreaterThanOrEqual(8);
    quota.stop();
    home.stopKeepingCurrent();
  });

  it("reads nothing before the clock starts and discards a read still running when it stops", async () => {
    vi.useFakeTimers();
    const { home, quota, state, published, pushed } = world();
    await vi.advanceTimersByTimeAsync(TICK_MS * 6);
    expect(state.reads).toBe(0);

    let release: (read: UsageRead) => void = () => {};
    state.next = () => new Promise<UsageRead>((resolve) => (release = resolve));
    quota.start();
    home.startKeepingCurrent();
    await vi.advanceTimersByTimeAsync(TICK_MS + READ_MS);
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
    expect(pushed.windowsFor("acct_1")).toEqual([]);
  });
});
