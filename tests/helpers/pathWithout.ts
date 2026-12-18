import { existsSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { scratchDir } from "./scratchDirs.ts";

/** Installed Linux launcher names hidden from test search paths so no-package tests stay on scratch copies. */
export const INSTALLED_APP_NAMES = ["infinitary", "firstmate-3000"] as const;

const shadows = new Map<string, string>();

/**
 * Returns `pathValue` with any directory containing one of `omit` replaced by a
 * scratch directory symlinking every other entry in that directory. Directories
 * without any omitted name stay untouched.
 */
export function pathWithout(
  pathValue: string,
  omit: readonly string[] = INSTALLED_APP_NAMES,
): string {
  if (!pathValue || omit.length === 0) return pathValue;
  const omitted = new Set(omit);
  const omitKey = [...omitted].sort().join("\0");
  return pathValue
    .split(delimiter)
    .map((dir) => {
      if (!dir || !omit.some((name) => existsSync(join(dir, name)))) return dir;
      let real = dir;
      try {
        real = realpathSync(dir);
      } catch {
        // Keep the original path if canonicalizing a transient entry fails.
      }
      const key = `${real}\0${omitKey}`;
      const cached = shadows.get(key);
      if (cached && existsSync(cached)) return cached;
      const shadow = scratchDir("infinitary-path-without-");
      for (const entry of readdirSync(real)) {
        if (omitted.has(entry)) continue;
        symlinkSync(join(real, entry), join(shadow, entry));
      }
      shadows.set(key, shadow);
      return shadow;
    })
    .join(delimiter);
}
