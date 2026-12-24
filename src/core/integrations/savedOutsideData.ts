import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { AwayCopy, ComputerMove } from "@shared/placement";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import {
  type KeptOutsideData,
  type OutsideDataDeleted,
  outsideDataDeletedNote,
} from "@shared/savedOutsideData";
import { type AppPaths, crewmateSessionsDir, crewmateTempDir } from "../paths";
import {
  type LegacyCalls,
  type Scrubbed,
  scrubText,
  scrubValue,
} from "../storage/outsideDataScrub";
import type { TaskRecord } from "../storage/taskRecords";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";
import {
  ClaudeFiles,
  conversationFiles,
  type DueFile,
  type DueKind,
  dueIn,
  dueRule,
  keptWrites,
  rewriteDue,
  sessionIdsIn,
  textFilesUnder,
} from "./outsideDataFiles";
import { FIRSTMATE_READER, type OutsideFile, type OutsideReads } from "./outsideReads";

/**
 * Words from outside, kept no longer than their kind declares (INF-952,
 * INF-1094; docs/task-retention.md, "Words from outside").
 *
 * The integrations fence what an agent reads from a kind that declares it
 * (`@shared/outsideData`) and note which conversation received it, and when
 * (`OutsideReads`). This pass puts a short note where those words were, in
 * the files that conversation is saved in - the session the app keeps, its
 * copy of a Claude session, and the Claude client's own transcript with the
 * outputs it saved beside it - and in the rules' runs that carried them.
 * Every file and every other line stays; the captain's D2 keeps sessions,
 * and their answer on INF-952 chose replacing a passage over removing one.
 * A crewmate's conversation on a computer that runs work is replaced there,
 * through that computer, with this Mac's copy of its record (`placed`).
 *
 * `sweep` replaces what is past its kind's days, reading only the
 * conversations the ledger names; `deleteNow` replaces everything read so
 * far in every conversation, words read before the fence existed included
 * (`LegacyCalls`). A conversation in a turn is never rewritten under its
 * writer: it is let go of first, between turns, and one still working, or
 * on a computer out of reach or not updated yet, is read again on a later
 * sweep.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a computer move still holds another copy of the task's hand-over
 * folder that this pass cannot clear:
 * - `moving`: work is crossing while the record still names `from`.
 * - `retiring`: a remote `from` still on the computer list keeps its folder
 *   until `retireMoved` removes it (`away` and `joined` leave no copy for the
 *   move to retire; `this-mac` goes in this pass).
 * - `undoing`: a failed move may have unpacked files on a remote `to` still on
 *   the computer list until `undoMovedDestination` removes it.
 */
function moveHoldsAnotherCopy(
  move: ComputerMove | undefined,
  computers?: readonly string[],
): boolean {
  if (!move) return false;
  if (move.phase === "moving") return true;
  if (move.phase === "retiring")
    return (
      move.from !== RUNS_ON_THIS_MAC &&
      !move.away &&
      !move.joined &&
      (!computers || computers.includes(move.from))
    );
  if (move.phase === "undoing")
    return move.to !== RUNS_ON_THIS_MAC && (!computers || computers.includes(move.to));
  return false;
}

/**
 * The files whose last save by `before` is due: saving a file again replaced
 * the copy in the folder, which goes by that later save's own time.
 */
function dueNames(
  saves: readonly OutsideFile[],
  due: readonly OutsideFile[],
  before = Number.POSITIVE_INFINITY,
): string[] {
  const last = new Map<string, OutsideFile>();
  for (const save of saves)
    if (save.at <= before && save.at >= (last.get(save.file)?.at ?? Number.NEGATIVE_INFINITY))
      last.set(save.file, save);
  return [...last.values()].filter((save) => due.includes(save)).map((save) => save.file);
}

/**
 * The due files to remove from the first mate's own copy of the folder. A task
 * on another computer saves there, so what stands here is an original from
 * before its move, which no later save replaced.
 */
