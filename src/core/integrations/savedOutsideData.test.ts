import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BANK_DATA_FENCE, BANK_DATA_KEPT } from "@shared/bank";
import { GOOGLE_DATA_KEPT, NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedAnswer, fencedSpans } from "@shared/outsideData";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type GoogleStandIn,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
  startGoogleStandIn,
} from "../../../tests/helpers/googleStandIn";
import { allowIntegrationReads } from "../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { Scheduler } from "../orchestrator/scheduler";
import { renderWake } from "../orchestrator/wakes";
import { appPathsFor, crewmateSessionsDir, crewmateTempDir } from "../paths";
import { createScheduleTools } from "../pi/scheduleTools";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { HANDOVER_IN_DIR_NAME, handoverFileName } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import {
  FIRSTMATE_READER,
  GOOGLE_DATA_FENCE,
  googleIntegration,
  googleSetup,
  IntegrationSettingsStore,
  IntegrationsService,
  OutsideReads,
  SavedOutsideData,
} from ".";
import { GMAIL_MESSAGE_EVENT } from "./providers/google/gmail";
import type { OutsideDue, OutsideLater, PlacedOutsideVisit } from "./savedOutsideData";

/** An agent's reason, which every call to Google carries (docs/integrations.md, "The rules"). */
const CALL_REASON = "Find the invoice the captain asked about.";

/**
 * INF-952: "A person can delete the Gmail and Calendar content Infinitary
 * saved without purging every task ... and Google-derived content is not
 * kept indefinitely." The captain's answers: a due passage is replaced
 * with a note and the conversation stays ("Yes, replace the passage and
 * keep the conversation"), 30 days after it was read ("30 days, the same
 * as Claude's own sweep").
 *
 * Gmail is the stand-in (`tests/helpers/googleStandIn.ts`), answering in
 * the shapes Google documents, through the real integrations service and
 * INF-951's fence; each answer is saved where Pi, the Claude client and
 * the app's copy of it save one.
 */

const DAY = 24 * 60 * 60 * 1000;
const NOTE = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);
const LENA = {
  from: "Lena Ortiz <lena@ortiz-studio.com>",
  subject: "Invoice 2214 for the October shoot",
  text: "Hi Ada,\n\nThe invoice for the October shoot is attached. Payment is due by Nov 4.\n\nThanks,\nLena",
};
const SESSION = "b0cd136b-1ae0-4fc3-b4e1-3c8a17807411";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

