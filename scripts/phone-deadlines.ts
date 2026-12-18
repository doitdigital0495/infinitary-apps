/** INF-5387's plan, piece 1: every command the phone check runs has a deadline on the load clock, clean-up on a frozen
 * simulator included. A command past it is ended with its processes, what it waited on is kept in the evidence, and
 * the check fails naming it. Nothing is retried. A screenshot that froze one simulator held a part's restart of its
 * test program, and with it the whole job, for 3 hours 50 minutes, until GitHub's own step limit (run 44682920550). */
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { budgetTimer, type DeadlineTimer, phoneClockPace } from "../tests/helpers/budgets.ts";

/** A simulator-control command or any other small one: `simctl`, `plutil`, `ps`, `sample`. The longest such command the
 * 3-hour check's own evidence shows (a photo import, about 106 seconds between its logs) doubled and rounded up. */
export const PHONE_COMMAND_BUDGET_MS = 4 * 60_000;
/** Building the app for testing, measured at 2.0 to 2.4 minutes on the phone Macs. */
export const PHONE_BUILD_BUDGET_MS = 10 * 60_000;
/** The phone's Swift package tests, measured at 0.7 to 1.1 minutes on the phone Macs. */
export const PHONE_PACKAGE_TESTS_BUDGET_MS = 5 * 60_000;
/** The least a part is given, however short its recorded time: its app's start and its own test home. */
export const PHONE_PART_BUDGET_FLOOR_MS = 3 * 60_000;
/** INF-12060: what a part's `xcodebuild` has left once every test it selected has ended. On the phone Macs it printed
 * its last line 0.3 to 0.8 seconds after a passed test ended (twelve iPhone parts, run 48717586309) and 6.1 seconds
 * after a failed one (run 48669516378): after a failure in an async test XCTest exits its test program with code 75, and
 * xcodebuild starts that program once more before it can finish. On a simulator whose screen froze, that start never
 * returns, and the part waited eight more minutes for its own deadline. A minute is about ten times the longest
 * wrap-up seen. */
export const PHONE_WRAP_UP_BUDGET_MS = 60_000;

/** INF-5387's plan, piece 2, and INF-5546: the recorded minutes (`scripts/phone-part-times.json`) one job of a manual
 * request holds at most, each device past its first counted as `PHONE_DEVICE_START_MS` (`phoneJobMs`). The recorded
 * times come from a full gate that ran two simulators at once. A job may land on a phone Mac with one simulator, which
 * runs its parts one after another at up to 1.08 of their recorded minutes (a job of twelve short iPhone parts, run
 * 44868118991; a job of six long ones ran at 0.69). Its gate step also builds the app for up to 3.1 minutes, starts
 * the first part about a minute late and cleans up. INF-6058: it also starts no part until the simulator's wallpaper
 * prewarm has finished, which on the phone Macs came 1.1 and 2.0 minutes after the build ended (runs 44868828667 and
 * 44965884426). So a job of 20 recorded minutes ends near 27.7 minutes there (20 × 1.08 + 3.1 + 1 + 2.0), inside the
 * gate step's 30-minute limit (`PHONE_JOB_LIMITS`), and sooner on a phone Mac with two simulators. The first job's
 * package tests add about a minute, which its Mac part, counted here though it runs beside the simulators, covers.
 * INF-6039's plan, part 1: in a request dealt into several jobs, the first job builds the app in a step of its own
 * before its gate and uploads it for the others, and its gate and theirs skip the build when they take it.
 * On a Mac with a pace (`phoneMacPace`) each cost counted here, a pass or a later device's start, takes about that many
 * times its minutes, so the same dealing fits the limits `phoneJobMinutes` paces for it.
 * INF-6234's plan: raised from 14 recorded minutes to 20, since about 40% of each job is start-up and clean-up and the
 * phone Macs were nearly full at peak, so fewer, longer jobs finish a check sooner. */
export const PHONE_JOB_BUDGET_MS = 20 * 60_000;
/** INF-5546: what each device past a job's first adds on a phone Mac with one simulator, which starts a device only
 * after the last one's parts end: deleting that simulator and starting the next took 40 to 72 seconds, and the new
 * device's first part ran about a minute past its recorded time (runs 44868118991 and 44868828667). INF-6058 adds a
 * minute for the new simulator's wallpaper prewarm, which its first part now waits for: on the phone Macs a later
 * device's start, that wait included, took 1.8 and 2.3 minutes, and its first part then ran inside its recorded time
 * (run 45005056719). */
export const PHONE_DEVICE_START_MS = 3 * 60_000;

/** The minutes phone.yml stops a dealt job's steps at on the phone Macs: the job (`job`), its gate step (`gate`), the
 * build the first of several jobs makes for the others before its gate (`build`, INF-6039's plan, part 1, measured at
 * 2.4 to 3.8 minutes) and the unsigned Tailscale build of a job holding that part (`tailscale`, INF-9620 part 2). A job of
 * `PHONE_JOB_BUDGET_MS` ends its gate near 27.7 minutes (above), inside the gate's 30; setup and the evidence upload add
 * about 3, so the job is stopped at 34, and the first of several gets the build's minutes more, so its gate's 30 still
 * ends inside it. The gate stops first, so an over-long one fails its job, whose results, cleanup and evidence upload
 * still run. */