function dueInHomeFolder(
  record: TaskRecord,
  dueEntries: readonly OutsideFile[],
  dueSaved: readonly string[],
): readonly string[] {
  if (record.deviceId) return dueEntries.map((entry) => entry.file);
  return dueSaved;
}

function leftKey(copy: AwayCopy, file: string): string {
  return `${copy.from}:${copy.at}:${file}`;
}

function hasMovePack(moveDir: string): boolean {
  if (!existsSync(moveDir)) return false;
  try {
    return readdirSync(moveDir).some((name) => name.endsWith(".pack"));
  } catch {
    return false;
  }
}

/**
 * What one placed task's visit came to (`SavedOutsideDataOptions.placed`):
 * its conversation there and this Mac's copy changed or held nothing due,
 * it is working (`waiting`, which that computer answers after it removed the
 * files named), this Mac could not ask that computer yet (`unasked`, so
 * those files are still there), its computer is no longer on the list
 * (`gone`, so this Mac's copy is all there is), or it follows once its
 * computer is back in reach or updated.
 */
export type PlacedOutsideVisit =
  | "changed"
  | "unchanged"
  | "waiting"
  | "unasked"
  | "gone"
  | OutsideLater;

/** A conversation or folder that follows once its computer is back in reach, or updated. */
export type OutsideLater = { computer: string; until: "reach" | "update" };

/** What is due in one pass, as data a computer that runs work can be sent. */
export type OutsideDue = { kinds: readonly DueKind[]; legacy: readonly LegacyCalls[] };

export type SavedOutsideDataOptions = {
  paths: AppPaths;
  reads: OutsideReads;
  task: (taskId: string) => TaskRecord | undefined;
  tasks: () => readonly TaskRecord[];
  /** Each fenced kind and how long its words stay (`IntegrationBinding.kept`). */
  kept: () => readonly KeptOutsideData[];
  /** The names an unfenced call reached each kind by. */
  legacy: () => readonly LegacyCalls[];
  /** Every folder the Claude client keeps transcripts in: `~/.claude` and each Claude account's own. */
  claudeConfigDirs: () => readonly string[];
  /** The first mate's Claude session ids, the current one before its first copy included. */
  firstmateClaudeSessions: () => readonly string[];
  /** The live conversations' owners: the supervisor's crewmates and the first mate. */
  conversations: {
    /** In a turn, or opening: its files are left for a later sweep, unread. */
    busy: (reader: string) => boolean;
    /** Let go of it between turns, so its next turn opens it from its files; false when it could not. */
    release: (reader: string) => Promise<boolean>;
    /** A live conversation holds its files now. */
    held: (reader: string) => boolean;
  };
  /**
   * A task whose conversation a computer that runs work holds: what is due
   * goes there, by that computer, and from this Mac's copy of its record
   * (`PlacedSessions.deleteOutside`), with the files from outside due in
   * its hand-over folder there, by kept name. Any answer but `gone`,
   * `unasked` or a later one means that computer removed them.
   */
  placed: (
    record: TaskRecord,
    due: OutsideDue,
    files: readonly string[],
  ) => Promise<PlacedOutsideVisit>;
  /**
   * The files from outside due in the folder a task left on a computer it
   * moved off while that computer was out of reach
   * (`PlacedSessions.deleteLeftOutside`), by kept name: undefined once that
   * computer removed them. It never throws, so what one left computer cannot
   * do holds back neither the task's own files nor another task's.
   */
  left: (
    taskId: string,
    deviceId: string,
    due: OutsideDue,
    files: readonly string[],
  ) => Promise<OutsideLater | undefined>;
  /** Computers currently on the Devices list; a retiring, undoing or left computer removed from it holds nothing. */
  computers?: () => readonly string[];
  /** The rules' runs: their prompts and events, rewritten by their one writer. */
  runs: { rewrite: (scrub: (text: string, at: number) => Scrubbed<string>) => number };
  /** The first mate's messages no turn was handed yet, rewritten by their one writer. */
  inbox: { rewrite: (scrub: (payload: unknown) => Scrubbed<unknown>) => number };
  /**
   * Panels' stores that hold words from outside (`PanelOutsideData`): each
   * sweep drops their keys past the cutoff of a kind they read, and the
   * captain's delete empties them. Absent, no panel reads a kept kind.
   */
  panels?: {
    sweep: (cutoffs: ReadonlyMap<string, number>) => number;
    deleteAll: () => number;
  };
  now: () => number;
  log: (line: string) => void;
  /** Optional hook called when outside data is deleted (label omitted for global Data delete). */
  onDelete?: (label?: string) => void;
  /** Optional hook called on each retention sweep to expire local provider caches. */
  onSweep?: () => void;
};

