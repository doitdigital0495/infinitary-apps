import type { HostChildProcess, HostChildSpawner } from "@core/host";
import type { SecretsDesktop } from "@shared/secrets";
import type { PolkitProbes } from "./linuxPolkitProbe";

/**
 * The process that runs the readings' commands, seen from both sides
 * (docs/secrets.md, "Trusted approvals"). It starts with the first reading and
 * stays for the next ones. It finds the trusted programs itself, so no path
 * crosses to it, only the app process polkit is asked about; and it is never
 * asked to confirm anyone.
 */
type PolkitQuestion = { read: "available"; subject: string } | { read: "desktop" };
type PolkitAnswer = { id: number; available?: boolean; desktop?: SecretsDesktop | undefined };

type Port = {
  send: (answer: PolkitAnswer) => void;
  listen: (listener: (question: PolkitQuestion & { id: number }) => void) => void;
};

/** The app starts the process as Electron's `utilityProcess`; a test forks it with plain Node. */
export function polkitPort(): Port {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort)
    return {
      send: (answer) => electronPort.postMessage(answer),
      listen: (listener) =>
        electronPort.on("message", (event) =>
          listener(event.data as PolkitQuestion & { id: number }),
        ),
    };
  const send = process.send?.bind(process);
  if (!send) throw new Error("the process that reads polkit has no parent to answer");
  return {
    send: (answer) => {
      send(answer);
    },
    listen: (listener) =>
      process.on("message", (message) => listener(message as PolkitQuestion & { id: number })),
  };
}

export function servePolkit(port: Port, probes: PolkitProbes): void {
  port.listen(async (question) => {
    const { id } = question;
    port.send(
      question.read === "available"
        ? { id, available: await probes.available(question.subject) }
        : { id, desktop: await probes.desktop() },
    );
  });
}

/** Longer than the commands of one reading, each with its own limit (`READING_WITHIN_MS`): past it the process itself is stuck. */
const HELPER_WITHIN_MS = 90_000;

type Helper = {
  process: HostChildProcess;
  waiting: Map<number, (answer: PolkitAnswer | undefined) => void>;
};

/**
 * A reading whose process could not start or be asked, ended or got stuck is
 * taken by `here` instead, and the next one starts a new process.
 */
export function helperPolkit(spawner: HostChildSpawner, here: PolkitProbes): PolkitProbes {
  let helper: Helper | undefined;
  let last = 0;

  const lose = (lost: Helper) => {
    if (helper === lost) helper = undefined;
    for (const settle of [...lost.waiting.values()]) settle(undefined);
  };
  const drop = (dropped: Helper) => {
    lose(dropped);
    try {
      dropped.process.kill();
    } catch {
      // It ended on its own; its readings are already the app's to take.
    }
  };
  const start = (): Helper => {
    const started: Helper = { process: spawner.spawn(), waiting: new Map() };
    started.process.onMessage((message) => {
      const answer = message as PolkitAnswer;
      started.waiting.get(answer.id)?.(answer);
    });
    started.process.onExit(() => lose(started));
    return started;
  };
  const ask = (question: PolkitQuestion): Promise<PolkitAnswer | undefined> =>
    new Promise((resolve) => {
      let asked: Helper;
      try {
        asked = helper ??= start();
      } catch {
        resolve(undefined);
        return;
      }
      const id = ++last;
      const stuck = setTimeout(() => drop(asked), HELPER_WITHIN_MS);
      asked.waiting.set(id, (answer) => {
        clearTimeout(stuck);
        asked.waiting.delete(id);
        resolve(answer);
      });
      try {
        asked.process.postMessage({ id, ...question });
      } catch {
        drop(asked);
      }
    });

  return {
    available: async (subject) => {
      const answer = await ask({ read: "available", subject });
      return answer ? answer.available === true : here.available(subject);
    },
    desktop: async () => {
      const answer = await ask({ read: "desktop" });
      return answer ? answer.desktop : here.desktop();
    },
  };
}
