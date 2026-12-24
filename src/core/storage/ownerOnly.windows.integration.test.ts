import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type DataFolderPrivacy, keepDataFolderPrivate } from "./ownerOnly";

// The bug this pins: started from PowerShell 7, the app handed that shell's
// module path to Windows PowerShell, whose Get-Acl then came from a module it
// could not load, so the app refused a good data folder as one it could not
// check. The check asks Windows' own modules only, whatever module path the
// app was started with, and is no less strict for it
// (docs/windows-private-files.md, "How the lists are read and written").
// Only Windows has the lists and the PowerShell that reads them.

const SYSTEM32 = "C:\\Windows\\System32";
const POWERSHELL = join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe");
const WINDOWS_MODULES = join(SYSTEM32, "WindowsPowerShell", "v1.0", "Modules");
const POWERSHELL_7_MODULES = "C:\\Program Files\\PowerShell\\7\\Modules";

/** A hosted runner's first Windows PowerShell start alone has taken over five seconds. */
const POWERSHELL_WAIT_MS = 60_000;

function icacls(...args: string[]): void {
  execFileSync(join(SYSTEM32, "icacls.exe"), args);
}

/**
 * Runs a line of Windows PowerShell on a folder with .NET alone and no cmdlet of
 * a module, so no module path can change what it reads or sets.
 */
function onFolder(folder: string, script: string): string {
  return execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: { ...process.env, CHECKED_FOLDER: folder },
  }).trim();
}

function accessList(folder: string): string {
  return onFolder(
    folder,
    "[System.IO.Directory]::GetAccessControl($env:CHECKED_FOLDER, 'Access').GetSecurityDescriptorSddlForm('Access')",
  );
}

/** A data folder every account in the PC's Users group (`BU`) can read. */
function sharedFolder(): string {
  const folder = join(scratchDir("infinitary-owner-only-"), "data");
  mkdirSync(folder);
  icacls(folder, "/grant", "*S-1-5-32-545:(OI)(CI)R");
  expect(accessList(folder)).toContain(";;;BU)");
  return folder;
}

/**
 * A folder whose list holds a conditional entry, which the check cannot read
 * whole. A list Windows refuses to show would not do: Get-Acl turns on the
 * backup privilege, so an administrator, as a hosted runner is, reads every list.
 */
function halfReadFolder(): string {
  const folder = join(scratchDir("infinitary-owner-only-"), "data");
  mkdirSync(folder);
  onFolder(
    folder,
    "$list = [System.Security.AccessControl.DirectorySecurity]::new(); " +
      "$list.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)(XA;OICI;FR;;;BU;(Member_of {SID(BA)}))', 'Access'); " +
      "[System.IO.Directory]::SetAccessControl($env:CHECKED_FOLDER, $list)",
  );
  expect(accessList(folder)).toContain("(XA;");
  return folder;
}

/**
 * A module path a standard user could set, whose module has the name of
 * Windows' own and whose Get-Acl calls every folder owner-only.
 */
function plantedModulePath(): string {
  const planted = scratchDir("infinitary-planted-modules-");
  const name = "Microsoft.PowerShell.Security";
  mkdirSync(join(planted, name));
  writeFileSync(
    join(planted, name, `${name}.psm1`),
    "function Get-Acl { @{ Sddl = 'O:BAD:P(A;OICI;FA;;;BA)' } } ; Export-ModuleMember -Function *",
  );
  return [planted, WINDOWS_MODULES].join(delimiter);
}

function check(dataDir: string): Promise<DataFolderPrivacy> {
  return keepDataFolderPrivate({
    platform: process.platform,
    dataDir,
    env: {},
    tempDir: scratchDir("infinitary-owner-only-temp-"),
  });
}

describe.runIf(process.platform === "win32")("the data folder's check on Windows", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // A PC without PowerShell 7 still runs the planted module's cases, which
  // fail on the same inherited module path.
  it.runIf(existsSync(POWERSHELL_7_MODULES))(
    "makes a shared folder owner-only when the app was started from PowerShell 7",
    async () => {
      const folder = sharedFolder();
      vi.stubEnv("PSModulePath", [POWERSHELL_7_MODULES, WINDOWS_MODULES].join(delimiter));
      expect((await check(folder)).refused).toBeNull();
      const list = accessList(folder);
      expect(list).toMatch(/^D:P/);
      expect(list).not.toContain(";;;BU)");
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "makes a shared folder owner-only though a planted module calls it owner-only already",
    async () => {
      const folder = sharedFolder();
      vi.stubEnv("PSModulePath", plantedModulePath());
      expect((await check(folder)).refused).toBeNull();
      const list = accessList(folder);
      expect(list).toMatch(/^D:P/);
      expect(list).not.toContain(";;;BU)");
    },
    POWERSHELL_WAIT_MS,
  );

  it(
    "refuses a folder whose list it cannot read whole though a planted module calls it owner-only",
    async () => {
      const folder = halfReadFolder();
      vi.stubEnv("PSModulePath", plantedModulePath());
      expect((await check(folder)).refused?.why).toBe("unread");
    },
    POWERSHELL_WAIT_MS,
  );
});
