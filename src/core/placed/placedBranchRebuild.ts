import { branchRebuildSchema } from "@shared/placement";
import type { WorkOrderChannel, WorkOrderResponse } from "@shared/work";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { TaskService } from "../tasks/taskService";
import type { WorkDevices } from "./workDevices";

/** A working copy there moves the task's branch mark to a rebuilt branch (`working-copy-adopt-branch.md`). */
const WORKING_COPY_ADOPT_BRANCH = contractChange("working-copy-adopt-branch");
/** A working copy's status lists every existing branch carrying the task's mark (`working-copy-marked-branches.md`). */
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
};

// i18n-exempt: internal error returned to crewmate tool answers and developer logs, never shown directly to a person
const UNCONFIRMED_WORDS =
  "The task's branch on that computer could not be confirmed after an interrupted branch move.";

/**
 * Runs a placed task's rebuild declaration while the caller holds the task's
 * copy queue: reconciles any interrupted rebuild first, records
 * `WorkShape.branch_rebuild` before asking that computer to move the mark from
 * `from` to `to`, commits the home branch move (`commit`, which clears
 * `branch_rebuild` atomically) while still holding the queue, or reconciles
 * back to `from` and confirms the computer's actual marked branches on any
 * failure or refusal.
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
  // Persist before asking so a crash, lost reply or failed restore still
  // guards the recorded branch across a home restart.
  context.tasks.placement.setBranchRebuild(taskId, { deviceId, from, to });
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
 * branch home, packing it to move, or starting another rebuild: restores the
 * worker's mark when a valid target is recorded, then confirms via
 * `inf:working-copy:status` that `ownBranch` is the sole branch marked for
 * this task before clearing `branch_rebuild`. Fails closed on any mismatch or
 * unreadable record, leaving the last good home ref and `home_copy` untouched.
 */
export async function reconcileBranchRebuild(
  context: BranchRebuildContext,
  taskId: string,
  deviceId: string,
  ownBranch: string,
): Promise<void> {
  const raw = context.tasks.get(taskId)?.shape?.branch_rebuild;
  if (raw === undefined) return;
  const parsed = branchRebuildSchema.safeParse(raw);
  if (parsed.success) {
    const pending = parsed.data;
    if (pending.deviceId !== deviceId || pending.from !== ownBranch) {
      context.tasks.placement.setBranchRebuild(taskId, null);
      return;
    }
    if (!listsChange(context.devices.version(deviceId)?.changes, WORKING_COPY_ADOPT_BRANCH))
      throw new Error(UNCONFIRMED_WORDS);
    try {
      await context.ask(deviceId, "inf:working-copy:adopt-branch", [
        {
          orderId: context.orderId(pending.to, ownBranch),
          task: taskId,
          from: pending.to,
          to: ownBranch,
          restore: true,
        },
      ]);
    } catch {
      throw new Error(UNCONFIRMED_WORDS);
    }
  }
  if (!listsChange(context.devices.version(deviceId)?.changes, WORKING_COPY_MARKED_BRANCHES))
    throw new Error(UNCONFIRMED_WORDS);
  let status: WorkOrderResponse<"inf:working-copy:status">;
  try {
    status = await context.ask(deviceId, "inf:working-copy:status", [{ task: taskId }]);
  } catch {
    throw new Error(UNCONFIRMED_WORDS);
  }
  const marked = status.markedBranches;
  if (!status.present || !marked || marked.length !== 1 || marked[0] !== ownBranch)
    throw new Error(UNCONFIRMED_WORDS);
  const current = context.tasks.get(taskId);
  if (current?.deviceId === deviceId && current.branch === ownBranch)
    context.tasks.placement.setBranchRebuild(taskId, null);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
