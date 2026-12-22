import { appTool } from "../axi/appToolWords";
import {
  type Forge,
  type ForgeChange,
  ForgeError,
  type HostQueuePlace,
  isSignInForgeFailure,
  isTransientForgeFailure,
} from "../forge";
import type { QueueApprovalRemoval, TaskRecord } from "../storage/taskRecords";
import { candidateHead, standingAuthorization } from "./mergeAuthorization";
import type { MergeGuard, PrOutcome } from "./mergeOutcome";

/** What a merge handed to the host's own merge queue says while the host holds it there. */
export const HOST_QUEUE_WAITING_WORDS = "waiting for the merge queue";

function hostPlace(forge: Forge): string {
  return forge.place ?? "the project's host";
}

/**
 * The host's own merge queue holds the change, or will once the branch's
 * rules let it (auto-merge on): nothing merged yet, and the host merges or
 * removes it.
 */
export function hostQueued(forge: Forge, change: ForgeChange): PrOutcome {
  const place = hostPlace(forge);
  return {
    ok: false,
    text: `Cannot merge yet - ${HOST_QUEUE_WAITING_WORDS}: ${place} holds ${forge.label(change)} at ${change.headSha} for the branch's merge queue: queued there, or on GitHub's auto-merge, which adds it once the branch's rules let it. It is not merged: ${place} merges it once the queue's own checks pass, or removes it.`,
    plain: HOST_QUEUE_WAITING_WORDS,
    stop: "host-queue",
  };
}

/** The host removed the change from its own merge queue without merging it: nothing is sent again unasked. */
export function hostRemoved(forge: Forge, change: ForgeChange): PrOutcome {
  return {
    ok: false,
    text: `Cannot merge: ${hostPlace(forge)} removed ${forge.label(change)} from the branch's merge queue without merging it, and its page there says why. Nothing is sent again at ${change.headSha} unasked: a new version goes to the queue once its repair is declared with ${appTool("check_change")} conflictRepair, and this one goes once more on its crewmate's answer to the removal (${appTool("check_change")}'s answered verdict at this version) when nothing in it is left to change.`,
    plain: "it was removed from the merge queue without merging",
    stop: "host-removed",
  };
}

/**
 * A person or the project's own automation took the change out of the
 * host's merge queue on purpose, or turned off its auto-merge: the project
 * holds it, and nothing is sent again at that version unasked.
 */
export function hostHeld(forge: Forge, change: ForgeChange): PrOutcome {
  return {
    ok: false,
    text: `Cannot merge yet: a person or the project's own automation took ${forge.label(change)} out of the branch's merge queue on purpose, or turned off its auto-merge, and ${hostPlace(forge)}'s page for it says who. The project holds it: nothing is sent again at ${change.headSha} under this approval, and no answer to the removal sends it. It merges if the project puts it back; a new version goes once its repair is declared with ${appTool("check_change")} conflictRepair.`,
    plain: "the project took it out of the merge queue on purpose",
    stop: "host-held",
  };
}

/** Where a pull request stands with the host's merge queue; undefined from a host with none. */
async function hostQueuePlace(forge: Forge, number: number): Promise<HostQueuePlace | undefined> {
  if (forge.queuePlace) return forge.queuePlace(number);
  return forge.inHostQueue ? { queued: await forge.inHostQueue(number) } : undefined;
}

/**
 * Where the approval's version stands with the host's own merge queue
 * (docs/forge.md, "The host's merge queue"), read before anything is sent:
 * still queued, or on auto-merge by anyone, waits on; merged is the merge;
 * out of the queue and open, it was removed. One a person or the project's
 * own automation took out on purpose waits for the project to put it back and
 * is never sent unasked; one the host removed is sent only on its crewmate's
 * answer to that removal. The captain's own click sends either. A version the
 * approval never handed over is read only before a send the app makes on its
 * own: an app-given approval minds every exit of that version, the captain's
 * only those since their click, which decided on the earlier ones. Undefined
 * when nothing holds the send. `ended` reads the pull request again, since
 * the host may have merged or closed it between the two reads: that outcome,
 * or undefined while it is open.
 */
export async function hostQueueStop(
  forge: Forge,
  change: ForgeChange,
  guard: MergeGuard,
  ended: (number: number) => Promise<PrOutcome | undefined>,
): Promise<PrOutcome | undefined> {
  const handed = guard.handed?.();
  if ((!handed && !guard.unattended) || change.number === undefined) return undefined;
  let place: HostQueuePlace | undefined;
  try {
    place = handed
      ? await hostQueuePlace(forge, change.number)
      : await forge.queuePlaceBeforeSend?.(
          change.number,
          guard.head,
          guard.issuer === "autonomy" ? undefined : guard.approvedAt,
        );
  } catch (caught) {
    // A typed stop, never a throw: a reviewed pull request's kept approval
    // records its wait and its retry only from an answer.
    if (!(caught instanceof ForgeError)) throw caught;
    return {
      ok: false,
      // i18n-exempt: served to the crewmate in the merge answer, stays English
      text: `Cannot merge yet: ${caught.message}`,
      problem: caught.message,
      stop: isSignInForgeFailure(caught)
        ? "sign-in"
        : isTransientForgeFailure(caught)
          ? "transient"
          : "refused",
    };
  }
  if (!place) return undefined;
  if (place.queued || place.armed) return hostQueued(forge, change);
  if (!handed && !place.out) return undefined;
  const settled = await ended(change.number);
  if (settled) return settled;
  if (!guard.unattended) return undefined;
  if (handed?.held || place.out === "taken-out") return hostHeld(forge, change);
  return handed?.answered ? undefined : hostRemoved(forge, change);
}

/**
 * The approval's version moved: auto-merge the app turned on for it
 * under this approval would merge the new one, which nobody approved, so
 * it is turned off first; auto-merge anyone else turned on stays. A
 * failed attempt stops the run as a hiccup, read again soon, never a
 * wait that leaves it on.
 */
export async function takeBackAutoMerge(
  forge: Forge,
  change: ForgeChange,
  guard: MergeGuard,
): Promise<PrOutcome | undefined> {
  if (!guard.handedAny?.() || !forge.turnOffOwnAutoMerge || change.number === undefined)
    return undefined;
  try {
    await forge.turnOffOwnAutoMerge(change.number);
    return undefined;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return {
      ok: false,
      text: `Cannot merge yet: the pull request moved past ${guard.head}, and the auto-merge the app turned on for that version could not be turned off yet: ${message}`,
      plain: "it changed after the version you approved",
      problem: message,
      stop: "transient",
    };
  }
}

/**
 * An ended approval that turned on auto-merge on the host's merge queue
 * leaves it on only when an approval standing now covers the same pull
 * request at the same version, as a new click on it mints: left on
 * otherwise, it would merge whatever version the pull request reaches
 * next, which nobody approved.
 */
export function autoMergeStillApproved(record: TaskRecord, removal: QueueApprovalRemoval): boolean {
  const standing = standingAuthorization(record.delivery);
  return (
    standing !== undefined &&
    candidateHead(standing) === removal.head &&
    (standing.review?.number ?? standing.target.prNumber) ===
      (removal.review?.number ?? removal.target.prNumber) &&
    standing.target.host === removal.target.host &&
    standing.target.owner === removal.target.owner &&
    standing.target.name === removal.target.name
  );
}
