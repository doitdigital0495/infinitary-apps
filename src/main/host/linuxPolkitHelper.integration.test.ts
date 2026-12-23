import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundlePolkitHelper } from "../../../tests/helpers/polkitHelperBundle";
import { polkitStandIns } from "../../../tests/helpers/polkitStandIns";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { forkChildProcess } from "../../core/sql/forkChildProcess";
import { helperPolkit } from "./linuxPolkitHelper";
import { systemPolkit } from "./linuxPolkitProbe";

// Intent: INA-466, from INA-462's measurement - starting polkit's and logind's
// commands from the app's main process held its thread, so they start from a
// small process of their own, which still runs only trusted system programs
// and whose loss never changes an answer (docs/secrets.md, "Trusted approvals").

vi.setConfig({ testTimeout: 20_000, hookTimeout: 60_000 });

const SUBJECT = "4242,1000,1000";
const started: HostChildProcess[] = [];
let entries: Awaited<ReturnType<typeof bundlePolkitHelper>>;

beforeAll(async () => {
  entries = await bundlePolkitHelper();
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const child of started.splice(0)) child.kill();
});

/** A spawner that remembers each process it starts. */
function forked(entry: string): HostChildSpawner {
  const spawner = forkChildProcess(entry);
  return {
    spawn: () => {
      const child = spawner.spawn();
      started.push(child);
      return child;
    },
  };
}

describe.skipIf(process.platform === "win32")("the process that reads polkit", () => {
  function computer() {
    const polkit = polkitStandIns();
    vi.stubEnv("POLKIT_STAND_INS", JSON.stringify(polkit.programs));
    const probes = helperPolkit(forked(entries.standIns), systemPolkit(polkit.programs));
    return { polkit, probes };
  }

  it("starts every command itself, asking about the app's process, and stays for the next reading", async () => {
    const { polkit, probes } = computer();
    polkit.answer("pkcheck", 2);
    polkit.answer("Id", 0, 's "7"\n');
    polkit.answer("RegisterAuthenticationAgent", 0);
    // polkit took the check's own agent, so the session had none to ask through.
    expect(await probes.available(SUBJECT)).toBe(false);
    expect(await probes.desktop()).toBe("remote");
    const runs = polkit.runs();
    expect(runs.map((run) => run.program)).toEqual([
      "pkaction",
      "pkcheck",
      "busctl",
      "busctl",
      "busctl",
      "busctl",
      "busctl",
    ]);
    expect(polkit.runs("pkcheck")[0]?.args).toMatch(new RegExp(`--process ${SUBJECT}$`));
    expect(started).toHaveLength(1);
    expect(new Set(runs.map((run) => run.parent))).toEqual(new Set([started[0]?.pid]));
  });

  it("answers from the app when the process ends mid-reading, then reads through a new one", async () => {
    const { polkit, probes } = computer();
    const release = polkit.hold("pkaction");
    const reading = probes.available(SUBJECT);
    await vi.waitFor(() => expect(polkit.runs()).toHaveLength(1), { timeout: 10_000 });
    started[0]?.kill();
    await vi.waitFor(() => expect(polkit.runs()).toHaveLength(2), { timeout: 10_000 });
    release();
    expect(await reading).toBe(true);
    expect(polkit.runs().at(-1)?.parent).toBe(process.pid);
    expect(await probes.available(SUBJECT)).toBe(true);
    expect(started).toHaveLength(2);
    expect(polkit.runs().at(-1)?.parent).toBe(started[1]?.pid);
  });

  it("answers from the app when no process can start", async () => {
    const spawn = () => {
      throw new Error("no process");
    };
    const probes = helperPolkit({ spawn }, systemPolkit(polkitStandIns().programs));
    expect(await probes.available(SUBJECT)).toBe(true);
    expect(await probes.desktop()).toBe("remote");
  });

  /** A process that takes no notice of anything and, having just ended, cannot be stopped either. */
  function gone(postMessage: () => void) {
    const kill = vi.fn(() => {
      throw new Error("it has ended");
    });
    const child: HostChildProcess = {
      pid: undefined,
      postMessage,
      onMessage: () => {},
      onExit: () => {},
      kill,
    };
    return { child, kill };
  }

  it("answers from the app when the process cannot be asked, and asks a new one next", async () => {
    const { child } = gone(() => {
      throw new Error("it has ended");
    });
    const spawn = vi.fn(() => child);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const probes = helperPolkit({ spawn }, systemPolkit(polkitStandIns().programs));
      expect(await probes.available(SUBJECT)).toBe(true);
      expect(await probes.desktop()).toBe("remote");
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a process that never answers and reads from the app", async () => {
    const polkit = polkitStandIns();
    const { child: mute, kill } = gone(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const probes = helperPolkit({ spawn: () => mute }, systemPolkit(polkit.programs));
      const reading = probes.available(SUBJECT);
      await vi.advanceTimersByTimeAsync(89_000);
      expect(kill).not.toHaveBeenCalled();
      expect(polkit.runs()).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(kill).toHaveBeenCalledOnce();
      expect(await reading).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // The process the app starts, over this computer's own polkit and logind
  // where it has them: these readings show no dialog.
  it("runs nothing from the person's search path", async () => {
    const dir = scratchDir("polkit-planted-");
    const ran = join(dir, "ran");
    for (const name of ["pkcheck", "pkaction", "busctl"]) {
      writeFileSync(join(dir, name), `#!/bin/sh\ntouch '${ran}'\n`);
      chmodSync(join(dir, name), 0o755);
    }
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
    vi.stubEnv("DBUS_SYSTEM_BUS_ADDRESS", "unix:path=/tmp/an-agents-bus");
    const here = vi.fn(async () => undefined);
    const probes = helperPolkit(forked(entries.system), {
      available: async () => (await here()) === undefined,
      desktop: here,
    });
    // No process has this id, so polkit confirms nobody for it.
    expect(await probes.available("999999999,1,1")).toBe(false);
    await probes.desktop();
    expect(here).not.toHaveBeenCalled();
    expect(existsSync(ran)).toBe(false);
  });
});
