import { describe, expect, it, vi } from "vitest";

vi.mock("../routing/modelNews", () => ({
  reconcileModelNews: vi.fn(async () => {}),
  reportsOf: vi.fn(async () => []),
}));

import { reconcileModelNews, reportsOf } from "../routing/modelNews";
import { startHomeAccountUpkeep } from "./homeAccountUpkeep";

/**
 * Intent: a model-list read the allowance detached can settle after the quota
 * stop the home move waits on; once stopped, its settle starts no model
 * reconciliation, which would write the record being copied.
 */
function upkeep(state: { stopped: boolean }) {
  const recatalog = vi.fn();
  const reconcileFirstRun = vi.fn();
  const sweeps = startHomeAccountUpkeep({
    own: {
      vault: { sweepLiveness: async () => [] },
      served: { refreshAll: async () => {} },
      refreshCatalogs: async () => {},
      antigravity: { checkOffers: async () => {} },
    },
    deviceSignIns: { deviceIds: () => [] },
    computerPort: { at: () => undefined },
    homeDevices: { attachSignIns: () => {} },
    ticker: { now: () => 0 },
    quota: {
      latest: () => undefined,
      recatalog,
      get isStopped() {
        return state.stopped;
      },
    },
    reconcileFirstRun,
    step: async (_name: string, run: () => unknown) => run(),
  } as never);
  const settled = sweeps.startSweeps({ creditsCards: {}, autoSavedResets: {} } as never);
  return {
    onCatalogSettled: settled.onCatalogSettled,

    recatalog,
    reconcileFirstRun,
  };
}

describe("the catalog settle callback", () => {
  it("rebuilds the catalog while the quota clock runs", async () => {
    const { onCatalogSettled, recatalog } = upkeep({ stopped: false });
    onCatalogSettled();
    expect(recatalog).toHaveBeenCalledTimes(1);
  });

  it("starts nothing once the quota clock has stopped", async () => {
    const { onCatalogSettled, recatalog, reconcileFirstRun } = upkeep({ stopped: true });
    reconcileFirstRun.mockClear();
    onCatalogSettled();
    expect(recatalog).not.toHaveBeenCalled();
    expect(reconcileFirstRun).not.toHaveBeenCalled();
  });
});

describe("the model reconciliation's write", () => {
  it("is not made by a read that was waiting for reports when the quota clock stopped", async () => {
    const state = { stopped: false };
    let release: (reports: never[]) => void = () => {};
    vi.mocked(reportsOf).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    vi.mocked(reconcileModelNews).mockClear();
    upkeep(state);
    state.stopped = true;
    release([]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reconcileModelNews).not.toHaveBeenCalled();
  });
});
