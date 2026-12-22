import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { atUtilityQos } from "../utilityQos";

const execFileAsync = promisify(execFile);

/**
 * Rootless Docker and Podman run a container's users under spare user ids
 * lent to this account (`/etc/subuid`), so folders those users made belong
 * to ids this account may neither open nor empty. The way back needs no
 * administrator: in a user namespace that maps the lent ids, this account is
 * root over them. Only folders change owner: emptying one asks nothing of
 * its files, and a file can be a hard link whose other name lies elsewhere.
 * It enters every folder below, mounts included, so `holdsMount` goes first.
 *
 * Needs util-linux 2.38 or later and `newuidmap`. Never throws: what could
 * not be taken back is still another account's when the caller looks again.
 */
export async function takeBackFolders(folder: string): Promise<void> {
  if (hostPlatform() !== "linux") return;
  const command = atUtilityQos("unshare", [
    "--map-root-user",
    "--map-auto",
    "--",
    ...["find", folder, "-type", "d", "!", "-uid", "0", "-exec", "chown", "-fh", "0", "{}", "+"],
  ]);
  try {
    await execFileAsync(command.file, command.args, { env: hostEnv() });
  } catch (caught) {
    const said = (caught as { stderr?: string }).stderr?.trim().split("\n")[0];
    console.warn(
      `[tasks] could not take back every container folder in ${folder}:`,
      said ?? caught,
    );
  }
}

/**
 * Whether the kernel lists a mount at this folder or below it. Only its own
 * table says so for certain: a walk cannot enter another account's folder,
 * and a folder mounted from the same disk looks like any other to it. True
 * when the table cannot be read; other systems keep no such table, so a walk
 * there goes by each folder's device.
 */
export async function holdsMount(folder: string): Promise<boolean> {
  if (hostPlatform() !== "linux") return false;
  try {
    const inside = `${await realpath(folder)}/`;
    const table = await readFile("/proc/self/mountinfo", "utf8");
    return table.split("\n").some((line) => `${mountPointOf(line)}/`.startsWith(inside));
  } catch {
    return true;
  }
}

/** The fifth field, where the kernel writes a space, tab, newline and backslash as octal. */
function mountPointOf(line: string): string {
  return (line.split(" ")[4] ?? "").replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}
