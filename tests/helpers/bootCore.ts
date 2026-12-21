import { rmSync } from "node:fs";
import { afterAll, beforeAll } from "vitest";
import { type Core, startCore } from "../../src/core/index";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { fakeHost, quotaFixture } from "./bootedCore";
import { scratchDir } from "./scratchDirs";

/**
 * What core.projects.test.ts and core.panels.test.ts each boot once for their
 * describe block: the whole core with no Electron in the process, disposed
 * after it. `booted` hears the core and its shell once it starts.
 */
export function bootCore(booted: (core: Core, shell: ReturnType<typeof fakeHost>) => void): void {
  let userDataDir: string;
  let core: Core;
  let shell: ReturnType<typeof fakeHost>;

  beforeAll(async () => {
    userDataDir = scratchDir("infinitary-core-");
    // The same isolation e2e uses: no pi.dev catalog fetch, quota off files.
    process.env.PI_OFFLINE = "1";
    quotaFixture("infinitary-core-quota-", [
      {
        provider: "codex",
        label: "Codex",
        status: "ok",
        stale: false,
        windows: [{ id: "weekly", label: "weekly", percentRemaining: 62 }],
      },
    ]);
    shell = fakeHost(userDataDir);
    core = await startCore(shell.host);
    booted(core, shell);
  }, 60_000);

  afterAll(async () => {
    // Keep userData until the core has shut down and its background writes
    // have landed: removing it under a late write fails with ENOTEMPTY.
    await core?.dispose();
    await core?.services.workspace.poolSettled();
    await core?.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    rmSync(userDataDir, { recursive: true, force: true });
    delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
  });
}