export const PHONE_JOB_LIMITS = { job: 34, gate: 30, build: 12, tailscale: 15 } as const;

/** A dealt job's limits in minutes, as phone.yml reads them from its matrix entry. */
export type PhoneJobMinutes = { job: number; gate: number; build: number; tailscale: number };

/** `PHONE_JOB_LIMITS` on a Mac of `pace` (`phoneMacPace`), each rounded up to a whole minute; `builds`, the first job of
 * several, which builds for the others before its gate, gets the build's minutes more. */
export function phoneJobMinutes({ builds, pace }: { builds: boolean; pace: number }): PhoneJobMinutes {
  const paced = (minutes: number) => Math.ceil(minutes * pace);
  return {
    job: paced(PHONE_JOB_LIMITS.job) + (builds ? paced(PHONE_JOB_LIMITS.build) : 0),
    gate: paced(PHONE_JOB_LIMITS.gate),
    build: paced(PHONE_JOB_LIMITS.build),
    tailscale: paced(PHONE_JOB_LIMITS.tailscale),
  };
}

/** A phone Mac's pace, from the repository variable `PHONE_MAC_PACE`: how many of its own minutes the phone check's
 * work takes for each minute it took on the phone Macs whose recorded times every budget and limit here counts. Unset,
 * it is 1. A Mac with a pace stops each dealt job's steps at that many times their minutes (`phoneJobMinutes`) and
 * waits that many times each gate deadline (`startPhoneLoadClock`) and XCTest's per-test allowance. GitHub's free
 * standard Mac with Xcode 27 and three processors built the app in 9.4 minutes where the phone Macs take 2.0 to 2.4,
 * started a simulator and ended its wallpaper prewarm in 9.3 where they take 1.8 to 2.3, and ran join-read past 14
 * minutes where it recorded 4.2 (run 50290201170), so the gate's 30 minutes, join-read's own deadline and its 600-second
 * XCTest allowance each stopped it there. Anything but a number of at least 1 is refused, naming what passes. */
export function phoneMacPace(text: string | undefined): number {
  const written = text?.trim() ?? "";
  if (!written) return 1;
  const pace = /^\d+(\.\d+)?$/.test(written) ? Number(written) : Number.NaN;
  if (!(pace >= 1))
    throw new Error(`PHONE_MAC_PACE is ${JSON.stringify(text)}: set it to a number of at least 1, such as 4 for a Mac that `
      + "takes four times the recorded minutes, or leave it unset for the phone Macs they were recorded on");
  return pace;
}

export const phoneMinutes = (ms: number): string => (ms / 60_000).toFixed(1);

/** On a Mac with a pace, what a failure adds to a deadline's minutes: the minutes it waited there. */
const atPace = (budget: number): string => {
  const pace = phoneClockPace();
  return pace === 1 ? "" : `, ${phoneMinutes(budget * pace)} minutes at this Mac's pace of ${pace}`;
};

/** A part's recorded time, from each part's longer device time; a part with no recorded time counts as the median
 * recorded part, and with no record at all as nothing. */
export function recordedPartMs(part: string, times: ReadonlyMap<string, number> | undefined): number {
  const recorded = [...(times?.values() ?? [])].toSorted((a, b) => a - b);
  return times?.get(part) ?? recorded[Math.floor(recorded.length / 2)] ?? 0;
}

/** A part's deadline: twice its recorded time (`scripts/phone-part-times.json`, `recordedPartMs`), and at least the
 * floor. XCTest's per-test allowance is this too. */
export function phonePartBudget(part: string, times: ReadonlyMap<string, number> | undefined): number {
  return Math.max(2 * recordedPartMs(part, times), PHONE_PART_BUDGET_FLOOR_MS);
}

/** The deadline of one command `run` starts, unless its caller names its own, as a part's test does. */
export function phoneCommandBudget(command: string, args: readonly string[]): number {
  const name = basename(command);
  if (name === "xcodebuild" && args.includes("build-for-testing")) return PHONE_BUILD_BUDGET_MS;
  if (name === "swift" && args[0] === "test") return PHONE_PACKAGE_TESTS_BUDGET_MS;
  return PHONE_COMMAND_BUDGET_MS;
}

/** How a command is named when it passes its deadline: the program and what it was asked to do, never a path. */
export function phoneCommandName(command: string, args: readonly string[]): string {
  const name = basename(command);
  const words = args.filter((arg) => /^[a-z][a-z_-]*$/.test(arg));
  if (name === "xcodebuild")
    return [name, args.find((arg) => ["build-for-testing", "test-without-building"].includes(arg)) ?? args[0] ?? ""].join(" ").trim();
  return [name, ...words.slice(0, name === "xcrun" ? 2 : 1)].join(" ");
}

/** A deadline that passed. Its message names what passed it, its minutes, and where what it waited on is kept. */
export class PhoneDeadlinePassed extends Error {}

