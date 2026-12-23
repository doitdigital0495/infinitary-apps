import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import type { HostChildProcess } from "../host";
import { CommandProcesses, type CommandRun } from "./commandProcesses";
import type { AxiChildMessage, AxiParentMessage } from "./protocol";

/**
 * INA-462's ask: commands reuse a process, and none is reused in a way that
 * lets one command reach another's task. The app's own entry never asks
 * late or dies holding a command, so the process here is a small program
 * that does so when its command says; channel.test.ts runs the real one.
 */
class Program implements HostChildProcess {
  private hear: (message: unknown) => void = () => undefined;
  private readonly exits: ((code: number | null) => void)[] = [];
  private earlier = 0;
  alive = true;

  constructor(readonly pid: number) {}

  onMessage(listener: (message: unknown) => void): void {
    this.hear = listener;
  }

  onExit(listener: (code: number | null) => void): void {
    this.exits.push(listener);
  }

  /** Ends the process; what owns it hears so later, as from the system. */
  kill(): void {
    if (!this.alive) return;
    this.alive = false;
    setImmediate(() => {
      for (const listener of this.exits) listener(null);
    });
  }

  postMessage(raw: unknown): void {
    setImmediate(() => {
      if (this.alive) this.receive(raw as AxiParentMessage);
    });
  }

  private receive(message: AxiParentMessage): void {
    const say = (said: object) => this.hear({ run: message.run, ...said });
    if (message.type === "result") {
      say({ type: "done", stdout: message.reply, exitCode: 0 });
      return;
    }
    const [what] = message.argv;
    if (what === "die") this.kill();
    else if (what === "ask") {
      this.hear({ type: "call", run: this.earlier, id: 1, command: "late" });
      say({ type: "call", id: 2, command: "own" });
    } else {
      this.earlier = message.run;
      say({ type: "done", stdout: `from ${this.pid}`, exitCode: 0 });
    }
  }
}

let children: Program[];
let processes: CommandProcesses;

beforeEach(() => {
  children = [];
  processes = new CommandProcesses({
    spawn: () => {
      const child = new Program(children.length + 1);
      children.push(child);
      return child;
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  processes.close();
});

type Ended = { stdout?: string; asked: string[] };

/** Runs a command to its end, answering what it asks; no `stdout` when its process ended first. */
function command(what: string): Promise<Ended> {
  const ended = deferred<Ended>();
  const asked: string[] = [];
  let run: CommandRun | undefined;
  run = processes.start(
    { tool: "infinitary-browser-axi", argv: [what], bin: "", cwd: "", version: "test" },
    {
      message: (message: AxiChildMessage) => {
        if (message.type === "call") {
          asked.push(message.command);
          run?.reply(message.id, "answered");
          return;
        }
        run?.end(true);
        ended.resolve({ stdout: message.stdout, asked });
      },
      exit: () => {
        run?.end(false);
        ended.resolve({ asked });
      },
    },
  );
  return ended.promise;
}

it("drops what an earlier command asks for once its process runs another", async () => {
  await command("answer");
  expect(await command("ask")).toEqual({ stdout: "answered", asked: ["own"] });
  expect(children).toHaveLength(1);
});

it("starts a command again in a new process when its waiting one had ended", async () => {
  expect((await command("answer")).stdout).toBe("from 1");
  // Its exit is not heard yet when the next command is handed to it.
  children[0]?.kill();
  expect((await command("answer")).stdout).toBe("from 2");
  expect((await command("answer")).stdout).toBe("from 2");
});

it("starts a command again only once, and never one that ended its process itself", async () => {
  await command("answer");
  expect(await command("die")).toEqual({ asked: [] });
  expect(children).toHaveLength(2);
  expect((await command("answer")).stdout).toBe("from 3");
});

it("keeps four processes waiting after a burst, and none past two minutes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await Promise.all(Array.from({ length: 6 }, () => command("answer")));
  expect(children.filter((child) => child.alive)).toHaveLength(4);
  await Promise.all(Array.from({ length: 4 }, () => command("answer")));
  expect(children).toHaveLength(6);
  vi.advanceTimersByTime(2 * 60_000);
  expect(children.filter((child) => child.alive)).toHaveLength(0);
  expect((await command("answer")).stdout).toBe("from 7");
});
