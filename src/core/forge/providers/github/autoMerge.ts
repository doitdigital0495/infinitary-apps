import type { ForgeError, HostQueuePlace } from "../../forge";

/**
 * GitHub's auto-merge on a branch with its merge queue (docs/forge.md, "The
 * host's merge queue"). Only GraphQL carries it: the REST pull request says
 * nothing of the queue or of auto-merge.
 */

/** The pull request a merge card's click turns auto-merge on for, read right before. */
export const QUEUE_ENTRY_QUERY =
  "query QueueEntry($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id headRefOid isMergeQueueEnabled isInMergeQueue autoMergeRequest { enabledAt } } } }";

/**
 * Auto-merge at one version: GitHub refuses it when the pull request is no
 * longer at `head`. On a branch with a merge queue GitHub adds the pull
 * request to the queue at once when the branch's rules let it, and later on
 * its own otherwise; the queue merges its own way, so no method is named.
 */
export const ENABLE_AUTO_MERGE =
  "mutation AutoMerge($id: ID!, $head: GitObjectID!) { enablePullRequestAutoMerge(input: {pullRequestId: $id, expectedHeadOid: $head}) { pullRequest { isInMergeQueue } } }";

export const DISABLE_AUTO_MERGE =
  "mutation NoAutoMerge($id: ID!) { disablePullRequestAutoMerge(input: {pullRequestId: $id}) { pullRequest { isInMergeQueue } } }";

/**
 * Where the pull request stands, and its newest queue and auto-merge moves.
 * Ten moves always reach back past the newest entry: each exit follows one.
 */
export const QUEUE_PLACE_QUERY =
  "query QueuePlace($owner: String!, $name: String!, $number: Int!) { viewer { login } repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isInMergeQueue autoMergeRequest { enabledBy { login } } timelineItems(last: 10, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, AUTO_MERGE_ENABLED_EVENT, AUTO_MERGE_DISABLED_EVENT]) { nodes { __typename ... on RemovedFromMergeQueueEvent { reason } ... on AutoMergeDisabledEvent { reasonCode } } } } } }";

type GraphqlError = { message?: string; extensions?: { code?: string } | null } | null;

type Answer<T> = { errors?: GraphqlError[]; data?: T | null } | null;

export type QueueEntryAnswer = Answer<{
  repository?: {
    pullRequest?: {
      id?: string;
      headRefOid?: string;
      isMergeQueueEnabled?: boolean;
      isInMergeQueue?: boolean;
      autoMergeRequest?: object | null;
    } | null;
  } | null;
}>;

export type QueuePlaceAnswer = Answer<{
  viewer?: { login?: string } | null;
  repository?: {
    pullRequest?: {
      id?: string;
      isInMergeQueue?: boolean;
      autoMergeRequest?: { enabledBy?: { login?: string } | null } | null;
      timelineItems?: { nodes?: (QueueMove | null)[] | null } | null;
    } | null;
  } | null;
}>;

export type MutationAnswer = Answer<Record<string, { pullRequest?: object | null } | null>>;

type QueueMove = { __typename?: string; reason?: string | null; reasonCode?: string | null };

/** What a merge card's click does on this branch, from `QUEUE_ENTRY_QUERY`'s answer. */
export type QueueEntry =
  /** No merge queue, or a GitHub that has no such fields: the ordinary merge. */
  | { way: "merge" }
  /** Queued, or auto-merge already on, by anyone: nothing more is sent. */
  | { way: "already" }
  | { way: "arm"; id: string; head: string };

/**
 * `unread` makes the error for an answer that does not say, given GitHub's
 * own messages (empty when it gave none).
 */
export function queueEntryOf(
  answer: QueueEntryAnswer,
  unread: (messages: string) => ForgeError,
): QueueEntry {
  if (answer?.errors?.length) {
    // An Enterprise Server from before merge queues knows none of these fields.
    if (answer.errors.every((error) => error?.extensions?.code === "undefinedField"))
      return { way: "merge" };
    throw unread(messagesOf(answer.errors));
  }
  const pull = answer?.data?.repository?.pullRequest;
  if (!pull?.id || !pull.headRefOid || typeof pull.isMergeQueueEnabled !== "boolean")
    throw unread("");
  if (!pull.isMergeQueueEnabled) return { way: "merge" };
  if (pull.isInMergeQueue || pull.autoMergeRequest) return { way: "already" };
  return { way: "arm", id: pull.id, head: pull.headRefOid };
}

/** `unread` as for `queueEntryOf`. */
export function queuePlaceOf(
  answer: QueuePlaceAnswer,
  unread: (messages: string) => ForgeError,
): { id: string; place: HostQueuePlace } {
  const pull = answer?.data?.repository?.pullRequest;
  if (answer?.errors?.length || !pull?.id || typeof pull.isInMergeQueue !== "boolean")
    throw unread(answer?.errors?.length ? messagesOf(answer.errors) : "");
  const viewer = answer?.data?.viewer?.login;
  const by = pull.autoMergeRequest?.enabledBy?.login;
  const out = outOf((pull.timelineItems?.nodes ?? []).filter((move) => move !== null));
  return {
    id: pull.id,
    place: {
      queued: pull.isInMergeQueue,
      ...(pull.autoMergeRequest
        ? { armed: viewer !== undefined && by === viewer ? ("own" as const) : ("other" as const) }
        : {}),
      ...(out ? { out } : {}),
    },
  };
}

/**
 * Why GitHub did not do a mutation, in its own words (empty when it gave
 * none); undefined when it answered with the pull request and no error.
 */
export function refusalOf(answer: MutationAnswer, field: string): string | undefined {
  if (answer?.errors?.length) return messagesOf(answer.errors);
  return answer?.data?.[field]?.pullRequest ? undefined : "";
}

/**
 * How the pull request last left the queue or lost its auto-merge: the moves
 * after its newest entry (added to the queue, or auto-merge turned on).
 * GitHub names an exit someone chose - a removal asked through the API or
 * the queue's page, reason `manual`, or auto-merge turned off by hand,
 * reason code `manually_disabled` - apart from its own, such as failed
 * checks of the queue's group or a conflict; the two can follow each other,
 * so any chosen exit among them decides.
 */
function outOf(moves: QueueMove[]): HostQueuePlace["out"] {
  let out: HostQueuePlace["out"];
  for (const move of [...moves].reverse()) {
    if (move.__typename === "AddedToMergeQueueEvent" || move.__typename === "AutoMergeEnabledEvent")
      break;
    if (move.reason?.toLowerCase() === "manual") return "taken-out";
    if (move.reasonCode?.toLowerCase() === "manually_disabled") return "taken-out";
    out = "host";
  }
  return out;
}

function messagesOf(errors: GraphqlError[]): string {
  return errors
    .map((error) => error?.message)
    .filter((message): message is string => typeof message === "string" && message !== "")
    .join(" ");
}
