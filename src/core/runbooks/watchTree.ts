import { type FSWatcher, readdirSync, watch } from "node:fs";
import { join } from "node:path";
import { hostPlatform } from "../platform";

/**
 * Hears any change under `root`; throws when it cannot be watched.
 *
 * On Linux each folder has a watch of its own, since Node's recursive watch
 * there follows single files: it hears nothing of a folder swapped by two
 * renames, nor of a file's later edits once an editor saved it by a rename.
 * A folder made after the watch began has none, so there the owner closes
 * this watch at the first change and starts another before it reads again
 * (`endsAtChange`).
 */
export function watchTree(
  root: string,
  changed: () => void,
  failed: () => void,
): { close: () => void; endsAtChange: boolean } {
  const watchers: FSWatcher[] = [];
  const close = () => {
    for (const watcher of watchers) watcher.close();
  };
  const add = (dir: string, recursive: boolean) => {
    const watcher = watch(dir, { recursive }, changed);
    watcher.on("error", failed);
    watcher.unref();
    watchers.push(watcher);
  };
  if (hostPlatform() !== "linux") {
    add(root, true);
    return { close, endsAtChange: false };
  }
  const walk = (dir: string) => {
    // Watched before it is listed, so a folder made in between is heard.
    add(dir, false);
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) walk(join(dir, entry.name));
  };
  try {
    walk(root);
  } catch (error) {
    close();
    throw error;
  }
  return { close, endsAtChange: true };
}
