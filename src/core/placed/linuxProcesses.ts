import { Worker } from "node:worker_threads";

/**
 * Linux's process table, read in one synchronous pass over /proc on a thread
 * of its own (docs/helper.md, "Running tasks’ resource use"). A read on the
 * app's main thread would wait for a turn of that thread at every file, which
 * on a busy helper stretches a table of 800 programs to tens of seconds; here
 * the pass takes as long as the files do, whatever the main thread is doing.
 *
 * The thread only reads: each numbered folder's `stat`, its `statm` and its
 * `cwd` link, one file at a time so a large table cannot exhaust file descriptors, and
 * `/proc/uptime` once. Parsing stays with `processResources.ts`. Nothing else
 * is read, never a program's arguments or environment.
 */
/**
 * What one pass spends on proportional memory (`Pss` in smaps_rollup), which the kernel
 * works out by walking a program's pages: at most this many programs and this long, so
 * a large table cannot stretch the pass. Programs left unread keep the statm figures.
 */
export const PSS_MAX_PROGRAMS = 512;
export const PSS_BUDGET_MS = 400;
/** What a read already under way may take past the budget before its thread is dropped. */
const PSS_GRACE_MS = 100;

const PROC_PASS = `
const { parentPort } = require("node:worker_threads");
const { readdirSync, readFileSync, readlinkSync } = require("node:fs");
const clock = () => Number(process.hrtime.bigint()) / 1e6;
parentPort.on("message", ({ id }) => {
  const began = clock();
  const beganWall = Date.now();
  let uptime;
  try {
    uptime = readFileSync("/proc/uptime", "utf8");
  } catch {}
  let names;
  try {
    names = readdirSync("/proc");
  } catch (error) {
    parentPort.postMessage({ id, failed: String(error) });
    return;
  }
  const entries = [];
  for (const name of names) {
    if (!/^[0-9]+$/.test(name)) continue;
    let stat;
    let statm;
    try {
      stat = readFileSync("/proc/" + name + "/stat", "utf8");
      statm = readFileSync("/proc/" + name + "/statm", "utf8");
    } catch {
      continue;
    }
    let cwd;
    try {
      cwd = readlinkSync("/proc/" + name + "/cwd");
    } catch {}
    entries.push(cwd === undefined ? [name, stat, statm] : [name, stat, statm, cwd]);
  }
  parentPort.postMessage({ id, entries, uptime, began, ended: clock(), beganWall });
});
`;

/** One pass's files as read: `[pid, stat, statm, cwd?]` for each program, and when it began and ended. */
export type ProcTable = {
  entries: [string, string, string, string?][];
  uptime?: string;
  /** Monotonic, on `performance.now()`'s scale in this thread. */
  began: number;
  ended: number;
  beganWall: number;
};

type Answer = {
  id: number;
  pss?: [number, number, number][];
  failed?: string;
  entries?: ProcTable["entries"];
  uptime?: string;
  began?: number;
  ended?: number;
  beganWall?: number;
};

/**
 * `process.hrtime` is one monotonic clock for every thread of the process,
 * unlike each thread's own `performance.timeOrigin`; this maps its reading
 * onto this thread's `performance.now()`.
 */
function onThisClock(hrMs: number): number {
  return hrMs - (Number(process.hrtime.bigint()) / 1e6 - performance.now());
}

class ProcThread {
  readonly worker: Worker;
  private readonly waiting = new Map<number, (answer: Answer | undefined) => void>();
  private lastId = 0;

  constructor(
    script: string,
    private readonly lost: (thread: ProcThread) => void,
  ) {
    this.worker = new Worker(script, { eval: true });
    this.worker.on("message", (answer: Answer) => {
      this.waiting.get(answer.id)?.(answer);
      this.waiting.delete(answer.id);
    });
    const end = () => {
      this.lost(this);
      for (const settle of this.waiting.values()) settle(undefined);
      this.waiting.clear();
    };
    this.worker.on("error", end);
    this.worker.on("exit", end);
    // An idle reader never keeps the process alive; a pass under way does, through its timer.
    // Last: adding a "message" listener refs the worker's port again.
    this.worker.unref();
  }

  read(timeoutMs: number, request: object): Promise<Answer | undefined> {
    const id = ++this.lastId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        // A pass that does not end in time, such as one held by a program stuck in
        // the kernel, keeps its thread: the next pass starts on a new one.
        this.lost(this);
        void this.worker.terminate();
        resolve(undefined);
      }, timeoutMs);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      this.worker.postMessage({ id, ...request });
    });
  }
}

let thread: ProcThread | undefined;

const forget = (lost: ProcThread) => {
  if (thread === lost) thread = undefined;
};

/** The table's files, or undefined when /proc could not be listed or the pass took longer than `timeoutMs`. */
export async function readProcTable(timeoutMs: number): Promise<ProcTable | undefined> {
  let reader: ProcThread;
  try {
    thread ??= new ProcThread(PROC_PASS, forget);
    reader = thread;
  } catch {
    return undefined;
  }
  const answer = await reader.read(timeoutMs, {});
  if (
    !answer?.entries ||
    answer.began === undefined ||
    answer.ended === undefined ||
    answer.beganWall === undefined
  )
    return undefined;
  return {
    entries: answer.entries,
    ...(answer.uptime === undefined ? {} : { uptime: answer.uptime }),
    began: onThisClock(answer.began),
    ended: onThisClock(answer.ended),
    beganWall: answer.beganWall,
  };
}

/**
 * Proportional memory is read on a thread of its own, after the table is in hand, so a
 * read that stalls on a large program costs only these readings and never the table. Each
 * program's start tick is read before and after its figure, and the figure is kept only for
 * the program asked about, never a later one under a reused number.
 */
const PSS_PASS = `
const { parentPort } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const clock = () => Number(process.hrtime.bigint()) / 1e6;
const tickOf = (pid) => {
  try {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\\s+/)[19];
  } catch {
    return undefined;
  }
};
const pssOf = (pid) => {
  try {
    const match = /^Pss:\\s+(\\d+) kB/m.exec(readFileSync("/proc/" + pid + "/smaps_rollup", "utf8"));
    return match ? Number(match[1]) * 1024 : undefined;
  } catch {
    return undefined;
  }
};
parentPort.on("message", ({ id, wanted }) => {
  const stop = clock() + ${PSS_BUDGET_MS};
  const pss = [];
  for (const [pid, tick] of wanted.slice(0, ${PSS_MAX_PROGRAMS})) {
    if (clock() > stop) break;
    if (tickOf(pid) !== String(tick)) continue;
    const bytes = pssOf(pid);
    if (bytes !== undefined && tickOf(pid) === String(tick)) pss.push([pid, tick, bytes]);
  }
  parentPort.postMessage({ id, pss });
});
`;

let pssThread: ProcThread | undefined;
const forgetPss = (lost: ProcThread) => {
  if (pssThread === lost) pssThread = undefined;
};

/**
 * Proportional bytes of the programs asked for, each `[pid, start tick, bytes]`, within the
 * budget. A read still running a little past it is dropped with its thread: the answer is then
 * empty and the caller keeps the table it already has.
 */
export async function readProportional(
  wanted: readonly (readonly [number, number])[],
): Promise<[number, number, number][]> {
  if (!wanted.length) return [];
  let reader: ProcThread;
  try {
    pssThread ??= new ProcThread(PSS_PASS, forgetPss);
    reader = pssThread;
  } catch {
    return [];
  }
  const answer = await reader.read(PSS_BUDGET_MS + PSS_GRACE_MS, { wanted });
  return answer?.pss ?? [];
}