/** `left` marks one whose own conversation is done: only a folder it left elsewhere still waits. */
type Later = OutsideLater & { left?: true };

type Visit = "changed" | "unchanged" | "waiting" | "held" | "gone" | Later;

/** This pass is through with the conversation, though a copy of a due file elsewhere keeps its name listed. */
function holdsNameOnly(visit: Visit): boolean {
  return visit === "held" || (typeof visit === "object" && visit.left === true);
}

export class SavedOutsideData {
  private pass: Promise<unknown> = Promise.resolve();
  /** Holds whose reachable copies are already cleaned, keyed by task id (`moveHoldKey`). */
  private readonly heldMove = new Map<string, string>();
  /**
   * What each left computer already removed while another copy still keeps
   * the names listed, by task (`leftKey`), so no sweep asks it again. Lost at
   * a restart, which only asks once more.
   */
  private readonly leftDone = new Map<string, Set<string>>();

  constructor(private readonly options: SavedOutsideDataOptions) {}

  /**
   * The captain's delete (when `label` is omitted): everything read so far goes
   * from every conversation, hand-over file and panel store. When `label` is
   * given (e.g. a single provider was removed), only conversation spans, rule
   * runs and hand-over files for that label are deleted; shared panel stores
   * cannot separate keys by provider label, so they remain under ordinary
   * age-based retention and are cleared whole only by the global Delete.
   */
  deleteNow(label?: string): Promise<OutsideDataDeleted> {
    return this.queue(async () => {
      const now = this.options.now();
      if (label) {
        this.options.reads.setDeleteBeforeLabel(label, now);
      } else {
        this.options.reads.setDeleteBefore(now);
        this.panelsDo(() => this.options.panels?.deleteAll());
      }
      this.options.onDelete?.(label);
      const readers = [FIRSTMATE_READER, ...this.options.tasks().map((task) => task.id)];
      const visits = await this.visitAll(readers, { full: true, onlyLabel: label });
      const later = new Map<string, OutsideLater & { conversations: number }>();
      for (const visit of visits) {
        if (typeof visit !== "object") continue;
        const key = `${visit.until}:${visit.computer}`;
        const counted = later.get(key) ?? {
          computer: visit.computer,
          until: visit.until,
          conversations: 0,
        };
        counted.conversations += 1;
        later.set(key, counted);
      }
      return {
        conversations: visits.filter((visit) => visit === "changed").length,
        waiting: visits.filter((visit) => visit === "waiting" || visit === "held").length,
        ...(later.size > 0 ? { elsewhere: [...later.values()] } : {}),
      };
    });
  }

  /** The conversations whose words are now past their days, or before the captain's delete. */
  sweep(): Promise<void> {
    return this.queue(async () => {
      this.options.onSweep?.();
      const cutoffs = this.cutoffs();
      const cutoff = this.cutoff();
      if (cutoff === undefined) return;
      this.panelsDo(() => this.options.panels?.sweep(this.panelCutoffs()));
      const readers = this.options.reads.due(cutoff, cutoffs);
      if (readers.length) await this.visitAll(readers, { full: false });
    });
  }