async function world() {
  const google: GoogleStandIn = await startGoogleStandIn();
  cleanup.push(() => google.close());
  const root = scratchDir("fm-outside-");
  const paths = appPathsFor(join(root, "userData"));
  const claudeConfigDir = join(root, "claude");
  const db = openInMemoryDatabase();
  cleanup.push(() => {
    db.close();
  });
  const tasks = new TaskService({ db, strict: true });
  const piWork = join(root, "worktrees", "task-1");
  const claudeWork = join(root, "worktrees", "task-2");
  seedTask(tasks, { id: "task-1", title: "Answer Lena", status: "idle", worktreeDir: piWork });
  seedTask(tasks, {
    id: "task-2",
    title: "File the invoice",
    status: "idle",
    worktreeDir: claudeWork,
    sessionFile: SESSION,
  });
  const clock = { now: Date.UTC(2026, 8, 20, 16, 5) };
  // Google's clock is the app's, so mail arrives at the time the test moved to.
  google.knobs.now = () => clock.now;
  const reads = new OutsideReads(paths.integrationsDir);
  const setup = googleSetup({
    packaged: false,
    env: {
      INFINITARY_GOOGLE_CLIENT_ID: STAND_IN_CLIENT_ID,
      INFINITARY_GOOGLE_CLIENT_SECRET: STAND_IN_CLIENT_SECRET,
      INFINITARY_GOOGLE_URL: google.base,
    },
  });
  if (!setup) throw new Error("a run that names a client has a Google setup");
  const integrationSecrets = integrationKeys();
  let integrations: IntegrationsService | undefined;
  // The captain's delete a removed row starts, wired once it exists as the app wires it.
  let deleteNow: (() => Promise<unknown>) | undefined;
  let deleting: Promise<unknown> | undefined;
  integrations = new IntegrationsService({
    bindings: [
      googleIntegration({
        root: paths.integrationsDir,
        keys: integrationSecrets.keys,
        ...setup,
        open: async (url) => {
          await (await fetch(url)).text();
        },
        now: () => clock.now,
        changed: () => integrations?.changed(),
      }),
    ],
    store: new IntegrationSettingsStore(paths.integrationsDir),
    reads,
    // A saved attachment lands in the task's hand-over folder, where the crew delivers it on this Mac.
    files: {
      refusal: () => undefined,
      save: async (taskId, name, bytes) => {
        const file = handoverFileName(name, createHash("sha256").update(bytes).digest("hex"));
        const folder = join(crewmateTempDir(paths, taskId), HANDOVER_IN_DIR_NAME);
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(join(folder, file), bytes, { mode: 0o600 });
        return { file, path: join(folder, file) };
      },
    },
    deleteOutside: () => {
      deleting = deleteNow?.();
      return deleting ?? Promise.resolve();
    },
    now: () => clock.now,
  });
  const service = integrations;
  cleanup.push(() => service.dispose());
  await service.signIn("google", NOTICE_ACCEPTED);
  // Content retention starts after the captain has allowed these reads.
  allowIntegrationReads(service);

  const store = new ScheduleStore(db);
  const inbox = new InboxStore(db);
  const scheduler = new Scheduler({
    store,
    inbox,
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    broadcastEvent: () => {},
    now: () => clock.now,
    events: {
      find: (integration, event) => service.listenable(integration, event),
      look: (integration, event, cursor, filter) =>
        service.look(integration, event, cursor, filter),
    },
  });

  // A computer that runs work, as `PlacedSessions.deleteOutside` answers for it.
  const placed: {
    calls: { task: string; files: readonly string[] }[];
    answers: PlacedOutsideVisit[];
    visit: (task: string, due: OutsideDue, files: readonly string[]) => Promise<PlacedOutsideVisit>;
  } = {
    calls: [],
    answers: [],
    visit: async (task, _due, files) => {
      placed.calls.push({ task, files });
      return placed.answers.shift() ?? "gone";
    },
  };
  // The folders tasks left on computers they moved off, as `PlacedSessions.deleteLeftOutside` answers.
  const left: {
    calls: { task: string; computer: string; files: readonly string[] }[];
    waits: Map<string, OutsideLater>;
  } = { calls: [], waits: new Map() };
  // The live conversations' owners, as the supervisor and the first mate answer.
  const busy = new Set<string>();
  const released: string[] = [];
  /** What a conversation writes as it lets go, such as its last turn's closing lines. */
  const lettingGo: (() => void)[] = [];
  const computers = new Set([
    "875ece86-3e09-4c54-a108-15fafad9b31b",
    "2b0dc9bc-6906-445e-a6b9-684888ef2bf1",
  ]);
  const saved = new SavedOutsideData({
    paths,
    reads,
    task: (id) => tasks.get(id),
    tasks: () => tasks.list(),
    kept: () => service.kept(),
    legacy: () => service.legacyCalls(),
    claudeConfigDirs: () => [claudeConfigDir],
    firstmateClaudeSessions: () => [],
    conversations: {
      busy: (reader) => busy.has(reader),
      release: async (reader) => {
        if (busy.has(reader)) return false;
        lettingGo.shift()?.();
        released.push(reader);
        return true;
      },
      held: () => false,
    },
    // No computer runs work for this Mac, unless a test names one.
    placed: (record, due, files) => placed.visit(record.id, due, files),
    left: async (task, computer, _due, files) => {
      left.calls.push({ task, computer, files });
      return left.waits.get(computer);
    },
    computers: () => [...computers],
    runs: { rewrite: (scrub) => store.rewriteRuns(scrub) },
    inbox: { rewrite: (scrub) => inbox.rewritePending(scrub) },
    now: () => clock.now,
    log: () => {},
  });
  deleteNow = () => saved.deleteNow();

  const crewSaves = async (taskId: string, bytes: Buffer) => {
    const id = google.deliver({
      ...LENA,
      attachment: { name: "invoice-2214.pdf", type: "application/pdf", size: bytes.length, bytes },
    });
    const answer = await service
      .forTask(taskId)
      .call("Google", "save_attachment", { id, part: "1" }, undefined, "Check the invoice.");
    const [span] = fencedSpans(answer.text);
    const path = span ? (JSON.parse(span.words) as { path?: string }).path : undefined;
    if (!path) throw new Error(`The attachment was not saved: ${answer.text}`);
    return path;
  };

  const crewReads = async (taskId: string) => {
    const id = google.deliver(LENA);
    return (
      await service.forTask(taskId).call("Google", "read_message", { id }, undefined, CALL_REASON)
    ).text;
  };

  /** A Pi session line pair: the shell call and its result. */
  const piTurn = (callId: string, result: string) =>
    [
      JSON.stringify({
        type: "message",
        id: `${callId}-a`,
        parentId: "5c8c86e7",
        timestamp: new Date(clock.now).toISOString(),
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: callId,
              name: "bash",
              arguments: { command: "infinitary-integrations-axi call Google read_message" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: `${callId}-r`,
        parentId: `${callId}-a`,
        timestamp: new Date(clock.now).toISOString(),
        message: {
          role: "toolResult",
          toolCallId: callId,
          toolName: "bash",
          content: [{ type: "text", text: `exit 0\n${result}` }],
          isError: false,
        },
      }),
    ].join("\n");

  const piFile = join(
    crewmateSessionsDir(paths, "task-1"),
    "2026-09-20T16-05-00-000Z_01a09ddd.jsonl",
  );
  tasks.turns.setSessionFile("task-1", piFile);
  const append = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    let before = "";
    try {
      before = readFileSync(file, "utf8");
    } catch {}
    writeFileSync(file, `${before}${text}\n`);
  };

  return {
    google,
    paths,
    claudeConfigDir,
    claudeWork,
    tasks,
    clock,
    reads,
    service,
    scheduler,
    store,
    inbox,
    busy,
    released,
    lettingGo,
    saved,
    /** The delete a removed row started, if one did. */
    deleting: () => deleting,
    computers,
    placed,
    left,
    crewSaves,
    crewReads,
    piTurn,
    piFile,
    append,
  };
}

