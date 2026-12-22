import { describe, expect, it } from "vitest";
import { type Seen, stub } from "../../../../../tests/helpers/githubForgeStub";

// Intent: a kept merge on a branch with GitHub's merge queue turns on
// auto-merge for the approved version instead of adding the pull request to
// the queue again, and never sends one again that a person or the project's
// own automation took out of the queue on purpose. The answers follow the
// shapes of GitHub's public GraphQL schema for these fields and events.
const merging = { number: 23, url: null, branch: "b", headSha: "feedbeef", title: "fix: meter" };

type Pull = {
  id?: string;
  headRefOid?: string;
  commits?: { nodes: { commit: { committedDate: string } }[] };
  isMergeQueueEnabled?: boolean;
  isInMergeQueue?: boolean;
  autoMergeRequest?: { enabledBy?: { login: string } } | null;
  timelineItems?: { nodes: Record<string, unknown>[] };
};

/** GitHub's GraphQL endpoint answering each operation by the name it carries. */
function graphql(answers: Record<string, (seen: Seen) => unknown>) {
  return {
    "POST /graphql": (seen: Seen) => {
      const query = (seen.body as { query: string }).query;
      const operation = /^(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
      const answer = answers[operation];
      return answer ? { json: answer(seen) } : { status: 500, json: { message: operation } };
    },
  };
}

const entry = (pull: Pull) => ({ data: { repository: { pullRequest: pull } } });
const place = (pull: Pull, viewer = "app-signin") => ({
  data: { viewer: { login: viewer }, repository: { pullRequest: pull } },
});
const operations = (seen: Seen[]) =>
  seen.map(
    (request) => /^(?:query|mutation) (\w+)/.exec((request.body as { query: string }).query)?.[1],
  );

describe("auto-merge on a GitHub branch with a merge queue", () => {
  it("turns on auto-merge pinned to the approved version, and sends nothing when the pull request is already queued or on auto-merge", async () => {
    let pull: Pull = {
      id: "PR_kwDOAbc",
      headRefOid: "feedbeef",
      isMergeQueueEnabled: true,
      isInMergeQueue: false,
      autoMergeRequest: null,
    };
    const { forge, seen } = await stub(
      graphql({
        QueueEntry: () => entry(pull),
        AutoMerge: () => ({
          data: { enablePullRequestAutoMerge: { pullRequest: { isInMergeQueue: true } } },
        }),
      }),
    );
    await expect(forge.autoMerge(merging, "feedbeef")).resolves.toEqual({ queued: true });
    expect(operations(seen)).toEqual(["QueueEntry", "AutoMerge"]);
    expect(seen[1]?.body).toMatchObject({ variables: { id: "PR_kwDOAbc", head: "feedbeef" } });

    seen.length = 0;
    pull = { ...pull, isInMergeQueue: true };
    await expect(forge.autoMerge(merging, "feedbeef")).resolves.toEqual({ queued: true });
    pull = { ...pull, isInMergeQueue: false, autoMergeRequest: { enabledBy: { login: "bot" } } };
    await expect(forge.autoMerge(merging, "feedbeef")).resolves.toEqual({ queued: true });
    expect(operations(seen)).toEqual(["QueueEntry", "QueueEntry"]);
  });

  it("leaves a branch without a merge queue, or a GitHub that knows no merge queue, to the ordinary merge", async () => {
    let answer: unknown = entry({
      id: "PR_kwDOAbc",
      headRefOid: "feedbeef",
      isMergeQueueEnabled: false,
      isInMergeQueue: false,
      autoMergeRequest: null,
    });
    const { forge, seen } = await stub(graphql({ QueueEntry: () => answer }));
    await expect(forge.autoMerge(merging, "feedbeef")).resolves.toBeUndefined();
    answer = {
      errors: [
        {
          message: "Field 'isMergeQueueEnabled' doesn't exist on type 'PullRequest'",
          extensions: { code: "undefinedField", typeName: "PullRequest" },
        },
      ],
    };
    await expect(forge.autoMerge(merging, "feedbeef")).resolves.toBeUndefined();
    expect(operations(seen)).toEqual(["QueueEntry", "QueueEntry"]);
    // A GitHub with no GraphQL endpoint at all answers 404.
    const { forge: restOnly } = await stub({});
    await expect(restOnly.autoMerge(merging, "feedbeef")).resolves.toBeUndefined();
  });

  it("turns on nothing for a version the pull request is no longer at, and says why GitHub refused", async () => {
    const pull: Pull = {
      id: "PR_kwDOAbc",
      headRefOid: "c0ffee00",
      isMergeQueueEnabled: true,
      isInMergeQueue: false,
      autoMergeRequest: null,
    };
    let refusal: unknown = {};
    const { forge, seen } = await stub(
      graphql({
        QueueEntry: () => entry(pull),
        AutoMerge: () => refusal,
      }),
    );
    await expect(forge.autoMerge(merging, "feedbeef")).rejects.toMatchObject({
      failure: "refused",
      message: "GitHub did not turn on auto-merge for #23: it is at c0ffee00, not feedbeef",
    });
    expect(operations(seen)).toEqual(["QueueEntry"]);
    refusal = {
      data: { enablePullRequestAutoMerge: null },
      errors: [{ message: "Pull request Protected branch rules not configured for this branch" }],
    };
    await expect(forge.autoMerge(merging, "c0ffee00")).rejects.toMatchObject({
      failure: "refused",
      message:
        "GitHub did not turn on auto-merge for #23: Pull request Protected branch rules not configured for this branch",
    });
  });

  it("reads a version someone took out of the queue on purpose apart from one GitHub removed, from the moves after its newest entry", async () => {
    let pull: Pull = { id: "PR_kwDOAbc", isInMergeQueue: false, autoMergeRequest: null };
    const { forge } = await stub(graphql({ QueuePlace: () => place(pull) }));
    const moves = (...nodes: Record<string, string>[]) => ({ nodes });
    const added = { __typename: "AddedToMergeQueueEvent" };
    const armed = { __typename: "AutoMergeEnabledEvent" };

    pull = {
      ...pull,
      timelineItems: moves(armed, added, {
        __typename: "RemovedFromMergeQueueEvent",
        reason: "manual",
      }),
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: false, out: "taken-out" });
    pull = {
      ...pull,
      timelineItems: moves(armed, {
        __typename: "AutoMergeDisabledEvent",
        reasonCode: "manually_disabled",
      }),
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: false, out: "taken-out" });
    // GitHub's own removal and the auto-merge it turned off with it, in either order.
    pull = {
      ...pull,
      timelineItems: moves(
        armed,
        added,
        { __typename: "RemovedFromMergeQueueEvent", reason: "failed_checks" },
        { __typename: "AutoMergeDisabledEvent", reasonCode: "merge_queue_removed" },
      ),
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: false, out: "host" });
    // A chosen exit beside GitHub's own still decides.
    pull = {
      ...pull,
      timelineItems: moves(
        armed,
        added,
        { __typename: "RemovedFromMergeQueueEvent", reason: "manual" },
        { __typename: "AutoMergeDisabledEvent", reasonCode: "merge_queue_removed" },
      ),
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: false, out: "taken-out" });
    // Put back in, by anyone: only the moves after that entry count.
    pull = {
      ...pull,
      timelineItems: moves(
        armed,
        { __typename: "AutoMergeDisabledEvent", reasonCode: "manually_disabled" },
        armed,
      ),
      autoMergeRequest: { enabledBy: { login: "release-bot" } },
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: false, armed: "other" });
    pull = {
      ...pull,
      isInMergeQueue: true,
      autoMergeRequest: { enabledBy: { login: "app-signin" } },
    };
    expect(await forge.queuePlace(23)).toEqual({ queued: true, armed: "own" });
  });

  // Intent (the task's goal, from MIKO-1249's two sightings): before the app
  // sends a version on its own, it reads how the pull request last left the
  // queue, and only an exit of that very version holds it back.
  it("reads before a first send only the exits that can be that version's: from its commit and the asked time on, and never the app's own turn-off", async () => {
    let queued = true;
    let pull: Pull = {
      id: "PR_kwDOAbc",
      headRefOid: "feedbeef",
      commits: { nodes: [{ commit: { committedDate: "2026-12-22T13:35:00Z" } }] },
      isInMergeQueue: false,
      autoMergeRequest: null,
    };
    const { forge } = await stub(
      graphql({
        QueueEntry: () => entry({ ...pull, isMergeQueueEnabled: queued }),
        QueuePlace: () => place(pull),
      }),
    );
    const read = async (nodes: Record<string, unknown>[], since?: number) => {
      pull = { ...pull, timelineItems: { nodes } };
      return forge.queuePlaceBeforeSend(23, "feedbeef", since);
    };
    const at = (time: string) => ({ createdAt: `2026-12-22T${time}Z` });
    const by = (login: string) => ({ actor: { login } });
    const armed = (login: string) => ({ __typename: "AutoMergeEnabledEvent", ...by(login) });
    const off = (login: string, time: string) => ({
      __typename: "AutoMergeDisabledEvent",
      reasonCode: "manually_disabled",
      ...at(time),
      ...by(login),
    });
    const removed = (reason: string, time: string) => ({
      __typename: "RemovedFromMergeQueueEvent",
      reason,
      ...at(time),
    });
    const held = { queued: false, out: "taken-out" };
    const none = { queued: false };

    // #2841: the release train turned its auto-merge off.
    const train = [armed("release-bot"), off("release-bot", "15:28:37")];
    expect(await read(train)).toEqual(held);
    // Before the captain's click, which decided on it; after it, it holds.
    expect(await read(train, Date.parse("2026-12-22T15:31:07Z"))).toEqual(none);
    expect(await read(train, Date.parse("2026-12-22T15:00:00Z"))).toEqual(held);
    // An older version's removal, before this version's commit.
    expect(await read([removed("manual", "13:00:00")])).toEqual(none);
    expect(await read([removed("failed_checks", "15:44:28")])).toEqual({
      queued: false,
      out: "host",
    });
    // The app's own sign-in turning off what it had turned on is its take-back.
    expect(await read([armed("app-signin"), off("app-signin", "15:00:00")])).toEqual(none);
    // The same sign-in turning off someone else's is a person's choice.
    expect(await read([armed("release-bot"), off("app-signin", "15:00:00")])).toEqual(held);

    expect(await forge.queuePlaceBeforeSend(23, "c0ffee00")).toBeUndefined();
    queued = false;
    expect(await read(train)).toBeUndefined();
  });

  it("never guesses a place from an answer that does not say", async () => {
    const { forge } = await stub(
      graphql({
        QueuePlace: () => ({
          data: { viewer: { login: "app-signin" }, repository: { pullRequest: null } },
          errors: [
            {
              type: "NOT_FOUND",
              message: "Could not resolve to a PullRequest with the number of 23.",
            },
          ],
        }),
      }),
    );
    await expect(forge.queuePlace(23)).rejects.toMatchObject({ failure: "transient" });
  });

  it("turns off only the auto-merge its own sign-in turned on", async () => {
    let pull: Pull = {
      id: "PR_kwDOAbc",
      isInMergeQueue: true,
      autoMergeRequest: { enabledBy: { login: "release-bot" } },
      timelineItems: { nodes: [] },
    };
    const { forge, seen } = await stub(
      graphql({
        QueuePlace: () => place(pull),
        NoAutoMerge: () => ({
          data: { disablePullRequestAutoMerge: { pullRequest: { isInMergeQueue: false } } },
        }),
      }),
    );
    expect(await forge.turnOffOwnAutoMerge(23)).toBe(false);
    pull = { ...pull, autoMergeRequest: null };
    expect(await forge.turnOffOwnAutoMerge(23)).toBe(false);
    expect(operations(seen)).toEqual(["QueuePlace", "QueuePlace"]);
    pull = { ...pull, autoMergeRequest: { enabledBy: { login: "app-signin" } } };
    expect(await forge.turnOffOwnAutoMerge(23)).toBe(true);
    expect(operations(seen).slice(2)).toEqual(["QueuePlace", "NoAutoMerge"]);
    expect(seen.at(-1)?.body).toMatchObject({ variables: { id: "PR_kwDOAbc" } });
  });
});