  /** A panel's store that could not be cleaned is said, and the conversations still go. */
  private panelsDo(run: () => unknown): void {
    try {
      run();
    } catch (error) {
      this.options.log(
        `[outside] panels' stores not cleaned: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** One pass at a time: a delete waits for a sweep under way, and the other way round. */
  private queue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pass.then(run, run);
    this.pass = next.catch(() => {});
    return next;
  }

  /** The moment before which every kept kind's words are due; the longest-kept kind decides. */
  private cutoff(): number | undefined {
    const cutoffs = [...this.cutoffs().values()];
    return cutoffs.length ? Math.min(...cutoffs) : undefined;
  }

  private cutoffs(): Map<string, number> {
    const now = this.options.now();
    const asked = this.options.reads.deleteBefore() ?? Number.NEGATIVE_INFINITY;
    return new Map(
      this.options.kept().map((kind) => {
        const labelAsked =
          this.options.reads.deleteBeforeLabel(kind.label) ?? Number.NEGATIVE_INFINITY;
        return [kind.label, Math.max(now - kind.days * DAY_MS, asked, labelAsked)];
      }),
    );
  }

  /**
   * Cutoffs for shared panel stores: age-based retention and global Delete only,
   * never provider-specific Remove timestamps, since panel keys cannot be
   * separated by provider label.
   */
  private panelCutoffs(): Map<string, number> {
    const now = this.options.now();
    const asked = this.options.reads.deleteBefore() ?? Number.NEGATIVE_INFINITY;
    return new Map(
      this.options.kept().map((kind) => [kind.label, Math.max(now - kind.days * DAY_MS, asked)]),
    );
  }

  private async visitAll(
    readers: readonly string[],
    mode: { full: boolean; onlyLabel?: string },
  ): Promise<Visit[]> {
    const cutoffs = this.cutoffs();
    const cutoff = this.cutoff();
    if (cutoff === undefined) return [];
    const kinds = this.options
      .kept()
      .filter((kind) => !mode.onlyLabel || kind.label === mode.onlyLabel)
      .map((kind) => ({
        label: kind.label,
        until: cutoffs.get(kind.label) ?? Number.NEGATIVE_INFINITY,
        note: outsideDataDeletedNote(kind.what),
      }));
    if (kinds.length === 0) return [];
    const due: OutsideDue = {
      kinds,
      legacy: mode.onlyLabel
        ? this.options.legacy().filter((item) => item.label === mode.onlyLabel)
        : this.options.legacy(),
    };
    const claude = new ClaudeFiles(this.options.claudeConfigDirs(), mode.full);
    const visits: Visit[] = [];
    for (const reader of readers) {
      let visit: Visit;
      try {
        visit = await this.visit(reader, due, claude, mode.full, cutoff, mode.onlyLabel);
      } catch (error) {
        this.options.log(
          `[outside-data] ${reader}: ${error instanceof Error ? error.message : String(error)}`,
        );
        visit = "waiting";
      }
      if (visit === "changed" || visit === "unchanged" || holdsNameOnly(visit)) {
        // Only settle shared ledger hours on an all-provider pass so a scoped
        // provider removal never hides older data from other providers.
        if (!mode.onlyLabel) this.options.reads.settle(reader, cutoff);
      } else if (visit === "gone") {
        this.options.reads.forget(reader);
        this.leftDone.delete(reader);
      }
      // A conversation still working, one this pass could not finish, and
      // one whose computer it could not ask are read again, whole, on the next sweep.
      else this.options.reads.retry(reader);
      if (!holdsNameOnly(visit)) this.heldMove.delete(reader);
      visits.push(visit);
    }
    return visits;
  }

  private async visit(
    reader: string,
    due: OutsideDue,
    claude: ClaudeFiles,
    full: boolean,
    cutoff: number,
    onlyLabel?: string,
  ): Promise<Visit> {
    const rule = dueRule(due.kinds);
    const legacy = due.legacy;
    let records = 0;
    let holdKey: string | undefined;
    let left: Later | undefined;
    let files: string[];
    if (reader === FIRSTMATE_READER) {
      // A rule's events reach the first mate: its runs, and its messages still waiting.
      const at = this.options.now();
      records += this.options.runs.rewrite((text, firedAt) => scrubText(text, rule, firedAt));
      records += this.options.inbox.rewrite((payload) => scrubValue(payload, rule, at));
      files = this.firstmateFiles(claude);
    } else {
      const record = this.options.task(reader);
      if (!record) return "gone";
      // While a move crosses, touching either side's folders races with the pack
      // and could drop a file's name before its packed copy lands on the destination.
      let current = this.whereItWas(record);
      if (typeof current === "string") return current;
      // Files from outside saved into its hand-over folder go once their kind's words do.
      const cutoffs = this.cutoffs();
      const dueEntries = this.options.reads
        .filesOf(reader)
        .filter(
          (entry) =>
            (!onlyLabel || entry.label === onlyLabel) &&
            entry.at <= (cutoffs.get(entry.label) ?? cutoff),
        );
      const handoverDir = join(
        crewmateTempDir(this.options.paths, record.id),
        HANDOVER_IN_DIR_NAME,
      );
      // Before the skip below, which a left computer that is back must not wait behind.
      left = await this.clearLeft(record, due, dueEntries);
      // A move may have started, or ended, while a left computer answered.
      current = this.whereItWas(record);
      if (typeof current === "string") return current;
      // Read again for a file saved while a left computer answered.
      const dueSaved = dueNames(this.options.reads.filesOf(reader), dueEntries);
      const dueHere = dueInHomeFolder(record, dueEntries, dueSaved);
      // On later sweeps under the same hold, skip rereading conversations or
      // ordering the active computer once every reachable copy is already cleaned.
      if (
        !full &&
        !onlyLabel &&
        (left || this.holdsMoveCopy(record, dueSaved, handoverDir)) &&
        !dueHere.some((file) => existsSync(join(handoverDir, file))) &&
        this.options.reads.earliestDue(reader, cutoff) === undefined &&
        this.heldMove.get(reader) === this.moveHoldKey(record, dueSaved)
      ) {
        return left ?? "held";
      }
      if (dueHere.length > 0) {
        for (const file of dueHere) await rm(join(handoverDir, file), { force: true });
        current = this.whereItWas(record);
        if (typeof current === "string") return current;
      }
      if (record.deviceId) {
        // Its conversation is on the computer that runs it: that computer replaces it there.
        const there = await this.options.placed(record, due, dueSaved);
        if (there === "unasked") return "waiting";
        if (typeof there === "object") return there;
        current = this.whereItWas(record);
        if (typeof current === "string") return current;
        if (there !== "gone") {
          if (left || this.holdsMoveCopy(current, dueSaved, handoverDir)) {
            if (there === "changed" || there === "unchanged") {
              if (!onlyLabel) this.heldMove.set(reader, this.moveHoldKey(current, dueSaved));
              return left ?? "held";
            }
            return "waiting";
          }
          this.dropSaves(reader, dueEntries);
          return there;
        }
        // That computer is no longer on the list, so this Mac's copy is all that is left.
      }
      if (left || this.holdsMoveCopy(current, dueSaved, handoverDir)) {
        holdKey = this.moveHoldKey(current, dueSaved);
      } else {
        this.dropSaves(reader, dueEntries);
      }
      files = conversationFiles(
        {
          dir: crewmateSessionsDir(this.options.paths, record.id),
          ...(record.sessionFile ? { token: record.sessionFile } : {}),
          cwd: record.worktreeDir,
        },
        claude,
      );
    }
    if (this.options.conversations.busy(reader)) return "waiting";
    const since = full ? undefined : this.options.reads.earliestDue(reader, cutoff);
    const dueFiles: DueFile[] = [];
    const kept = keptWrites();
    for (const file of files) {
      const found = await dueIn(file, rule, legacy, since, kept);
      if (found) dueFiles.push(found);
    }
    let changed = records;
    if (dueFiles.length > 0) {
      if (!(await this.options.conversations.release(reader))) return "waiting";
      // From here to the last rename nothing yields, so no turn opens these files between them.
      if (this.options.conversations.held(reader)) return "waiting";
      for (const found of dueFiles) changed += rewriteDue(found, rule, legacy);
    }
    if (holdKey !== undefined) {
      if (!onlyLabel) this.heldMove.set(reader, holdKey);
      return left ?? "held";
    }
    return changed ? "changed" : "unchanged";
  }

  /** The task as it is now, unless it went, runs elsewhere than `record` says, or its work is crossing. */
  private whereItWas(record: TaskRecord): TaskRecord | "gone" | "waiting" {
    const now = this.options.task(record.id);
    if (!now) return "gone";
    return now.deviceId !== record.deviceId || now.shape?.computer_move?.phase === "moving"
      ? "waiting"
      : now;
  }

  /**
   * Has each computer the task left a copy on, moving off it while it was out
   * of reach, remove the due files saved before that move
   * (`WorkShape.away_copies`; docs/helper.md, "Moving a task off a computer
   * that is out of reach"). Answers a computer that still has to, if one
   * does; one no longer on the list, or whose copy went, holds nothing.
   */
  private async clearLeft(
    record: TaskRecord,
    due: OutsideDue,
    dueEntries: readonly OutsideFile[],
  ): Promise<Later | undefined> {
    const saves = this.options.reads.filesOf(record.id);
    const done = this.leftDone.get(record.id) ?? new Set<string>();
    const computers = this.options.computers?.();
    let later: Later | undefined;
    for (const copy of record.shape?.away_copies ?? []) {
      if (copy.kept?.removed !== undefined) continue;
      if (computers && !computers.includes(copy.from)) continue;
      const files = dueNames(saves, dueEntries, copy.at).filter(
        (file) => !done.has(leftKey(copy, file)),
      );
      if (files.length === 0) continue;
      const waits = await this.options.left(record.id, copy.from, due, files);
      if (waits) later ??= { ...waits, left: true };
      else for (const file of files) done.add(leftKey(copy, file));
    }
    if (done.size > 0) this.leftDone.set(record.id, done);
    return later;
  }

  /** No copy these saves made is left anywhere the pass reaches: they are listed no longer. */
  private dropSaves(reader: string, saves: readonly OutsideFile[]): void {
    this.options.reads.savesGone(reader, saves);
    if (this.options.reads.filesOf(reader).length === 0) this.leftDone.delete(reader);
  }

  private holdsMoveCopy(
    record: TaskRecord,
    dueSaved: readonly string[],
    handoverDir: string,
  ): boolean {
    if (dueSaved.length === 0) return false;
    const move = record.shape?.computer_move;
    if (moveHoldsAnotherCopy(move, this.options.computers?.())) return true;
    if (
      (move?.phase === "undoing" || move?.phase === "retiring") &&
      hasMovePack(join(this.options.paths.crewmatesDir, record.id, "move"))
    )
      return true;
    return dueSaved.some((file) => existsSync(join(handoverDir, file)));
  }

  private moveHoldKey(record: TaskRecord, dueSaved: readonly string[]): string {
    const move = record.shape?.computer_move;
    const movePart = move ? `${move.phase}:${move.from}:${move.to}:${move.at}` : "local";
    return `${record.deviceId ?? RUNS_ON_THIS_MAC}|${movePart}|${dueSaved.join("\0")}`;
  }

  private firstmateFiles(claude: ClaudeFiles): string[] {
    const { firstmateSessionsDir, firstmateClaudeDir, supervisionSessionsDir, firstmateHomeDir } =
      this.options.paths;
    const files = [
      ...textFilesUnder(firstmateSessionsDir),
      ...textFilesUnder(firstmateClaudeDir),
      ...textFilesUnder(supervisionSessionsDir),
    ];
    const ids = new Set([
      ...sessionIdsIn(firstmateClaudeDir),
      ...this.options.firstmateClaudeSessions(),
    ]);
    for (const id of ids) files.push(...claude.filesOf(id, firstmateHomeDir));
    return files;
  }
}
