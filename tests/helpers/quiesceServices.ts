import { vi } from "vitest";
import type { CoreServices } from "../../src/core/coreServices";

/** The services `quiesce` stops, each a stand-in but the quota stop the caller supplies. */
export function quiesceServices(quotaStop: () => Promise<boolean>) {
  const done = () => Promise.resolve();
  return {
    jobs: { disposeAll: vi.fn() },
    ticker: { stop: vi.fn() },
    corrections: undefined,
    stopWorkPresentation: vi.fn(),
    scheduler: { stop: vi.fn() },
    secrets: { dispose: vi.fn() },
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
