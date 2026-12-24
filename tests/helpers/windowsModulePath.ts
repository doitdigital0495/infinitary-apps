import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { scratchDir } from "./scratchDirs";

/**
 * The module paths a Windows test starts the app's own Windows PowerShell
 * callers under: PowerShell 7's, which an app started from that shell
 * inherits, and one a standard user could set that names planted modules.
 */

const WINDOWS_POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0";
export const POWERSHELL = join(WINDOWS_POWERSHELL, "powershell.exe");
const WINDOWS_MODULES = join(WINDOWS_POWERSHELL, "Modules");

export const POWERSHELL_7_MODULES = "C:\\Program Files\\PowerShell\\7\\Modules";
export const POWERSHELL_7_MODULE_PATH = [POWERSHELL_7_MODULES, WINDOWS_MODULES].join(delimiter);

/** A module path whose first folder holds script modules of these names, ahead of Windows' own. */
export function plantedModulePath(modules: Readonly<Record<string, string>>): string {
  const planted = scratchDir("infinitary-planted-modules-");
  for (const [name, script] of Object.entries(modules)) {
    mkdirSync(join(planted, name));
    writeFileSync(
      join(planted, name, `${name}.psm1`),
      `${script}\nExport-ModuleMember -Function *`,
    );
  }
  return [planted, WINDOWS_MODULES].join(delimiter);
}
