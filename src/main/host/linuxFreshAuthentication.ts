import { readFile } from "node:fs/promises";
import type { HostChildSpawner } from "@core/host";
import type { SecretsDesktop } from "@shared/secrets";
import { hostPlatform } from "../../core/platform";
import type { FreshAuthentication } from "../../core/secrets/approvals";
import { helperPolkit } from "./linuxPolkitHelper";
import {
  desktopOutOfReach,
  POLKIT_ACTION,
  type PolkitProbes,
  type PolkitPrograms,
  runPolkit,
  systemPolkit,
} from "./linuxPolkitProbe";

/**
 * Fresh system authentication on Linux (docs/secrets.md, "Trusted
 * approvals"): polkit asks the person, through their desktop's own
 * authentication agent, to confirm with their password for the action
 * `app.infinitary.secrets.approve`, whose policy keeps no confirmation
 * (`auth_self`, never `auth_self_keep`). Only polkit's yes - pkcheck's exit 0 -
 * confirms; no agent, a dismissed dialog, a policy that is not installed, or
 * any failure approves nothing. The computer counts as able to confirm only
 * where polkit would ask this process's session at all, and where that
 * session has an authentication agent to ask through.
 *
 * A reading of whether it could confirm is shared and kept for a moment; a
 * confirmation is asked of polkit every time, from this process, and nothing
 * keeps its answer.
 */

export { POLKIT_ACTION };

/** Long enough to serve the reads of one view or card, short enough that a person who starts an agent sees it at once. */
export const READING_KEPT_MS = 5_000;

type PolkitReadings = {
  available: () => Promise<boolean>;
  desktop: () => Promise<SecretsDesktop | undefined>;
  /** The next read asks again, and an answer still on its way is kept for nobody. */
  forget: () => void;
};

const system = systemPolkit();
let probes: PolkitProbes = system;
/** One for the whole app, so a confirmation that failed anywhere makes every later reading new. */
const shared = readingsOf({
  available: (subject) => probes.available(subject),
  desktop: () => probes.desktop(),
});

/**
 * Runs the readings' commands from a process `spawner` makes: starting a
 * program copies the starting process's memory map, which held the app's
 * main thread longer the more memory it had. Confirming never goes there.
 */
export function installPolkitHelper(spawner: HostChildSpawner): void {
  probes = helperPolkit(spawner, system);
}

/** `programs` names the commands outright, for a test's stand-ins, with readings of their own. */
export function createLinuxFreshAuthentication(
  programs?: PolkitPrograms,
): (FreshAuthentication & { desktop: PolkitReadings["desktop"] }) | undefined {
  if (hostPlatform() !== "linux") return undefined;
  const polkit = programs ? systemPolkit(programs) : system;
  const readings = programs ? readingsOf(polkit) : shared;
  return {
    available: readings.available,
    desktop: readings.desktop,
    confirm: async (_reason, signal) => {
      const confirmed = await askPolkit(await polkit.programs(), signal);
      if (!confirmed) readings.forget();
      return confirmed;
    },
  };
}

async function askPolkit(
  found: PolkitPrograms | undefined,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const subject = await thisProcess();
  if (!found || !subject) return false;
  const args = [
    "--action-id",
    POLKIT_ACTION,
    "--process",
    subject,
    // Ordinary app processes cannot supply polkit details. The trusted app
    // card names the exact use; the installed policy supplies the native message.
    "--allow-user-interaction",
  ];
  // Ending pkcheck takes it off the bus, and polkit then tells the authentication agent to cancel.
  const { code } = await runPolkit(found.pkcheck, args, 0, signal);
  return code === 0;
}

/** Why polkit cannot reach this computer's own desktop; `busctl` names the command outright for a test's stand-in. */
export function linuxDesktop(busctl?: string): () => Promise<SecretsDesktop | undefined> {
  return busctl ? () => desktopOutOfReach(busctl) : shared.desktop;
}

function readingsOf(from: PolkitProbes): PolkitReadings {
  const available = briefly(async () => {
    const subject = await thisProcess();
    return subject ? from.available(subject) : false;
  });
  const desktop = briefly(from.desktop);
  return {
    available: available.read,
    desktop: desktop.read,
    forget: () => {
      available.forget();
      desktop.forget();
    },
  };
}

/** One read at a time, shared by everyone who asks meanwhile, its answer kept `READING_KEPT_MS` from its arrival. */
function briefly<T>(ask: () => Promise<T>): { read: () => Promise<T>; forget: () => void } {
  let held: { answer: Promise<T>; until: number } | undefined;
  return {
    read: () => {
      if (held && performance.now() < held.until) return held.answer;
      const asked = { answer: ask(), until: Number.POSITIVE_INFINITY };
      held = asked;
      asked.answer.then(
        () => {
          asked.until = performance.now() + READING_KEPT_MS;
        },
        () => {
          if (held === asked) held = undefined;
        },
      );
      return asked.answer;
    },
    forget: () => {
      held = undefined;
    },
  };
}

/**
 * polkit's subject: this process by id, start time and user, so the answer
 * cannot be meant for another process that later takes the same id.
 */
async function thisProcess(): Promise<string | undefined> {
  try {
    const stat = await readFile(`/proc/${process.pid}/stat`, "utf8");
    // The command name sits in parentheses and may hold spaces; the fields after it start at field 3.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const startTime = fields[22 - 3];
    const uid = process.getuid?.();
    if (!startTime || !/^\d+$/.test(startTime) || uid === undefined) return undefined;
    return `${process.pid},${startTime},${uid}`;
  } catch {
    return undefined;
  }
}
