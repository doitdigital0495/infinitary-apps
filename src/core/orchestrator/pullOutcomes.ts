/**
 * What the host's own word on a pull request answers a merge with: merged
 * already, closed, held in or removed from its merge queue, not ready, and
 * a merged version other than the approved one. Kept apart from
 * `ChangeMerge` so the kept merge, the settle and the reviewed merges read
 * the same outcomes; `changeMerge.ts` re-exports the ones it exported.
 */
import { fixedHoldWords } from "@shared/holds";
import { englishOf, type Said, said } from "@shared/i18n/said";
import { type KeptPullReview, reviewHolds, reviewWho } from "@shared/pullReview";
import type { Forge, ForgePull, ForgeReadiness } from "../forge";
import { numberLabel, placeWords } from "./changeContext";
import type { MergeGuard, MergeStop, PrOutcome } from "./mergeOutcome";
import { heldPullReview } from "./pullReviews";

export function closedUnmerged(forge: Forge, pull: ForgePull): PrOutcome {
  return {
    ok: false,
    text: `Cannot merge: ${numberLabel(forge, pull.number)} was closed without merging.`,
    plain: "its pull request was closed without merging",
    stop: "closed",
  };
}

export function alreadyMerged(forge: Forge, pull: ForgePull, approved?: string): PrOutcome {
  const other = otherMergedFacts(
    forge.place,
    numberLabel(forge, pull.number),
    pull.headSha,
    approved,
  );
  return {
    ok: true,
    text: `${numberLabel(forge, pull.number)} is already merged ${placeWords(forge)}.${other.told}`,
    ...other.line,
    receipt: mergedReceipt(pull),
  };
}

export function otherMerged(approved: string, merged: string | undefined): string | undefined {
  return merged !== undefined && merged !== approved ? merged : undefined;
}

/**
 * Every merged result's one reading of the version that went in against the
 * approved one: when they differ, the words the crewmate hears (`told`, with
 * its leading space) and the merge's Activity line saying a push made after
 * the approved version went in too, which the captain sees. Empty when they
 * match or either is unknown.
 */
export function otherMergedFacts(
  place: string | null,
  change: string,
  merged: string | undefined,
  approved: string | undefined,
): { told: string; line?: { line: string; lineSaid: Said } } {
  const newer = approved === undefined ? undefined : otherMerged(approved, merged);
  if (!newer) return { told: "" };
  const lineSaid = place ? said("mergedChangeNewerOn", { change, place }) : undefined;
  return {
    // i18n-exempt: served to the crewmate in the merge answer, stays English
    told: ` ${place ?? "The host"} merged version ${newer}, not the approved version ${approved}: a push landed after the merge was approved, and its work is merged without approval. The task's merge line tells the captain.`,
    ...(lineSaid ? { line: { line: englishOf(lineSaid), lineSaid } } : {}),
  };
}

export function mergedReceipt(pull: ForgePull): NonNullable<PrOutcome["receipt"]> {
  return {
    head: pull.headSha,
    ...(pull.mergedSha ? { sha: pull.mergedSha } : {}),
    already: true,
  };
}

export function readinessStops(
  place: string,
): Record<Exclude<ForgeReadiness, "clean">, { stop: MergeStop; plain: string }> {
  return {
    conflict: { stop: "conflict", plain: "it conflicts with newer work in the project" },
    behind: {
      stop: "behind",
      plain: "it is behind the main branch and must be brought up to date",
    },
    blocked: {
      stop: "protected",
      plain: `${place} holds it for a required review or another rule on the main branch`,
    },
    computing: { stop: "computing", plain: `${place} has not worked out whether it can merge yet` },
    draft: { stop: "draft", plain: "its pull request is a draft" },
  };
}

/** What the pinned pull request's own state says about merging it now; undefined when it may. */
export function readinessStop(
  forge: Forge,
  pull: ForgePull,
  guard: Pick<MergeGuard, "head">,
  /** The review the task keeps for its pull request (`delivery.pullReview`). */
  kept?: KeptPullReview,
): PrOutcome | undefined {
  const label = numberLabel(forge, pull.number);
  const place = forge.place ?? "the project's host";
  if (pull.merged || pull.state !== "open") {
    return {
      ok: false,
      text: `Cannot merge: ${label} is no longer open.`,
      plain: "its pull request is no longer open",
      stop: "closed",
    };
  }
  if (pull.headSha !== guard.head) {
    return {
      ok: false,
      text: `Cannot merge yet: ${label} moved to ${pull.headSha}; the approval covers ${guard.head}.`,
      plain: "it changed after the version you approved",
      stop: "moved",
    };
  }
  if (pull.readiness === "clean") return undefined;
  const { stop, plain } = readinessStops(place)[pull.readiness];
  // A blocked pull request whose review still holds it waits for the
  // reviewers (docs/forge.md, "A review the host requires"); the captain
  // reads who in the kept merge's catalog words, the first mate here. A read
  // that cannot say keeps the review kept for this version, so one
  // unanswered read never turns the wait into another and back.
  const review =
    !pull.review || pull.review.state === "unknown"
      ? (heldPullReview(kept, pull.number, pull.headSha) ?? pull.review)
      : pull.review;
  if (pull.readiness === "blocked" && review && reviewHolds(review)) {
    const who = reviewWho(review);
    // i18n-exempt: tool text the first mate reads, never shown to a person
    const waits = `Cannot merge yet: ${place} holds ${label} for a review (${review.state}${who ? `: ${who}` : ""}).`;
    return { ok: false, text: `${waits} ${fixedHoldWords("host-rules")}`, plain, stop: "review" };
  }
  return {
    ok: false,
    text: `Cannot merge yet: ${place} reads ${label} as ${pull.readiness}. ${fixedHoldWords("host-rules")}`,
    plain,
    stop,
  };
}
