import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POLKIT_ACTION } from "../../src/main/host/linuxPolkitProbe";
import { scratchDir } from "./scratchDirs";

/** One run of a stand-in: the program, the process that started it, and its arguments. */
export type PolkitRun = { program: string; parent: number; args: string };

/**
 * polkit's and logind's commands on a computer whose answers a test changes
 * as it goes. The answers are real polkitd 124's for an installed action that
 * a local rule allows, and systemd 255's for a seat that can show a desktop,
 * reached over SSH, until `answer` gives another exit code or output.
 */
export function polkitStandIns() {
  const dir = scratchDir("polkit-stand-ins-");
  const log = join(dir, "runs");
  writeFileSync(log, "");
  const answer = (name: string, code: number, stdout = "") => {
    writeFileSync(join(dir, `${name}.out`), stdout);
    writeFileSync(join(dir, `${name}.code`), String(code));
  };
  const program = (name: string, key: string) => {
    const path = join(dir, name);
    writeFileSync(
      path,
      `#!/bin/sh
printf '%s %s %s\\n' ${name} "$PPID" "$*" >> '${log}'
while [ -e '${path}.held' ]; do sleep 0.02; done
key=${key}
cat "${dir}/$key.out"
exit "$(cat "${dir}/$key.code")"
`,
    );
    chmodSync(path, 0o755);
    return path;
  };
  const programs = {
    pkaction: program("pkaction", "pkaction"),
    pkcheck: program("pkcheck", "pkcheck"),
    // busctl's sixth argument names the method or property a reading asks for.
    busctl: program("busctl", '"$6"'),
  };
  answer("pkaction", 0, `${POLKIT_ACTION}\n`);
  answer("pkcheck", 0);
  answer("ListSeats", 0, 'a(so) 1 "seat0" "/org/freedesktop/login1/seat/seat0"\n');
  answer("CanGraphical", 0, "b true\n");
  answer("Remote", 0, "b true\n");
  const runs = (name?: string): PolkitRun[] =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [ran = "", parent = "", ...args] = line.split(" ");
        return { program: ran, parent: Number(parent), args: args.join(" ") };
      })
      .filter((run) => !name || run.program === name);
  return {
    programs,
    answer,
    runs,
    /** Each run of this program started from now on waits until the returned release. */
    hold: (name: keyof typeof programs) => {
      const held = `${programs[name]}.held`;
      writeFileSync(held, "");
      return () => rmSync(held, { force: true });
    },
  };
}