/** Waits for `work` within `budget` on the load clock. Past it, `late` keeps what the work waited on and ends it, and
 * the wait fails naming `name` and its minutes; the work is never started again, and its own end is not awaited.
 * `wrapUp`, a part's `xcodebuild` alone has: once `after` settles, when every test it selected has ended, the work
 * has only `budget` more, and the wait fails naming that. */
export async function withinPhoneDeadline<T>(name: string, budget: number, work: Promise<T>,
  late: () => Promise<string | undefined>, wrapUp?: { after: Promise<unknown>; budget: number }): Promise<T> {
  const timers: DeadlineTimer[] = [];
  let settled = false;
  const passed = new Promise<string>((resolve) => {
    timers.push(budgetTimer(() => resolve(`its ${phoneMinutes(budget)}-minute deadline${atPace(budget)}`), budget));
    const ending = wrapUp;
    if (ending) void ending.after.then(() => {
      if (!settled) timers.push(budgetTimer(() => resolve(`${phoneMinutes(ending.budget)} minutes of its last test's end${
        atPace(ending.budget)}`), ending.budget));
    }, () => {});
  });
  let missed: string;
  try {
    const first = await Promise.race([work.then((value) => ({ value })), passed]);
    if (typeof first !== "string") return first.value;
    missed = first;
  } finally {
    settled = true;
    for (const timer of timers) timer.cancel();
  }
  work.catch(() => {});
  const kept = await late().catch((error: unknown) => `what it waited on could not be kept: ${String(error)}`);
  throw new PhoneDeadlinePassed(`${name} did not finish within ${missed}, so the check `
    + `ended it and retried nothing${kept ? `; ${kept}` : ""}`);
}

type Run = (command: string, args: string[]) => Promise<string>;

/** A command for the record of a hang, itself within the command deadline; it never throws, it says what failed. */
const recordRun = (env: NodeJS.ProcessEnv): Run => (command, args) => new Promise((resolve) => {
  execFile(command, args, { env, timeout: PHONE_COMMAND_BUDGET_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
    (error, stdout, stderr) => resolve(error ? `${command} ${args[0] ?? ""} failed: ${error.message}\n${stderr}` : stdout));
});

type Process = { pid: number; ppid: number; line: string };

/** `pid` and every process under it, from one `ps` reading of this account's processes, the deepest last. */
export function phoneProcessTree(pid: number, reading: string): Process[] {
  const all = reading.split("\n").flatMap((line) => {
    const [own, parent] = line.trim().split(/\s+/).map(Number);
    return own && parent !== undefined && !Number.isNaN(parent) ? [{ pid: own, ppid: parent, line: line.trim() }] : [];
  });
  const tree = all.filter((each) => each.pid === pid);
  for (let index = 0; index < tree.length; index++)
    tree.push(...all.filter((each) => each.ppid === tree[index]!.pid && !tree.some((kept) => kept.pid === each.pid)));
  return tree;
}

/** Keeps what a command past its deadline waited on, then ends it: its processes as `ps` lists them, a sample of each,
 * and its simulator's state, in `hung-<name>.txt` and its samples beside it in `evidence`. Answers where they are. */
export async function endPhoneHang({ name, pid, evidence, simulator, env, run = recordRun(env), end = process.kill }: {
  name: string;
  pid: number | undefined;
  evidence: string;
  simulator?: string;
  env: NodeJS.ProcessEnv;
  run?: Run;
  end?: (pid: number, signal: NodeJS.Signals) => void;
}): Promise<string> {
  const file = `hung-${name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Date.now()}`;
  const tree = pid ? phoneProcessTree(pid, await run("/bin/ps", ["-A", "-o", "pid=,ppid=,stat=,etime=,comm="])) : [];
  const lines = [`${name} passed its deadline at ${new Date().toISOString()}.`, "", "Its processes (pid, parent, state, running for, program):",
    ...(tree.length ? tree.map((each) => each.line) : ["none found"])];
  await Promise.all(tree.map(async ({ pid: each }) => {
    const said = await run("/usr/bin/sample", [String(each), "3", "-mayDie", "-file", join(evidence, `${file}-${each}.sample.txt`)]);
    if (/failed:/.test(said)) lines.push(`The sample of ${each}: ${said.split("\n")[0]}`);
  }));
  if (simulator) {
    const listed = await run("xcrun", ["simctl", "list", "devices", "-j"]);
    let state = listed.split("\n")[0]!;
    try {
      const devices = Object.values((JSON.parse(listed) as { devices: Record<string, { udid: string; state: string }[]> }).devices).flat();
      state = devices.find((device) => device.udid === simulator)?.state ?? "not listed";
    } catch { /* the reading's own failure is the state */ }
    lines.push("", `Its simulator ${simulator}: ${state}`);
  }
  await writeFile(join(evidence, `${file}.txt`), `${lines.join("\n")}\n`);
  // The deepest first, so no parent restarts a child it lost.
  for (const { pid: each } of tree.toReversed()) {
    try { end(each, "SIGKILL"); } catch { /* it ended on its own */ }
  }
  return `what it waited on is in ${file}.txt`;
}
