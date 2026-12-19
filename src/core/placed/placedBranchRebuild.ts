import { branchRebuildSchema } from "@shared/placement";
import type { WorkOrderChannel, WorkOrderResponse } from "@shared/work";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { TaskService } from "../tasks/taskService";
import type { WorkDevices } from "./workDevices";

/** A working copy there moves the task's branch mark to a rebuilt branch (`working-copy-adopt-branch.md`). */
const WORKING_COPY_ADOPT_BRANCH = contractChange("working-copy-adopt-branch");
/** A working copy's status reports marked branches with heads and restore verifies expectedHead (`working-copy-marked-branches.md`). */
const WORKING_COPY_MARKED_BRANCHES = contractChange("working-copy-marked-branches");

/** The outcome of running a placed task's rebuild declaration on its task queue. */
export type PlacedRebuildOutcome =
  | { outcome: "moved" }
  | { outcome: "changed" }
  | { outcome: "refused"; refused: string; restoreError?: string }
  | { outcome: "failed"; error: string; restoreError?: string };

/** What branch rebuild and recovery need from `PlacedCopies`, already inside the task's copy queue. */
export type BranchRebuildContext = {
  tasks: TaskService;
  devices: WorkDevices;
  ask: <C extends WorkOrderChannel>(
    deviceId: string,
    channel: C,
    args: unknown,
  ) => Promise<WorkOrderResponse<C>>;
  orderId: (from: string, to: string) => string;
  /** The commit `refs/heads/<branch>` holds on this home, if any, used to cross-check a saved `home_copy` checkpoint during invalid-record recovery. */
  homeBranchHead: (taskId: string, branch: string) => Promise<string | undefined>;
};

/** A full git commit SHA (SHA-1 or SHA-256), matching `commitSchema`. */
const COMMIT_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// i18n-exempt: internal error returned to crewmate tool answers and developer logs, never shown directly to a person
const UNCONFIRMED_WORDS =
  "The task's branch on that computer could not be confirmed after an interrupted branch move.";

/**
 * Runs a placed task's rebuild declaration while the caller holds the task's
 * copy queue: reconciles any interrupted rebuild first, confirms `from` is the
 * sole marked branch there and records `WorkShape.branch_rebuild` (with its
 * current commit `fromHead`) before asking that computer to move the mark from
 * `from` to `to`, commits the home branch move (`commit`, which clears
 * `branch_rebuild` atomically) while still holding the queue, or reconciles
 * back to `from` and confirms the computer's actual marked branch and commit on
 * any failure or refusal.
 */
export async function rebuildPlacedBranch(
  context: BranchRebuildContext,
  taskId: string,
  expectedDeviceId: string | null,
  from: string,
  to: string,
  commit: () => string | undefined,
): Promise<PlacedRebuildOutcome | undefined> {
  const record = context.tasks.get(taskId);
  if (!record || record.branch !== from || (record.deviceId ?? null) !== expectedDeviceId)
    return { outcome: "changed" };
  const deviceId = record.deviceId;
  if (!deviceId) return undefined;
  if (from === to)
    return {
      outcome: "failed",
      // i18n-exempt: served to the crewmate in check_change's answer, never shown directly to a person
      error: `${to} is already this task's branch.`,
    };
  if (!context.devices.inReach(deviceId))
    return {
      outcome: "failed",
      // i18n-exempt: served to the crewmate in check_change's answer, never shown directly to a person
      error: "The computer holding the task's working copy is out of reach.",
    };
  const changes = context.devices.version(deviceId)?.changes;
  if (
    !listsChange(changes, WORKING_COPY_ADOPT_BRANCH) ||
    !listsChange(changes, WORKING_COPY_MARKED_BRANCHES)
  )
    return {
      outcome: "failed",
      // i18n-exempt: served to the crewmate in check_change's answer, never shown directly to a person
      error:
        "The computer holding the task's working copy needs an Infinitary update before it can move the task to another branch.",
    };
  if (record.shape?.branch_rebuild !== undefined) {
    try {
      await reconcileBranchRebuild(context, taskId, deviceId, from);
    } catch (caught) {
      return { outcome: "failed", error: messageOf(caught) };
    }
  }
  const beforeAdopt = context.tasks.get(taskId);
  if (!beforeAdopt || beforeAdopt.branch !== from || beforeAdopt.deviceId !== deviceId)
    return { outcome: "changed" };
  // Confirm `from` is the sole marked branch there and capture its commit SHA
  // before moving the mark so recovery verifies the original ref before restoring.
  let fromHead: string;
  try {
    const status = await context.ask(deviceId, "inf:working-copy:status", [
      { task: taskId, includeMarkedBranches: true },
    ]);
    const marked = status.markedBranches;
    if (!status.present || !marked || marked.length !== 1 || marked[0]?.branch !== from)
      return { outcome: "failed", error: UNCONFIRMED_WORDS };
    fromHead = marked[0].head;
  } catch (caught) {
    return { outcome: "failed", error: messageOf(caught) };
  }
  const ready = context.tasks.get(taskId);
  if (!ready || ready.branch !== from || ready.deviceId !== deviceId) return { outcome: "changed" };
  // Persist before asking so a crash, lost reply or failed restore still
  // guards the recorded branch and its pre-move commit across a home restart.
  context.tasks.placement.setBranchRebuild(taskId, { deviceId, from, to, fromHead });
  const tryReconcile = () =>
    reconcileBranchRebuild(context, taskId, deviceId, from).then(
      () => undefined,
      (error: unknown) => messageOf(error),
    );
  try {
    await context.ask(deviceId, "inf:working-copy:adopt-branch", [
      { orderId: context.orderId(from, to), task: taskId, from, to },
    ]);
  } catch (caught) {
    const restoreError = await tryReconcile();
    return {
      outcome: "failed",
      error: messageOf(caught),
      ...(restoreError ? { restoreError } : {}),
    };
  }
  let refused: string | undefined;
  try {
    refused = commit();
  } catch (caught) {
    await tryReconcile();
    throw caught;
  }
  if (refused) {
    const restoreError = await tryReconcile();
    return { outcome: "refused", refused, ...(restoreError ? { restoreError } : {}) };
  }
  return { outcome: "moved" };
}

