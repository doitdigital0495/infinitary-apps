import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, writeFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { reachMark } from "../../../tests/helpers/reachMark";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claudeClientSpawn } from "../claude/claudeClientProcess";
import { hostEnv } from "../hostEnv";
import { JobManager } from "../jobs/jobManager";
import type { DiskTaskFolders } from "./diskFolders";
import {
  ProcessAttribution,
  type ProcessReading,
  processResources,
  readProcesses,
  readProcessPass,
  trackProportional,
} from "./processResources";
import { processRoots } from "./processRoots";
import { type ProcessWindow, ResourceSampler } from "./resourceSampler";

// Measured live case: 0.77 s on the Mac mini; a 5 s budget covers five times that reading.
vi.setConfig({ testTimeout: 5_000 });

/** INF-1621: a task's real shell and Claude-style client remain visible without a screen. No sign-in or real client. */
describe("live task process observation", () => {
  it("attributes a shell job and a client process, then releases both roots when they exit", async () => {
    const dir = scratchDir("infinitary-process-shares-");
    const ready = join(dir, "ready");
    const finish = join(dir, "finish");
    // Both waits are marks a process appends to, each watched as a file, never through
    // the folder: on macOS a folder's watch is FSEvents, which held or dropped a new
    // file's event past the whole budget while other runs churned the disk (INF-2578).
    const started = reachMark(ready);
    writeFileSync(finish, "", { flag: "wx" });
    let ended!: () => void;
    const exit = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const jobs = new JobManager({ onExit: () => ended() });
    // The child stays alive until the parent appends to finish, rather than timing a read
    // against a sleep. It watches finish as reachMark does, reading it once the watch is in place.
    const program = `const fs=require('node:fs');const memory=Buffer.alloc(4*1024*1024,1);const finish=${JSON.stringify(finish)};const watcher=fs.watch(finish);const look=()=>{if(fs.readFileSync(finish,'utf8')==='')return;console.log(memory.length);watcher.close()};watcher.on('change',look);setImmediate(()=>setImmediate(look));fs.appendFileSync(${JSON.stringify(ready)},'ready')`;
    const expectedLog = "压力";
    let logged = "";
    let finishLog = () => {};
    const decodedLog = new Promise<void>((resolve) => {
      finishLog = resolve;
    });
    const client = claudeClientSpawn({
      owner: "client",
      stderr: (data) => {
        logged += data;
        if (logged === expectedLog) finishLog();
      },
    })({
      command: process.execPath,
      args: [
        "-e",
        `const bytes=Buffer.from(${JSON.stringify(expectedLog)});process.stderr.write(bytes.subarray(0,2));setImmediate(()=>process.stderr.write(bytes.subarray(2)));process.stdin.resume();process.stdin.once('data',()=>{const hash=require('node:crypto').createHash;const start=process.cpuUsage();while(process.cpuUsage(start).user+process.cpuUsage(start).system<100000){hash('sha256').update('resource observation fixture').digest()}console.log('worked')});console.log('ready')`,
      ],
      env: hostEnv(),
      signal: new AbortController().signal,
    });
    const clientExit = new Promise<void>((resolve) => client.once("exit", () => resolve()));
    try {
      await once(client.stdout, "data");
      await decodedLog;
      expect(logged).toBe(expectedLog);
      await jobs.run({
        ownerId: "shell",
        command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(program)}`,
        cwd: dir,
        background: true,
      });
      await started;
      const before = performance.now();
      const windows: { processes: ProcessReading[] | null; window?: ProcessWindow }[] = [];
      const sampler = new ResourceSampler({
        processes: readProcessPass,
        memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
        observed: (_observation, processes, _started, window) =>
          windows.push({ processes, window }),
      });
      const observation = await sampler.read();
      console.info(
        "Live process observation",
        JSON.stringify({ durationMs: performance.now() - before, observation }),
      );
      expect(observation.status).toBe("sampled");
      if (observation.status !== "sampled" || observation.processes?.status !== "sampled")
        throw new Error("Process observation unavailable");
      for (const id of ["shell", "client"]) {
        const task = observation.processes.tasks.find((task) => task.taskId === id);
        expect(task?.processCount).toBeGreaterThan(0);
        expect(task?.residentBytes).toBeGreaterThan(0);
        expect(task?.cpuCores).toBeTypeOf("number");
      }
      // The client does a bounded amount of real hashing, measured by its own CPU clock,
      // between two OS reads; no wall-time throughput or machine-speed promise.
      const beforeWork = await readProcesses();
      const workStart = performance.now();
      const worked = once(client.stdout, "data");
      client.stdin.write("work\n");
      await worked;
      const afterWork = await readProcesses();
      if (!beforeWork || !afterWork) throw new Error("Work readings unavailable");
      const measured = processResources(
        beforeWork,
        afterWork,
        new ProcessAttribution().owners(afterWork, processRoots.read()),
        performance.now() - workStart,
      );
      if (measured.status !== "sampled") throw new Error("Work use unavailable");
      console.info("Measured hashing work", JSON.stringify(measured.tasks));
      expect(measured.tasks.find((task) => task.taskId === "client")?.cpuCores).toBeGreaterThan(0);
      // INF-1685: a refresh reuses the preceding real process endpoint, including
      // the hashing work between reads rather than only a new quarter-second slice.
      const refreshed = await sampler.read();
      expect(refreshed.status).toBe("sampled");
      expect(windows[1]?.window?.first).toBe(windows[0]?.processes);
      if (refreshed.status !== "sampled" || refreshed.processes?.status !== "sampled")
        throw new Error("Refreshed process observation unavailable");
      expect(
        refreshed.processes.tasks.find((task) => task.taskId === "client")?.cpuCores,
      ).toBeGreaterThan(0);
      console.info("Full-interval refresh proof", JSON.stringify(refreshed));
    } finally {
      appendFileSync(finish, "done");
      client.stdin.end();
      await Promise.all([exit, clientExit]);
    }
    expect([...processRoots.read().values()]).not.toContain("shell");
    expect([...processRoots.read().values()]).not.toContain("client");
  });

  /**
   * INF-2123, from the captain's "why most cards show processor use unavailable":
   * a task whose wait loop starts a new process inside a reading window keeps its
   * processor figure, counted from that process's start. Fixture: a real idle task
   * root that starts a real child doing bounded hashing between the sampler's two
   * process reads. Fails when one new process blanks the task's whole figure.
   */
  it("counts a process started inside the window from its start instead of blanking the task", async () => {
    const root = spawn(
      process.execPath,
      [
        "-e",
        `const {spawn}=require('node:child_process');process.stdin.setEncoding('utf8');process.stdin.on('data',()=>{const child=spawn(process.execPath,['-e',${JSON.stringify(
          "const hash=require('node:crypto').createHash;const start=process.cpuUsage();while(process.cpuUsage(start).user+process.cpuUsage(start).system<150000){hash('sha256').update('new process fixture').digest()}console.log('worked');process.stdin.resume()",
        )}],{stdio:['pipe','pipe','inherit']});child.stdout.pipe(process.stdout);process.stdin.once('end',()=>child.stdin.end())});console.log('ready')`,
      ],
      { env: hostEnv(), stdio: ["pipe", "pipe", "inherit"] },
    );
    const exited = once(root, "exit");
    const release = processRoots.add(root.pid ?? 0, "waiting");
    try {
      await once(root.stdout, "data");
      let readings = 0;
      let startedChild = false;
      const sampler = new ResourceSampler({
        processes: async () => {
          readings++;
          return readProcessPass();
        },
        memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
        // Between the first and last process reads, the task starts its new process.
        wait: async (ms) => {
          if (readings !== 1 || startedChild)
            return new Promise((resolve) => setTimeout(resolve, ms));
          startedChild = true;
          const worked = once(root.stdout, "data");
          root.stdin.write("start\n");
          await worked;
        },
      });
      const observation = await sampler.read();
      expect(readings).toBe(2);
      if (observation.status !== "sampled" || observation.processes?.status !== "sampled")
        throw new Error("Process observation unavailable");
      const task = observation.processes.tasks.find((task) => task.taskId === "waiting");
      console.info("New process window", JSON.stringify(task));
      expect(task?.processCount).toBe(2);
      expect(task?.cpuCores).toBeGreaterThan(0);
    } finally {
      release();
      root.stdin.end();
      await exited;
    }
  });

  /**
   * INF-4072 finding 3: a running task's test programs, left behind when their shell
   * ended, held 59 GB the memory warning blamed on programs no task owns. Fixture: a
   * real shell in a task's working copy starts a program in the background and exits,
   * so the program is reparented out of every registered tree. Fails when that
   * program's use stays in everything else.
   */
  it("counts a program its shell left behind against the task whose folder it works in", async () => {
    const work = scratchDir("infinitary-orphan-work-");
    const shell = spawn("/bin/sh", ["-c", "sleep 60 >/dev/null 2>&1 & echo $!"], {
      cwd: work,
      env: hostEnv(),
      stdio: ["ignore", "pipe", "inherit"],
    });
    let printed = "";
    shell.stdout.on("data", (data) => {
      printed += data;
    });
    await once(shell, "exit");
    const orphan = Number(printed.trim());
    expect(Number.isSafeInteger(orphan) && orphan > 0).toBe(true);
    try {
      const sample = (taskFolders?: () => DiskTaskFolders[]) =>
        new ResourceSampler({
          processes: readProcessPass,
          memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
          ...(taskFolders ? { disk: { roots: [], tasks: taskFolders } } : {}),
        }).read();
      const shares = async (taskFolders?: () => DiskTaskFolders[]) => {
        const observation = await sample(taskFolders);
        if (observation.status !== "sampled" || observation.processes?.status !== "sampled")
          throw new Error("Process observation unavailable");
        return observation.processes;
      };
      const unclaimed = await shares();
      expect(unclaimed.tasks.find((task) => task.taskId === "running-task")).toBeUndefined();
      const claimed = await shares(() => [
        {
          taskId: "running-task",
          root: work,
          work,
          temp: join(work, "temp"),
          evidence: join(work, "evidence"),
        },
      ]);
      const task = claimed.tasks.find((share) => share.taskId === "running-task");
      console.info("Left-behind program share", JSON.stringify(task));
      expect(task?.processCount).toBe(1);
      expect(task?.residentBytes).toBeGreaterThan(0);
    } finally {
      process.kill(orphan, "SIGKILL");
    }
  });
});

describe("proportional memory on Linux", () => {
  // MIKO-167 part fork-whole-tree-peak: a read gets smaps_rollup's Pss only for programs named to the
  // process reader, in the background, and joins them by number and birth stamp.
  // Two disposable programs hold 64 MiB each until killed; only one is named.
  const holder = () =>
    spawn(process.execPath, [
      "-e",
      "const m=Buffer.alloc(64*1024*1024,1);setInterval(()=>m[0]++,1000)",
    ]);
  const rowOf = async (pid: number) =>
    (await readProcessPass()).rows?.find((row) => row.pid === pid);

  async function twoHolders() {
    const started: ChildProcess[] = [];
    // Resolves once every holder has exited, with the signal each one ended by.
    const stop = async () => {
      const ended = started.map((child) =>
        // A holder that never started has no exit to wait for.
        child.pid === undefined || child.exitCode !== null || child.signalCode !== null
          ? Promise.resolve(child.signalCode)
          : once(child, "exit").then(([, signal]) => signal as NodeJS.Signals | null),
      );
      for (const child of started) child.kill();
      return Promise.all(ended);
    };
    try {
      // Each child is recorded as it starts, so a failure after the first still stops it.
      for (let n = 0; n < 2; n++) {
        const child = holder();
        // A start that fails is reported asynchronously; the wait below turns it into the failure.
        child.on("error", () => {});
        started.push(child);
      }
      // Both starts settle before either is judged, so the sibling of a failed start is stopped too.
      await Promise.all(started.map((child) => once(child, "spawn")));
      const ids = started.map((child) => child.pid);
      // Both have grown into their 64 MiB before the figure is read.
      await vi.waitFor(
        async () => {
          for (const id of ids)
            expect((await rowOf(id as number))?.residentBytes).toBeGreaterThan(60 * 1024 ** 2);
        },
        { timeout: 4_000, interval: 50 },
      );
    } catch (error) {
      await stop();
      throw error;
    }
    return { stop, namedPid: started[0]?.pid as number, otherPid: started[1]?.pid as number };
  }

  it.skipIf(process.platform !== "linux")(
    "reads it for the named program, not its neighbour",
    async () => {
      const { stop, namedPid, otherPid } = await twoHolders();
      try {
        const started = (await rowOf(namedPid))?.started;
        if (!started) throw new Error("the named holder is in the table");
        trackProportional([{ pid: namedPid, started }]);
        await vi.waitFor(
          async () =>
            expect((await rowOf(namedPid))?.proportionalBytes).toBeGreaterThan(60 * 1024 ** 2),
          { timeout: 4_000, interval: 50 },
        );
        const neighbour = await rowOf(otherPid);
        expect(neighbour).toBeDefined();
        expect(neighbour?.proportionalBytes).toBeUndefined();
      } finally {
        trackProportional([]);
        expect(await stop()).toEqual(["SIGTERM", "SIGTERM"]);
      }
    },
  );
});
