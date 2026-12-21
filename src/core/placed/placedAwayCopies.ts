/**
 * Keeping and then removing the copy a task left on a computer it moved off while that computer
 * was out of reach, for `PlacedCopies`. A drop keeps first through the host's `keepAwayCopy`, the
 * class's own method, so every keep is one call of it.
 */
import { HERE } from "@shared/deviceNames";
import type { AwayCopy } from "@shared/placement";
import type { WorkOrderChannel, WorkOrderResponse } from "@shared/work";
import type { BundledRef } from "@shared/workCopies";
import { awayCopyRefFor } from "../workspace/workspaceService";
import type { PlacedCopiesOptions } from "./placedCopies";

export type AwayCopyHost = {
  options: PlacedCopiesOptions;
  ask: <C extends WorkOrderChannel>(
    deviceId: string,
    channel: C,
    args: unknown,
  ) => Promise<WorkOrderResponse<C>>;
  take: (
    deviceId: string,
    taskId: string,
    repoDir: string,
    ref: BundledRef,
    to: string,
  ) => Promise<string | null>;
  keepAwayCopy: (
    deviceId: string,
    taskId: string,
    left: AwayCopy,
    folder: string | undefined,
  ) => Promise<void>;
};

/**
 * The copy a task left on a computer it moved off while that computer was
 * out of reach, now that it is back (docs/helper.md, "Moving a task off a
 * computer that is out of reach"): its conversation there is closed for
 * good, so that computer stops running the task; what its working copy
 * holds that never merged is saved there as one commit and brought here,
 * onto a ref of its own in the task's project (`awayCopyRefFor`); and
 * the record notes the commit, the ref and the folder there, once. The
 * working copy and the task's folder there stay as they are.
 */
export async function keepAwayCopy(
  host: AwayCopyHost,
  deviceId: string,
  taskId: string,
  left: AwayCopy,
  folder: string | undefined,
): Promise<void> {
  if (left.kept) return;
  const record = host.options.tasks.get(taskId);
  if (!record) return;
  await host.options.closeThere(deviceId, taskId, `left-close:${taskId}:${left.at}`);
  const status = await host.ask(deviceId, "inf:working-copy:status", [{ task: taskId }]);
  const kept: NonNullable<AwayCopy["kept"]> = { at: host.options.now() };
  if (status.present) {
    if (folder) kept.folder = folder;
    const saved = (
      await host.ask(deviceId, "inf:working-copy:keep", [
        { orderId: `left-keep:${taskId}:${left.at}`, task: taskId },
      ])
    ).kept;
    const repoDir = saved ? await host.options.homeRepo(record.repoId ?? null) : undefined;
    // Work it saved that has nowhere to land here is not kept yet: the next contact tries again.
    if (saved && !repoDir)
      throw new Error(`${HERE.this} has no repository for its project to save it in`);
    if (saved && repoDir) {
      const ref = awayCopyRefFor(taskId, left.at);
      const sha = await host.take(deviceId, taskId, repoDir, "kept", ref);
      if (sha !== saved.sha) throw new Error("The kept work that arrived is not what was kept.");
      kept.sha = sha;
      kept.ref = ref;
    }
  }
  const now = host.options.tasks.get(taskId);
  const entries = now?.shape?.away_copies ?? [];
  if (!now || !entries.some((entry) => entry.from === deviceId && entry.at === left.at)) return;
  const name = host.options.deviceName(deviceId);
  host.options.tasks.placement.setAwayCopies(
    taskId,
    entries.map((entry) =>
      entry.from === deviceId && entry.at === left.at ? { ...entry, kept } : entry,
    ),
    {
      text: kept.sha
        ? `${name} is back: it stopped running this task, and the working copy it left there stays there; what it held that never merged is saved here at ${kept.ref}`
        : status.present
          ? `${name} is back: it stopped running this task, and the working copy it left there stays there; it held nothing that never merged`
          : `${name} is back and stopped running this task; it holds no working copy of it`,
    },
  );
  host.options.awayCopyKept?.(taskId);
}

/**
 * The copy goes once its work is saved here (`keepAwayCopy`, first if it
 * was not yet) and its conversation's record is brought home, since this
 * Mac copied it last at a turn's end there and sessions are never pruned:
 * the working copy is retired there against what was kept, then the
 * task's folder there is removed, and the record notes when.
 */
export async function dropAwayCopy(
  host: AwayCopyHost,
  deviceId: string,
  taskId: string,
  folder?: string,
): Promise<void> {
  const leftNow = () =>
    host.options.tasks
      .get(taskId)
      ?.shape?.away_copies?.findLast((entry) => entry.from === deviceId);
  const left = leftNow();
  if (!left || left.kept?.removed !== undefined) return;
  if (!left.kept) await host.keepAwayCopy(deviceId, taskId, left, folder);
  const kept = leftNow()?.kept;
  if (!kept) throw new Error("what it left there is not saved here yet");
  await host.options.copyRecordThere(deviceId, taskId);
  const status = await host.ask(deviceId, "inf:working-copy:status", [{ task: taskId }]);
  if (status.present)
    await host.ask(deviceId, "inf:working-copy:retire", [
      { orderId: `left-retire:${taskId}:${left.at}`, task: taskId, kept: kept.sha ?? null },
    ]);
  await host.ask(deviceId, "inf:session:remove", [
    { orderId: `left-remove:${taskId}:${left.at}`, task: taskId },
  ]);
  const entries = host.options.tasks.get(taskId)?.shape?.away_copies ?? [];
  const name = host.options.deviceName(deviceId);
  host.options.tasks.placement.setAwayCopies(
    taskId,
    entries.map((entry) =>
      entry.from === deviceId && entry.at === left.at && entry.kept
        ? { ...entry, kept: { ...entry.kept, removed: host.options.now() } }
        : entry,
    ),
    {
      text: kept.sha
        ? `The working copy this task left on ${name} is removed there; what it held that never merged stays saved here at ${kept.ref}`
        : `The working copy this task left on ${name} is removed there; it held nothing that never merged`,
    },
  );
}
