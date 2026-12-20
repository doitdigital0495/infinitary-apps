import { describe, expect, it, vi } from "vitest";
import type { CoreServices } from "../coreServices";
import { quiesce } from "./wiring";
import { HOME_MOVE_WORDS } from "./words";

/**
 * Intent: the move's last copy waits for an allowance reading already inside
 * the sensor, and is withheld (the stop throws, so the move fails and the
 * first mate starts again) when that reading outlasts the quota stop's limit.
 */
function services(quotaStop: () => Promise<boolean>) {
  const done = () => Promise.resolve();
  return {
    jobs: { disposeAll: vi.fn() },
    ticker: { stop: vi.fn() },
    corrections: undefined,
    stopWorkPresentation: vi.fn(),
    scheduler: { stop: vi.fn() },
    firstmate: { dispose: done },
    supervisor: { disposeAll: done },
    placed: { stopCopies: done },
    browsers: { closeAll: vi.fn() },
    taskCommands: undefined,
    integrations: { dispose: done },
    taskProtocol: { dispose: vi.fn() },
    quota: { stop: quotaStop },
    stopLivenessSweep: done,
    personal: { dispose: vi.fn() },
    sql: { dispose: vi.fn() },
    automaticPlacement: { dispose: vi.fn() },
    recordReader: { dispose: done },
  } as unknown as CoreServices;
}

describe("the move's stop", () => {
  it("does not return while a reading is still inside the sensor", async () => {
    let finish: (quiet: boolean) => void = () => {};
    const stopped = quiesce(
      services(() => new Promise<boolean>((resolve) => (finish = resolve))),
      () => {},
    );
    let returned = false;
    void stopped.then(() => (returned = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(returned).toBe(false);
    finish(true);
    await expect(stopped).resolves.toBeUndefined();
  });

  it("throws, so no copy is sent, when the reading outlasted the quota stop's limit", async () => {
    await expect(
      quiesce(
        services(async () => false),
        () => {},
      ),
    ).rejects.toThrow(HOME_MOVE_WORDS.quotaNotQuiet());
  });
});
