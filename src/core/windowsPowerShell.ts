import { join, win32 } from "node:path";

/** Windows' own PowerShell, by its path, so a different one earlier on the search path never answers. */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** PowerShell's `-EncodedCommand`: the script in UTF-16LE, base64. */
export function encodedCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/**
 * The environment every Windows PowerShell the app runs for itself starts
 * with: the host's, less what could change its answer without an
 * administrator - the .NET profiler variables, which load a DLL of their
 * choosing into it, and a module path that would choose where its cmdlets load
 * from, pinned to Windows' own modules folder. An app started from PowerShell 7
 * inherits that shell's module path, whose `Get-Acl` and
 * `Get-AuthenticodeSignature` Windows PowerShell finds and cannot load.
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