/**
 * Reconciles a persisted `WorkShape.branch_rebuild` before copying the task's
 * branch home, packing it to move, or starting another rebuild: requires
 * verification capability before sending any restore, restores only when the
 * saved record matches this computer and `ownBranch` with `from !== to` (and
 * the worker confirms `refs/heads/<ownBranch>` still points at `fromHead`),
 * then confirms via `inf:working-copy:status` that `ownBranch` is the sole
 * marked branch holding the expected commit before clearing `branch_rebuild`.
 * Inconsistent, self-move or malformed records issue no restore and require a
 * saved `home_copy` checkpoint uncontradicted by home's ref before verifying
 * with the worker, staying armed otherwise until a committed placement
 * transition clears them.
 */
export async function reconcileBranchRebuild(
  context: BranchRebuildContext,
  taskId: string,
  deviceId: string,
  ownBranch: string,
): Promise<void> {
  const record = context.tasks.get(taskId);
  const raw = record?.shape?.branch_rebuild;
  if (raw === undefined) return;
  const parsed = branchRebuildSchema.safeParse(raw);
  const consistent =
    parsed.success &&
    parsed.data.deviceId === deviceId &&
    parsed.data.from === ownBranch &&
    parsed.data.from !== parsed.data.to;
  // Check reachability and verification capability before sending any mutating restore order.
  if (!context.devices.inReach(deviceId)) throw new Error(UNCONFIRMED_WORDS);
  const changes = context.devices.version(deviceId)?.changes;
  if (
    !listsChange(changes, WORKING_COPY_MARKED_BRANCHES) ||
    (consistent && !listsChange(changes, WORKING_COPY_ADOPT_BRANCH))
  )
    throw new Error(UNCONFIRMED_WORDS);
  let expectedHead: string;
  if (consistent) {
    const pending = parsed.data;
    expectedHead = pending.fromHead;
    try {
      await context.ask(deviceId, "inf:working-copy:adopt-branch", [
        {
          orderId: context.orderId(pending.to, ownBranch),
          task: taskId,
          from: pending.to,
          to: ownBranch,
          restore: true,
          expectedHead: pending.fromHead,
        },
      ]);
    } catch {
      throw new Error(UNCONFIRMED_WORDS);
    }
  } else {
    // Malformed, self-move or mismatched record: never issue a restore from it
    // and never clear without positive, uncontradicted commit evidence tied to
    // the task's verified home checkpoint.
    const homeCopySha = record?.shape?.home_copy?.sha;
    if (!homeCopySha || !COMMIT_SHA.test(homeCopySha)) throw new Error(UNCONFIRMED_WORDS);
    const homeRefHead = await context.homeBranchHead(taskId, ownBranch);
    if (homeRefHead !== undefined && homeRefHead !== homeCopySha)
      throw new Error(UNCONFIRMED_WORDS);
    expectedHead = homeCopySha;
  }
  let status: WorkOrderResponse<"inf:working-copy:status">;
  try {
    status = await context.ask(deviceId, "inf:working-copy:status", [
      { task: taskId, includeMarkedBranches: true, expectedHead },
    ]);
  } catch {
    throw new Error(UNCONFIRMED_WORDS);
  }
  const marked = status.markedBranches;
  if (
    !status.present ||
    !marked ||
    marked.length !== 1 ||
    marked[0]?.branch !== ownBranch ||
    marked[0].holdsExpected !== true
  )
    throw new Error(UNCONFIRMED_WORDS);
  const current = context.tasks.get(taskId);
  if (current?.deviceId === deviceId && current.branch === ownBranch)
    context.tasks.placement.setBranchRebuild(taskId, null);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
