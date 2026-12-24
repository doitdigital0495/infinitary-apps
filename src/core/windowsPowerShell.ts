import { win32 } from "node:path";

/**
 * The environment Windows PowerShell answers a trusted read in: the host's,
 * less what could change its answer without an administrator - the .NET
 * profiler variables, which load a DLL of their choosing into it, and a module
 * path that would choose where its cmdlets load from, pinned to Windows' own
 * modules folder. An app started from PowerShell 7 inherits that shell's
 * module path, whose `Get-Acl` Windows PowerShell finds and cannot load.
 */
export function powershellEnv(env: NodeJS.ProcessEnv, powershell: string): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (upper.startsWith("COR_") || upper.startsWith("COMPLUS_") || upper === "PSMODULEPATH")
      continue;
    kept[name] = value;
  }
  // i18n-exempt: a folder name Windows gives, never words shown to a person
  kept.PSModulePath = win32.join(win32.dirname(powershell), "Modules");
  return kept;
}
