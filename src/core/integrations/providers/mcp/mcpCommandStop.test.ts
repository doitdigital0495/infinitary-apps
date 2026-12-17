import { decode } from "@toon-format/toon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { channelFixture } from "../../../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../../../tests/helpers/deferred";
import {
  closeOpened,
  opened,
  serve,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import {
  addedNote,
  NOTES_ADD_TOOL,
  NOTES_PACED_TOOL,
  SAMPLE_NOTES,
} from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { JobManager } from "../../../jobs/jobManager";
import type { IntegrationCallAudit } from "../../serviceTypes";

/**
 * A crewmate's integrations command stopped while an MCP server's tool is
 * between two writes (INA-118: "Forcibly stopping a task's integration call
 * cancels the MCP tool call, so a connected server receives the
 * cancellation and sends no further request"). Everything between the two
 * is real: the app's shell runner runs the launcher under `sh` with curl,
 * the task channel forks the command process, the integrations service
 * calls through the MCP connection, and the stand-in notes server runs in
 * each protocol era over each transport. A forced stop is either of the
 * two the app has: the job's own stop by its id (`infinitary-load-axi
 * cancel`), or the task's end, which kills its jobs and revokes its key.
 */

const fixture = channelFixture(bundleAxiProcess);

// Each case chains a stand-in server's start, a shell and a command
// process, and none is about the utility-QoS clamp, so what they start runs
// at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const reason = "To keep the notes the task asked for.";
/**
 * Far longer than a stop takes to reach the server, and within the MCP
 * library's own 60 s request limit and the task channel's 60 s command
 * bound, so only the stop can end the wait between the writes.
 */
const STOPPED_PACE_MS = 30_000;

const jobsMade: JobManager[] = [];

afterEach(async () => {
  for (const jobs of jobsMade.splice(0)) jobs.killForOwner(task.taskId);
  await closeOpened();
});

/** A task whose crewmate's shell reaches a stand-in notes server whose paced tool always runs. */
async function noted(era: "legacy" | "modern", transport: "stdio" | "http", paced: number) {
  const root = scratchDir("mcp-command-stop");
  const audits: IntegrationCallAudit[] = [];
  const { service, tasks, close } = serviceIn(root, undefined, undefined, {
    audit: (_caller, call) => audits.push(call),
  });
  const served = await serve(era, transport, root, paced);
  opened.push({ service, http: served.http, close });
  const { id, view } = await service.add("mcp", { name: "Notes", runs: served.runs });
  const row = view.integrations.find((entry) => entry.id === id);
  service.setRule(id, NOTES_PACED_TOOL, true, row?.runsRevision);
  const exited = deferred<{ stopped?: "owner" }>();
  const jobs = new JobManager({ onExit: (exit) => exited.resolve(exit) });
  jobsMade.push(jobs);
  const channel = await fixture.openChannel(undefined, (shell) => jobs.answering(shell));
  const granted = channel.grant(task.taskId, { integrations: service.forTask(task.taskId) });
  const command = `infinitary-integrations-axi call Notes ${NOTES_PACED_TOOL} '{"texts":["first","second"]}' --reason '${reason}'`;
  return { service, tasks, served, audits, jobs, channel, granted, command, exited };
}

describe.each([
  ["legacy", "stdio"],
  ["modern", "stdio"],
  ["legacy", "http"],
  ["modern", "http"],
] as const)("an MCP server in the %s era over %s", (era, transport) => {
  it.each(["its job is stopped by its id", "its task ends"] as const)(
    "hears the cancellation and makes no further write when the command's call is stopped as %s",
    async (how) => {
      const { served, audits, jobs, channel, granted, command, exited } = await noted(
        era,
        transport,
        STOPPED_PACE_MS,
      );
      const started = await jobs.run({
        ownerId: task.taskId,
        command,
        cwd: scratchDir("mcp-command-stop-cwd"),
        background: true,
        shell: granted,
      });
      expect(started.kind).toBe("job");
      if (started.kind !== "job") return;

      await vi.waitFor(() => expect(served.notes()).toEqual([...SAMPLE_NOTES, "first"]));
      if (how === "its job is stopped by its id")
        expect(await jobs.stopOwned(task.taskId, started.jobId)).toMatchObject({ already: false });
      else {
        // As the app ends a task: its jobs are killed and its key revoked.
        jobs.killForOwner(task.taskId);
        channel.revoke(task.taskId);
      }

      await vi.waitFor(() => expect(served.cancelled()).toBe(1));
      expect(served.notes()).toEqual([...SAMPLE_NOTES, "first"]);
      // The call had left for the server, so the app records what came of it as not known.
      await vi.waitFor(() => expect(audits.map((call) => call.outcome)).toEqual(["unknown"]));
      if (how === "its job is stopped by its id")
        expect(await exited.promise).toMatchObject({ stopped: "owner" });
    },
  );
});

describe("an MCP server in the modern era over http", () => {
  it("keeps a call that outlived its shell's limit running, and the task's next command gets its answer", async () => {
    const cap = 2_500;
    const { served, audits, jobs, granted, command } = await noted(
      "modern",
      "http",
      STOPPED_PACE_MS,
    );
    if (!served.http) throw new Error("A stand-in over HTTP runs in this process.");
    // The second write waits for this test, not a clock, so the first
    // command always reaches its shell's limit while its call still runs.
    const second = deferred<void>();
    served.http.book.release = second.promise;
    const cwd = scratchDir("mcp-command-stop-cwd");

    const first = await jobs.run({
      ownerId: task.taskId,
      command,
      cwd,
      capMs: cap,
      shell: granted,
    });
    expect(first.kind).toBe("done");
    if (first.kind !== "done") return;
    expect(first.exitCode).toBe(0);
    expect(decode(first.output)).toMatchObject({ running: "call" });
    expect(served.notes()).toEqual([...SAMPLE_NOTES, "first"]);

    second.resolve();
    await vi.waitFor(() => expect(audits.map((call) => call.outcome)).toEqual(["ran"]));
    expect(served.notes()).toEqual([...SAMPLE_NOTES, "first", "second"]);
    expect(served.cancelled()).toBe(0);
    const next = await jobs.run({
      ownerId: task.taskId,
      command: "infinitary-integrations-axi",
      cwd,
      shell: granted,
    });
    expect(next.kind === "done" && next.output).toContain(addedNote(SAMPLE_NOTES.length + 2));
  });
});

describe.each(["legacy", "modern"] as const)("an MCP server in the %s era over http", (era) => {
  it("is sent nothing for a command that stopped before its call left, and the captain is asked nothing", async () => {
    const { service, tasks, served, audits } = await noted(era, "http", STOPPED_PACE_MS);
    if (!served.http) throw new Error("A stand-in over HTTP runs in this process.");
    const heard = served.http.methods.length;
    const stopped = new AbortController();
    stopped.abort();
    const crew = service.forTask(task.taskId);

    // The paced tool always runs; adding one note still asks the captain.
    for (const [action, input] of [
      [NOTES_PACED_TOOL, { texts: ["first"] }],
      [NOTES_ADD_TOOL, { text: "first" }],
    ] as const) {
      const answer = await crew.call("Notes", action, input, stopped.signal, reason);
      expect(answer.refused).toBe("refused");
      expect(answer.text).toContain("was not sent");
    }

    expect(served.http.methods.slice(heard)).toEqual([]);
    expect(served.notes()).toEqual(SAMPLE_NOTES);
    expect(tasks.get(task.taskId)?.delivery?.writeAsks ?? []).toEqual([]);
    expect(audits).toEqual([]);
  });
});