describe("words from outside in saved conversations", () => {
  it("replace a crewmate's Gmail answer 30 days after it was read, and keep one read since", async () => {
    const w = await world();
    const first = await w.crewReads("task-1");
    w.append(w.piFile, w.piTurn("call-1", first));
    w.clock.now += 20 * DAY;
    const second = await w.crewReads("task-1");
    w.append(w.piFile, w.piTurn("call-2", second));
    const unchanged = readFileSync(w.piFile, "utf8");

    // Day 29: nothing is due yet, and nothing is read or written.
    w.clock.now += 9 * DAY;
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).toBe(unchanged);
    expect(w.released).toEqual([]);

    // Past day 30 of the first read, its answer goes; the second stays.
    w.clock.now += 1 * DAY + 2 * 60 * 60 * 1000;
    await w.saved.sweep();
    const lines = readFileSync(w.piFile, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(unchanged.split("\n")[0]);
    expect(JSON.parse(lines[1] ?? "").message.content).toEqual([
      { type: "text", text: `exit 0\n${NOTE}` },
    ]);
    expect(lines.slice(2)).toEqual(unchanged.trimEnd().split("\n").slice(2));
    expect(lines[3]).toContain("Payment is due by Nov 4");
    expect(w.released).toEqual(["task-1"]);

    // The ledger names who read when, never what: the second read is still to come.
    const ledger = readFileSync(join(w.paths.integrationsDir, "outside-reads.json"), "utf8");
    expect(ledger).not.toContain("Lena");
    expect(w.reads.due(w.clock.now + 30 * DAY)).toEqual(["task-1"]);
  });

  // INF-2466, the captain's answer: a saved attachment stays "until day 30 or
  // the task closes, whichever is first; Delete Gmail and Calendar content
  // removes it at once".
  it("remove a saved attachment from the task's hand-over folder after 30 days, and the rest at once on the captain's delete", async () => {
    const w = await world();
    const first = await w.crewSaves("task-1", randomBytes(4_096));
    w.clock.now += 20 * DAY;
    const second = await w.crewSaves("task-1", randomBytes(2_048));
    expect(first).toContain(join(crewmateTempDir(w.paths, "task-1"), HANDOVER_IN_DIR_NAME));

    w.clock.now += 9 * DAY;
    await w.saved.sweep();
    expect([existsSync(first), existsSync(second)]).toEqual([true, true]);

    w.clock.now += 1 * DAY + 2 * 60 * 60 * 1000;
    await w.saved.sweep();
    expect([existsSync(first), existsSync(second)]).toEqual([false, true]);
    expect(w.reads.filesOf("task-1").map((entry) => entry.file)).toEqual([
      second.split("/").at(-1),
    ]);

    await w.saved.deleteNow();
    expect(existsSync(second)).toBe(false);
    expect(w.reads.filesOf("task-1")).toEqual([]);
  });

  // INA-490: a move copies the hand-over folder and leaves the originals here, which nothing names once
  // the other computer's copy is gone.
  it("remove a moved task's due attachment from the folder it left here too", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "running",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const left = await w.crewSaves("task-3", randomBytes(1_024));
    w.clock.now += 31 * DAY;
    w.placed.answers.push("unchanged");
    await w.saved.sweep();
    expect(existsSync(left)).toBe(false);
  });

  // INA-559, the same attachment saved again on the other computer, which gives both saves one name.
  it("remove a moved task's due attachment from the folder it left here though the task saved it again there, and spare that later copy", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "running",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const left = await w.crewSaves("task-3", randomBytes(1_024));
    const file = left.split("/").at(-1) ?? "";
    w.clock.now += 5 * DAY;
    w.reads.saved("task-3", file, GOOGLE_DATA_FENCE, w.clock.now);
    const later = w.clock.now;

    w.clock.now += 26 * DAY;
    w.placed.answers.push("unchanged");
    await w.saved.sweep();
    expect(existsSync(left)).toBe(false);
    expect(w.placed.calls).toEqual([{ task: "task-3", files: [] }]);
    expect(w.reads.filesOf("task-3")).toEqual([{ file, label: GOOGLE_DATA_FENCE, at: later }]);
  });

  it("name a due attachment to the computer that runs its task, and keep it listed until that computer took the order", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "running",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const there = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    w.clock.now += 31 * DAY;
    // Not updated yet: it follows on a later pass.
    w.placed.answers.push({ computer: "Kun's Mac mini", until: "update" }, "unchanged");
    await w.saved.sweep();
    expect(w.placed.calls).toEqual([{ task: "task-3", files: [there] }]);
    expect(w.reads.filesOf("task-3").map((entry) => entry.file)).toEqual([there]);

    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.placed.calls.at(-1)).toEqual({ task: "task-3", files: [there] });
    expect(w.reads.filesOf("task-3")).toEqual([]);
  });

  // INA-522: "its name stays in the record until that computer has really deleted it", also while
  // the task's conversation there is being opened and nothing can be asked of that computer.
  it("keep a due attachment listed while its task's computer could not be asked, and drop it once that computer answers, working or not", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "running",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const there = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    const listed = () => w.reads.filesOf("task-3").map((entry) => entry.file);
    w.placed.answers.push("unasked", "unasked", "waiting");

    // The captain's delete meets the open: the conversation is counted as one that follows.
    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(listed()).toEqual([there]);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(listed()).toEqual([there]);

    // Asked, that computer removes the file first, then answers that its crewmate is working.
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.placed.calls.at(-1)).toEqual({ task: "task-3", files: [there] });
    expect(listed()).toEqual([]);
  });

  // INA-532: "When a file from outside is due, or the person deletes outside content, while its
  // task is moving between computers, its name stays in the record until every copy the move made
  // is deleted."
  it("keep a due attachment listed while a local task crosses to another computer, and delete both copies once it arrives", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const localPath = await w.crewSaves("task-1", randomBytes(1_024));
    const file = localPath.split("/").at(-1);
    const listed = () => w.reads.filesOf("task-1").map((entry) => entry.file);

    w.tasks.placement.setComputerMove("task-1", {
      from: RUNS_ON_THIS_MAC,
      to: mini,
      by: "captain",
      at: w.clock.now,
      phase: "moving",
    });

    // Past day 30 during the crossing: nothing is deleted yet (no race with packing) and the name stays.
    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(existsSync(localPath)).toBe(true);
    expect(listed()).toEqual([file]);

    // The captain's delete during the crossing counts it as waiting and keeps the name.
    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(existsSync(localPath)).toBe(true);
    expect(listed()).toEqual([file]);

    // Once committed on the destination (retiring only this Mac's worktree), the next sweep removes
    // this Mac's original and asks the destination to remove its unpacked copy before dropping the name.
    w.tasks.placement.commitComputerMove("task-1", {
      deviceId: mini,
      repoDir: "",
      worktreeDir: "",
      branch: "inf/task-1",
      move: {
        from: RUNS_ON_THIS_MAC,
        to: mini,
        by: "captain",
        at: w.clock.now,
        phase: "retiring",
      },
      actor: "captain",
      text: "the captain moved it",
    });
    w.placed.answers.push("unchanged");
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(existsSync(localPath)).toBe(false);
    expect(w.placed.calls.at(-1)).toEqual({ task: "task-1", files: [file] });
    expect(listed()).toEqual([]);
  });

  // INA-532: moving back from another computer keeps the name both while work crosses and while
  // the computer it left still keeps its task folder waiting to be retired.
  it("keep a due attachment listed while a placed task crosses back to this Mac and until the old computer is retired", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    seedTask(w.tasks, {
      id: "task-3",
      title: "Return to home",
      status: "running",
      deviceId: mini,
    });
    const unpackedHere = await w.crewSaves("task-3", randomBytes(1_024));
    const file = unpackedHere.split("/").at(-1);
    const listed = () => w.reads.filesOf("task-3").map((entry) => entry.file);

    w.tasks.placement.setComputerMove("task-3", {
      from: mini,
      to: RUNS_ON_THIS_MAC,
      by: "captain",
      at: w.clock.now,
      phase: "moving",
    });

    // Scoped provider removal while moving does not call the old computer and keeps the name.
    expect(await w.saved.deleteNow(GOOGLE_DATA_FENCE)).toEqual({ conversations: 0, waiting: 1 });
    expect(w.placed.calls).toEqual([]);
    expect(listed()).toEqual([file]);

    // Committed on this Mac, while the old computer's folder is still retiring: this Mac's copy
    // goes now, but the name stays until the old computer's folder is removed.
    w.tasks.placement.commitComputerMove("task-3", {
      deviceId: null,
      repoDir: "",
      worktreeDir: "",
      branch: "inf/task-3",
      move: {
        from: mini,
        to: RUNS_ON_THIS_MAC,
        by: "captain",
        at: w.clock.now,
        phase: "retiring",
      },
      actor: "captain",
      text: "the captain moved it back",
    });
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(existsSync(unpackedHere)).toBe(false);
    expect(listed()).toEqual([file]);

    // Once the old computer's folder is retired and the move clears, the next sweep drops the name.
    w.tasks.placement.setComputerMove("task-3", null);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(listed()).toEqual([]);
  });

  // INA-532: an unfinished move in phase undoing may still leave an unpacked copy on a remote
  // destination until undoMovedDestination removes that computer's task folder.
  it("keep a due attachment listed while an unfinished move's remote destination copy is being undone", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const localPath = await w.crewSaves("task-1", randomBytes(1_024));
    const file = localPath.split("/").at(-1);
    const listed = () => w.reads.filesOf("task-1").map((entry) => entry.file);

    w.tasks.placement.setComputerMove("task-1", {
      from: RUNS_ON_THIS_MAC,
      to: mini,
      by: "captain",
      at: w.clock.now,
      phase: "undoing",
    });

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(existsSync(localPath)).toBe(false);
    expect(listed()).toEqual([file]);

    w.tasks.placement.setComputerMove("task-1", null);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(listed()).toEqual([]);
  });

  // INA-532: if a move starts and commits while the pass is awaiting the old computer's answer,
  // the pass keeps the file's name so the next sweep deletes the unpacked copy on the new computer.
  it("keep a due attachment listed when its task moves to another computer while the pass awaits the old computer", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const air = "2b0dc9bc-6906-445e-a6b9-684888ef2bf1";
    seedTask(w.tasks, {
      id: "task-3",
      title: "Cross mid-pass",
      status: "running",
      deviceId: mini,
    });
    const file = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    const listed = () => w.reads.filesOf("task-3").map((entry) => entry.file);

    const originalVisit = w.placed.visit;
    let committedMidCall = false;
    w.placed.visit = async (task, due, files) => {
      if (task === "task-3" && !committedMidCall) {
        committedMidCall = true;
        w.tasks.placement.commitComputerMove("task-3", {
          deviceId: air,
          repoDir: "",
          worktreeDir: "",
          branch: "inf/task-3",
          move: {
            from: mini,
            to: air,
            by: "captain",
            at: w.clock.now,
            phase: "retiring",
          },
          actor: "captain",
          text: "the captain moved it",
        });
        w.tasks.placement.setComputerMove("task-3", null);
      }
      return originalVisit(task, due, files);
    };
    w.placed.answers.push("unchanged", "unchanged", "unchanged");

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(listed()).toEqual([file]);

    // Next sweep reaches the new computer and only then drops the name.
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.placed.calls.at(-1)).toEqual({ task: "task-3", files: [file] });
    expect(listed()).toEqual([]);
  });

  // INA-532 (review finding move-pack-outlives-name): while an unfinished move's home pack
  // still exists during undoing (even when undoing back to this Mac), keep the file's name.
  it("keep a due attachment listed while an undoing move's home move pack still exists on disk", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    seedTask(w.tasks, {
      id: "task-3",
      title: "Undoing home pack",
      status: "running",
      deviceId: mini,
    });
    const file = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    const listed = () => w.reads.filesOf("task-3").map((entry) => entry.file);
    const moveDir = join(w.paths.crewmatesDir, "task-3", "move");
    mkdirSync(moveDir, { recursive: true });
    writeFileSync(join(moveDir, "move-1.pack"), "packed-copy");
    w.tasks.placement.setComputerMove("task-3", {
      from: mini,
      to: RUNS_ON_THIS_MAC,
      by: "captain",
      at: w.clock.now,
      phase: "undoing",
    });
    w.placed.answers.push("unchanged", "unchanged", "unchanged");

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(listed()).toEqual([file]);

    // Once undo removes the move folder and clears the move, the next sweep drops the name.
    const { rmSync } = await import("node:fs");
    rmSync(moveDir, { recursive: true, force: true });
    w.tasks.placement.setComputerMove("task-3", null);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(listed()).toEqual([]);
  });

  // INA-532 (review finding hold-never-ends-and-rereads): under a retiring/undoing hold, later
  // sweeps skip re-reading cleaned conversations and re-ordering the active computer, and removing
  // the held computer from the Devices list ends the hold so the name drops cleanly.
  it("skip repeated reads and orders under a move hold, and end the hold once the other computer leaves the list", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const air = "2b0dc9bc-6906-445e-a6b9-684888ef2bf1";
    // Local task retiring a remote source (`mini`): cleans local copy + conversation once,
    // writes no hour-0 retry, skips conversation reads on later sweeps, and drops once `mini` leaves.
    const localPath = await w.crewSaves("task-1", randomBytes(1_024));
    const localFile = localPath.split("/").at(-1);
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    w.tasks.placement.setComputerMove("task-1", {
      from: mini,
      to: RUNS_ON_THIS_MAC,
      by: "captain",
      at: w.clock.now,
      phase: "retiring",
    });
    // Placed task on `air` also retiring `mini`: calls `air` once, then skips `placed` on later sweeps.
    seedTask(w.tasks, {
      id: "task-3",
      title: "Moved to air",
      status: "running",
      deviceId: air,
    });
    const placedFile = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    w.tasks.placement.setComputerMove("task-3", {
      from: mini,
      to: air,
      by: "captain",
      at: w.clock.now,
      phase: "retiring",
    });
    w.placed.answers.push("unchanged", "unchanged", "unchanged");

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 2 });
    expect(existsSync(localPath)).toBe(false);
    expect(readFileSync(w.piFile, "utf8")).toContain(NOTE);
    expect(w.reads.filesOf("task-1").map((entry) => entry.file)).toEqual([localFile]);
    expect(w.reads.filesOf("task-3").map((entry) => entry.file)).toEqual([placedFile]);
    // No hour-0 retry was noted for either task, and `air` was called once.
    expect(w.reads.earliestDue("task-1", w.clock.now)).toBeUndefined();
    expect(w.reads.earliestDue("task-3", w.clock.now)).toBeUndefined();
    expect(w.placed.calls).toHaveLength(1);

    // Later sweeps while `mini` stays on the list do not re-order `air` or re-read `task-1`.
    const busySpy = vi.spyOn(w.busy, "has");
    w.clock.now += 60_000;
    await w.saved.sweep();
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.placed.calls).toHaveLength(1);
    expect(busySpy).not.toHaveBeenCalled();
    busySpy.mockRestore();
    expect(w.reads.filesOf("task-1").map((entry) => entry.file)).toEqual([localFile]);
    expect(w.reads.filesOf("task-3").map((entry) => entry.file)).toEqual([placedFile]);

    // Once `mini` is removed from the Devices list, the hold ends and both names leave the record.
    w.computers.delete(mini);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.reads.filesOf("task-1")).toEqual([]);
    expect(w.reads.filesOf("task-3")).toEqual([]);
    expect(await w.saved.deleteNow()).toMatchObject({ waiting: 0 });
  });

  // INA-559: "When a task moved off a computer that was out of reach, a file from outside left in
  // its hand-over folder there is also deleted once it is due or the person deletes outside content."
  it("keep a due attachment listed until each computer its task moved off out of reach removed its copy, asking none twice and repeating no other work", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const air = "2b0dc9bc-6906-445e-a6b9-684888ef2bf1";
    const path = await w.crewSaves("task-1", randomBytes(1_024));
    const file = path.split("/").at(-1);
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const head = "3f1c9a0d5be27a4460c1f6d2e8b7a95310fd42c6";
    w.tasks.placement.setAwayCopies("task-1", [
      { from: mini, head, at: w.clock.now },
      { from: air, head, at: w.clock.now },
    ]);
    const listed = () => w.reads.filesOf("task-1").map((entry) => entry.file);
    w.left.waits.set(mini, { computer: "Mac mini", until: "reach" });

    // The task's own copy and conversation go now; the answer names the computer that follows.
    expect(await w.saved.deleteNow()).toEqual({
      conversations: 0,
      waiting: 0,
      elsewhere: [{ computer: "Mac mini", conversations: 1, until: "reach" }],
    });
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(w.piFile, "utf8")).toContain(NOTE);
    expect(w.left.calls).toEqual([
      { task: "task-1", computer: mini, files: [file] },
      { task: "task-1", computer: air, files: [file] },
    ]);
    expect(listed()).toEqual([file]);

    // Each later sweep asks only the one that still holds it, and reads no conversation again.
    const busy = vi.spyOn(w.busy, "has");
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.left.calls.slice(2)).toEqual([{ task: "task-1", computer: mini, files: [file] }]);
    expect(busy).not.toHaveBeenCalled();
    busy.mockRestore();
    expect(listed()).toEqual([file]);

    w.left.waits.delete(mini);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(listed()).toEqual([]);
  });

  // INA-559's wait ends where nothing is left to delete: the computer left the Devices list, its
  // copy went, or the file was saved only after the move.
  it("wait on no computer that holds no copy of a due attachment, and end the wait once it leaves the list", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const air = "2b0dc9bc-6906-445e-a6b9-684888ef2bf1";
    const head = "3f1c9a0d5be27a4460c1f6d2e8b7a95310fd42c6";
    w.left.waits.set(mini, { computer: "Mac mini", until: "reach" });
    w.left.waits.set(air, { computer: "MacBook Air", until: "reach" });
    const before = (await w.crewSaves("task-1", randomBytes(1_024))).split("/").at(-1);
    const moved = w.clock.now;
    w.tasks.placement.setAwayCopies("task-1", [
      { from: mini, head, at: moved },
      { from: air, head, at: moved, kept: { at: moved, removed: moved } },
    ]);
    w.clock.now += 60_000;
    const after = (await w.crewSaves("task-1", randomBytes(1_024))).split("/").at(-1);
    expect(after).not.toBe(before);

    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(w.left.calls).toEqual([{ task: "task-1", computer: mini, files: [before] }]);

    w.computers.delete(mini);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.left.calls).toHaveLength(1);
    expect(w.reads.filesOf("task-1")).toEqual([]);
  });

  // INA-559, the same attachment saved again after the move: its name comes from its content, so
  // both saves share one, and each copy still goes by its own save's time.
  it("delete the copy of an attachment on a computer its task left when that copy is due, though the task saved the same attachment again", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const head = "3f1c9a0d5be27a4460c1f6d2e8b7a95310fd42c6";
    const invoice = randomBytes(1_024);
    const path = await w.crewSaves("task-1", invoice);
    const asked = { task: "task-1", computer: mini, files: [path.split("/").at(-1)] };
    w.tasks.placement.setAwayCopies("task-1", [{ from: mini, head, at: w.clock.now }]);
    w.clock.now += 5 * DAY;
    expect(await w.crewSaves("task-1", invoice)).toBe(path);

    // Its 30 days there are over; the copy the task uses now has five more.
    w.clock.now += 26 * DAY;
    await w.saved.sweep();
    expect(w.left.calls).toEqual([asked]);
    expect(existsSync(path)).toBe(true);

    // That copy goes on its own day, and the computer that already removed its own is not asked again.
    w.clock.now += 5 * DAY;
    await w.saved.sweep();
    expect(existsSync(path)).toBe(false);
    expect(w.left.calls).toEqual([asked]);
    expect(w.reads.filesOf("task-1")).toEqual([]);
  });

  it("keep Delete's wait for a computer a task left when the task saves the same attachment again, and spare the new copy", async () => {
    const w = await world();
    const mini = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const head = "3f1c9a0d5be27a4460c1f6d2e8b7a95310fd42c6";
    const invoice = randomBytes(1_024);
    const path = await w.crewSaves("task-1", invoice);
    const asked = { task: "task-1", computer: mini, files: [path.split("/").at(-1)] };
    w.tasks.placement.setAwayCopies("task-1", [{ from: mini, head, at: w.clock.now }]);
    w.left.waits.set(mini, { computer: "Mac mini", until: "reach" });
    w.clock.now += 60_000;
    await w.saved.deleteNow();
    expect(existsSync(path)).toBe(false);

    w.clock.now += 60_000;
    expect(await w.crewSaves("task-1", invoice)).toBe(path);
    w.left.waits.delete(mini);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.left.calls).toEqual([asked, asked]);
    expect(existsSync(path)).toBe(true);
  });

  it("wait for a crewmate still working, and clean its conversation once it pauses", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    w.clock.now += 31 * DAY;
    w.busy.add("task-1");
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).toContain("Payment is due by Nov 4");
    expect(w.released).toEqual([]);

    w.busy.delete("task-1");
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).not.toContain("Payment is due by Nov 4");
    expect(w.released).toEqual(["task-1"]);
  });

  it("keep what a crewmate wrote after the pass read its conversation, and still replace what is due", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    w.clock.now += 31 * DAY;
    const later = w.piTurn("call-2", "exit 0\nInvoice 2214 is filed under October.");
    w.lettingGo.push(() => w.append(w.piFile, later));
    await w.saved.sweep();
    const text = readFileSync(w.piFile, "utf8");
    expect(text).not.toContain("Payment is due by Nov 4");
    expect(text.trimEnd().endsWith(later)).toBe(true);
    expect(w.released).toEqual(["task-1"]);
  });

  it("go now on the captain's delete, from every conversation and rule run, Claude's own files and the app's copy alike", async () => {
    const w = await world();
    // A crewmate on Pi read Lena's message today, and one read before the fence existed.
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const id = w.google.deliver(LENA);
    w.append(w.piFile, w.piTurn("call-0", JSON.stringify({ id, subject: LENA.subject })));

    // A crewmate on Claude read it; the client spilled the long output beside its transcript.
    const answer = await w.crewReads("task-2");
    const transcript = join(
      w.claudeConfigDir,
      "projects",
      encodeClaudeProjectDir(w.claudeWork),
      `${SESSION}.jsonl`,
    );
    const spilled = join(dirname(transcript), SESSION, "tool-results", "toolu_01.txt");
    w.append(spilled, answer);
    w.append(
      transcript,
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              tool_use_id: "toolu_01",
              type: "tool_result",
              content: `Output too large. Preview:\n${answer.slice(0, 600)}`,
              is_error: false,
            },
          ],
        },
        uuid: "20a0d61d-9631-49d0-aff2-69f6f2579bd7",
        timestamp: new Date(w.clock.now).toISOString(),
        sessionId: SESSION,
      }),
    );
    const copies = new SessionRecordStore(crewmateSessionsDir(w.paths, "task-2"));
    expect(copies.mirror(SESSION, transcript)).toMatchObject({ kind: "copied" });

    const rule = createScheduleTools({
      create: (spec, prompt, extra) =>
        w.scheduler.create(spec, prompt, true, extra.name, undefined, { draft: extra.draft }),
      cancel: async () => true,
    }).find((tool) => tool.name === "schedule_prompt");
    await rule?.run({ on_event: "google/message_received", prompt: "Tell me: {{events}}" });
    // The scheduler ticks each minute and a rule looks once every `every` ticks.
    const tick = async () => {
      for (let minute = 0; minute < GMAIL_MESSAGE_EVENT.every; minute += 1) {
        w.clock.now += 60_000;
        w.scheduler.tick(w.clock.now);
        await w.scheduler.settled();
      }
    };
    await tick();
    const lena = w.google.deliver(LENA);
    // A look counts mail a minute old, which Gmail's search holds.
    await tick();
    await tick();
    const [saved] = w.store.list();
    if (!saved) throw new Error("No saved rule");
    const [run] = w.scheduler.history(saved.id);
    // The rule hears which conversation got mail, in words fenced as Google's.
    const told = `New mail in Gmail conversation ${w.google.mail.get(lena)?.threadId}`;
    expect(run?.events?.[0]?.summary).toContain(told);
    // A run the first mate handled keeps its closing words, which may quote the event.
    const [earlier] = w.store.waiting(saved.id);
    if (!earlier) throw new Error("No waiting run");
    w.store.settle(earlier.id, {
      delivery: "handled",
      at: w.clock.now,
      tasks: [],
      cards: [],
      found: `New mail: ${run?.events?.[0]?.summary}`,
    });
    const [delivered] = w.inbox.allFor(FIRSTMATE_RECIPIENT);
    expect(delivered && renderWake(delivered)).toContain(told);

    const seat = (
      await w.service.call({ kind: "firstmate" }, "Google", "read_message", { id }, CALL_REASON)
    ).text;
    const firstmateFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    w.append(firstmateFile, w.piTurn("call-7", seat));

    expect(await w.saved.deleteNow()).toEqual({ conversations: 3, waiting: 0 });

    for (const file of [w.piFile, transcript, spilled, firstmateFile]) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain(NOTE);
      expect(text).not.toContain(LENA.subject);
    }
    // The app's copy was cleaned the same way, so it still extends the client's file.
    const copy = readFileSync(copies.transcriptPath(SESSION), "utf8");
    expect(copy).toBe(readFileSync(transcript, "utf8"));
    expect(copies.mirror(SESSION, transcript)).toMatchObject({ kind: "copied" });
    const [after] = w.scheduler.history(saved.id);
    expect(after?.events?.[0]).toMatchObject({ id: run?.events?.[0]?.id });
    expect(after?.events?.[0]?.summary).toBe(NOTE);
    expect(after?.prompt).not.toContain(told);
    expect(after?.found).toBe(`New mail: ${NOTE}`);
    expect(w.store.carried(saved.id)).toEqual(new Set([run?.events?.[0]?.id]));
    // Its message, still waiting for the first mate's next turn, carries the note too.
    const [waiting] = w.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!waiting) throw new Error("The rule's delivery is not waiting");
    expect(renderWake(waiting)).toContain(NOTE);
    expect(renderWake(waiting)).not.toContain(told);
    expect(w.reads.due(w.clock.now)).toEqual([]);
  });

  // INF-7012's approved plan, piece 1: "Removing the row deletes the kept
  // Google content (clause 2(d))".
  it("go when the captain removes Google, as the captain's delete does", async () => {
    const w = await world();
    const path = await w.crewSaves("task-1", randomBytes(1_024));
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    expect(w.deleting()).toBeUndefined();

    await w.service.remove("google");
    expect(await w.deleting()).toEqual({ conversations: 1, waiting: 0 });
    const text = readFileSync(w.piFile, "utf8");
    expect(text).toContain(NOTE);
    expect(text).not.toContain(LENA.subject);
    expect(existsSync(path)).toBe(false);
  });

  it("follow a delete into a conversation that was working when the captain asked", async () => {
    const w = await world();
    const seat = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      {
        id: w.google.deliver(LENA),
      },
      CALL_REASON,
    );
    const firstmateFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    w.append(firstmateFile, w.piTurn("call-7", seat.text));
    w.busy.add(FIRSTMATE_READER);
    w.clock.now += 60_000;

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(readFileSync(firstmateFile, "utf8")).toContain(LENA.subject);

    // The turn ends; the next minute's sweep cleans it, though the words are a day old.
    w.busy.delete(FIRSTMATE_READER);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(readFileSync(firstmateFile, "utf8")).not.toContain(LENA.subject);
    expect(readFileSync(firstmateFile, "utf8")).toContain(NOTE);
  });

  it("scopes provider-removal deletion to that provider's label without erasing another provider's saved data, files, panels, or pre-aged read hours", async () => {
    const w = await world();
    // Wire both Google and Bank kept labels in a SavedOutsideData instance with a panels spy.
    const bankNote = outsideDataDeletedNote(BANK_DATA_KEPT.what);
    const panelSweeps: Array<Map<string, number>> = [];
    let panelDeleteAllCount = 0;
    const savedBoth = new SavedOutsideData({
      paths: w.paths,
      reads: w.reads,
      kept: () => [
        { label: "google-data", ...GOOGLE_DATA_KEPT },
        { label: BANK_DATA_FENCE, ...BANK_DATA_KEPT },
      ],
      legacy: () => [],
      tasks: () => w.tasks.list(),
      task: (id) => w.tasks.get(id),
      runs: { rewrite: () => 0 },
      inbox: { rewrite: () => 0 },
      panels: {
        sweep: (cutoffs) => {
          panelSweeps.push(new Map(cutoffs));
          return 0;
        },
        deleteAll: () => {
          panelDeleteAllCount += 1;
          return 1;
        },
      },
      conversations: {
        busy: () => false,
        held: () => false,
        release: async () => true,
      },
      claudeConfigDirs: () => [],
      firstmateClaudeSessions: () => [],
      placed: async () => "gone",
      left: async () => undefined,
      now: () => w.clock.now,
      log: () => {},
    });

    const googleFile = await w.crewSaves("task-1", randomBytes(1_024));
    const googleAnswer = await w.crewReads("task-1");
    w.append(w.piFile, w.piTurn("call-google", googleAnswer));

    // Advance 31 days so Google's read hour and hand-over file are already pre-aged (due).
    w.clock.now += 31 * DAY;

    const bankAnswer = fencedAnswer(JSON.stringify({ bank: "Rabobank", balance: "1234.56 EUR" }), {
      label: BANK_DATA_FENCE,
      value: "deadbeef01234567",
      at: w.clock.now,
    });
    w.reads.note("task-1", w.clock.now);
    w.append(w.piFile, w.piTurn("call-bank", bankAnswer));

    // Scoped delete of bank-data scrubs bank content without touching shared panel stores,
    // while keeping Google's pre-aged conversation content, hand-over file, and due read hour intact.
    await savedBoth.deleteNow(BANK_DATA_FENCE);
    expect(panelSweeps).toHaveLength(0);
    expect(panelDeleteAllCount).toBe(0);
    expect(existsSync(googleFile)).toBe(true);
    expect(w.reads.filesOf("task-1")).toHaveLength(1);
    const afterBankDelete = readFileSync(w.piFile, "utf8");
    expect(afterBankDelete).toContain(bankNote);
    expect(afterBankDelete).not.toContain("1234.56 EUR");
    expect(afterBankDelete).toContain(LENA.subject);
    expect(w.reads.due(w.clock.now)).toContain("task-1");

    // A normal sweep now cleans the pre-aged Google content and hand-over file,
    // passes ONLY age-based cutoffs (never the scoped Remove timestamp) to shared panels,
    // and global deleteNow() clears shared panel stores whole.
    await savedBoth.sweep();
    expect(panelSweeps).toHaveLength(1);
    expect(panelSweeps[0]?.get(BANK_DATA_FENCE)).toBe(w.clock.now - BANK_DATA_KEPT.days * DAY);
    expect(existsSync(googleFile)).toBe(false);
    expect(w.reads.filesOf("task-1")).toEqual([]);
    const afterSweep = readFileSync(w.piFile, "utf8");
    expect(afterSweep).toContain(NOTE);
    expect(afterSweep).not.toContain(LENA.subject);
    await savedBoth.deleteNow();
    expect(panelDeleteAllCount).toBe(1);
  });
});
