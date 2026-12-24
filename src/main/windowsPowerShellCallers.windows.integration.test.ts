import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DnsSdRun } from "@core/devices/dnsSd";
import { windowsFirewallReading } from "@core/devices/firewall";
import { runWindowsAnnouncement, windowsAnnounceArgs } from "@core/devices/windowsAnnounce";
import { runWindowsDnsSd } from "@core/devices/windowsDnsSd";
import { powerShellTaskLookup } from "@core/helper/windowsTask";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import {
  POWERSHELL,
  POWERSHELL_7_MODULE_PATH,
  POWERSHELL_7_MODULES,
  plantedModulePath,
} from "../../tests/helpers/windowsModulePath";
import { restartOnWindows } from "./reset/windowsRestart";
import { readSignature } from "./windowsGitSetup";

// The bug this pins: the app handed the module path it was started with to
// every Windows PowerShell it ran. Under PowerShell 7's, Windows PowerShell
// cannot load Get-AuthenticodeSignature, so Git setup refused the genuine
// installer, and a planted module could answer in place of Windows' own
// (docs/windows.md, "Windows PowerShell"). The data folder's check has its own
// test, src/core/storage/ownerOnly.windows.integration.test.ts.

/** A hosted runner's first Windows PowerShell start alone has taken over five seconds. */
const POWERSHELL_WAIT_MS = 60_000;

/** Commands the callers' scripts run, by the module Windows gives each in. */
const COMMANDS = {
  "Microsoft.PowerShell.Utility": ["New-Object", "Add-Type", "ConvertFrom-Json", "ConvertTo-Json"],
  "Microsoft.PowerShell.Management": ["Join-Path", "Get-Process", "Start-Process"],
  CimCmdlets: ["New-CimInstance", "Invoke-CimMethod"],
};

/**
 * Starts the app's module path with modules that stand in for Windows' own and
 * leave a mark once one loads; answers whether one did.
 */
function plantMarkedModules(): () => boolean {
  const mark = join(scratchDir("infinitary-planted-mark-"), "loaded");
  vi.stubEnv(
    "PSModulePath",
    plantedModulePath(
      Object.fromEntries(
        Object.entries(COMMANDS).map(([name, commands]) => [
          name,
          [
            `[System.IO.File]::WriteAllText('${mark}', '${name}')`,
            ...commands.map((command) => `function ${command} { }`),
          ].join("\n"),
        ]),
      ),
    ),
  );
  return () => existsSync(mark);
}

/** Runs one announcement or look until it ends, or until its first line when `stopOnLine`. */
function heardFrom(
  run: DnsSdRun,
  args: string[],
  stopOnLine = false,
): Promise<{ lines: string[]; finished: boolean | null }> {
  return new Promise((resolve) => {
    const lines: string[] = [];
    const running = run(args, {
      line: (line) => {
        lines.push(line);
        if (!stopOnLine) return;
        running.stop();
        resolve({ lines, finished: null });
      },
      ended: (finished) => resolve({ lines, finished }),
    });
  });
}

describe.runIf(process.platform === "win32")("the app's own Windows PowerShell", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // A PC without PowerShell 7 still runs the planted modules' cases, which
  // fail on the same inherited module path.
  it.runIf(existsSync(POWERSHELL_7_MODULES))(
    "reads a signed program's signature when the app was started from PowerShell 7",
    async () => {
      vi.stubEnv("PSModulePath", POWERSHELL_7_MODULE_PATH);
      expect(await readSignature(process.env)(POWERSHELL)).toEqual({
        status: "Valid",
        subject: expect.stringMatching(/^CN=Microsoft Windows,/),
      });
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "reads no signature on an unsigned file though a planted module calls it Git's own",
    async () => {
      const file = join(scratchDir("infinitary-unsigned-"), "Git-setup.ps1");
      writeFileSync(file, "exit 0\r\n");
      vi.stubEnv(
        "PSModulePath",
        plantedModulePath({
          "Microsoft.PowerShell.Security":
            "function Get-AuthenticodeSignature { @{ Status = 'Valid'; SignerCertificate = @{ Subject = 'CN=Johannes Schindelin' } } }",
        }),
      );
      expect(await readSignature(process.env)(file)).toEqual({ status: "NotSigned", subject: "" });
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "looks up a task with no planted module",
    async () => {
      const planted = plantMarkedModules();
      expect(await powerShellTaskLookup(process.env, "Infinitary test: no such task")).toBe("gone");
      expect(planted()).toBe(false);
    },
    POWERSHELL_WAIT_MS,
  );

  // Windows' answer is either word: a network that takes no announcement
  // still shows the call was compiled and made.
  it(
    "announces on the network with no planted module",
    async () => {
      const planted = plantMarkedModules();
      const { lines } = await heardFrom(
        runWindowsAnnouncement(),
        windowsAnnounceArgs("Infinitary test", 9),
        true,
      );
      expect(lines[0]).toMatch(/^(?:announced|refused): /);
      expect(planted()).toBe(false);
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "browses the network with no planted module",
    async () => {
      const planted = plantMarkedModules();
      const { finished } = await heardFrom(runWindowsDnsSd(), [
        "-t",
        "1",
        "-B",
        "_infinitary-test._tcp",
        "local.",
      ]);
      expect(finished).toBe(true);
      expect(planted()).toBe(false);
    },
    POWERSHELL_WAIT_MS,
  );

  // Windows always has a firewall profile in use, so a reading that names
  // none is a script that did not run.
  it(
    "reads the firewall with no planted module",
    async () => {
      const planted = plantMarkedModules();
      const reading = await windowsFirewallReading(process.execPath);
      expect(reading?.profiles.length).toBeGreaterThan(0);
      expect(planted()).toBe(false);
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "starts a program again after this one ends with no planted module",
    async () => {
      const folder = scratchDir("infinitary-restart-");
      const program = join(folder, "started.cjs");
      const started = join(folder, "started");
      writeFileSync(program, "require('node:fs').writeFileSync(process.argv[2], '')");
      const ended = spawnSync(process.execPath, ["--version"]).pid;
      const planted = plantMarkedModules();
      expect(
        await restartOnWindows({
          pid: ended,
          executable: process.execPath,
          args: [program, started],
        }),
      ).toBe(true);
      await expect.poll(() => existsSync(started), { timeout: 40_000 }).toBe(true);
      expect(planted()).toBe(false);
    },
    POWERSHELL_WAIT_MS,
  );
});
