import type { HostChildProcess, HostChildSpawner } from "../host";
import type { AxiChildMessage, AxiRunMessage } from "./protocol";

/**
 * The channel's command processes (docs/axi-commands.md, "The command
 * process"). A process runs one command at a time, since the SDK it runs
 * writes `process.exitCode`, and then waits for another, because starting
 * and ending one stops the app's own thread while the system copies its
 * memory map. One that did not end its command itself is never used again.
 *
 * A process belongs to no task: what it asks for is answered for the task of
 * the command it runs, so each message names its run and one from a run that
 * is over is dropped here, before it could be answered for the next task.
 */

/** The processes kept waiting at most: a wider burst's others end with their command. */
const WAITING_MAX = 4;
/** How long a process waits for a command before it is stopped, giving its memory back. */
const WAIT_MS = 2 * 60_000;

type Listener = {
  message: (message: AxiChildMessage) => void;
  /** The process ended before its command did. */
  exit: () => void;
};

type CommandProcess = {
  child: HostChildProcess;
  run: number;
  listener?: Listener;
  waiting?: ReturnType<typeof setTimeout>;
};

/** One command's hold on its process. */
export type CommandRun = {
  /** Answers one of the run's calls. */
  reply: (id: number, reply: unknown) => void;
  /** The command is over: `answered` when its process ended it itself and may run another. */
  end: (answered: boolean) => void;
};

export class CommandProcesses {
  private readonly all = new Set<CommandProcess>();
  /** Longest waiting first; the newest is taken, so a quiet spell ends the others. */
  private readonly waiting: CommandProcess[] = [];
  private runs = 0;
  private closed = false;

  constructor(private readonly spawner: HostChildSpawner) {}

  /** Runs one command, in a waiting process where there is one. Throws when none can start. */
  start(command: Omit<AxiRunMessage, "type" | "run">, listener: Listener): CommandRun {
    const kept = this.waiting.pop();
    const process = kept ?? this.spawn();
    clearTimeout(process.waiting);
    this.runs += 1;
    const run = this.runs;
    process.run = run;
    let current = process;
    let heard = false;
    const hears: Listener = {
      message: (message) => {
        heard = true;
        listener.message(message);
      },
      exit: () => {
        // A kept process may have ended while it waited, unseen until now. One
        // that asked for nothing had no effect on the task, so the command
        // starts afresh once.
        if (kept && !heard && current === kept && !this.closed) {
          try {
            current = this.spawn();
          } catch {
            listener.exit();
            return;
          }
          current.run = run;
          current.listener = hears;
          current.child.postMessage({ type: "run", run, ...command });
          return;
        }
        listener.exit();
      },
    };
    process.listener = hears;
    process.child.postMessage({ type: "run", run, ...command });
    return {
      reply: (id, reply) => {
        if (current.run === run) current.child.postMessage({ type: "result", run, id, reply });
      },
      end: (answered) => {
        if (current.run !== run) return;
        current.run = 0;
        current.listener = undefined;
        if (answered && this.all.has(current)) this.keep(current);
        else this.stop(current);
      },
    };
  }

  /** Stops every process; a command one was running hears its exit. */
  close(): void {
    this.closed = true;
    for (const process of this.all) {
      clearTimeout(process.waiting);
      process.child.kill();
    }
  }

  private spawn(): CommandProcess {
    if (this.closed) throw new Error("The command processes are stopped.");
    const child = this.spawner.spawn();
    const process: CommandProcess = { child, run: 0 };
    this.all.add(process);
    child.onMessage((raw) => {
      const message = raw as AxiChildMessage;
      if (message?.run === process.run) process.listener?.message(message);
    });
    child.onExit(() => {
      const listener = process.listener;
      this.forget(process);
      listener?.exit();
    });
    return process;
  }

  private keep(process: CommandProcess): void {
    if (this.closed || this.waiting.length >= WAITING_MAX) {
      this.stop(process);
      return;
    }
    process.waiting = setTimeout(() => this.stop(process), WAIT_MS);
    process.waiting.unref?.();
    this.waiting.push(process);
  }

  private stop(process: CommandProcess): void {
    this.forget(process);
    process.child.kill();
  }

  private forget(process: CommandProcess): void {
    clearTimeout(process.waiting);
    process.listener = undefined;
    this.all.delete(process);
    const place = this.waiting.indexOf(process);
    if (place >= 0) this.waiting.splice(place, 1);
  }
}
