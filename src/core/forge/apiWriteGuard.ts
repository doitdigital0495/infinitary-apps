import { fixedHoldWords } from "@shared/holds";
import { type AppToolWordsMode, appTool } from "../axi/appToolWords";
import type { ApiDialect, ApiRoute } from "./api";
import { ForgeError } from "./forge";

/** Raw API writes never substitute for the version-pinned merge card. */
export function mergeWriteRefusal(mode?: AppToolWordsMode): string {
  return `Merging or moving or deleting the default branch requires the merge card. Prepare a review with ${appTool("check_change", mode)} pull, then ask on your merge card; ${appTool("github_write", mode)} cannot send it. ${fixedHoldWords("recorded-path")}`;
}

export const MERGE_WRITE_REFUSAL = mergeWriteRefusal("tools");

/** A write as the grammar reads it. */
type GuardedWrite = {
  /** The path under the project, decoded, with no trailing slash. */
  rest: string;
  data: Record<string, unknown>;
  /**
   * Every value the write gives a field, from its body and its query: which of
   * the two wins is the host's choice, so each is judged.
   */
  given: (field: string) => unknown[];
  /** `given`, or the default branch where the write names no branch. */
  committed: (field: string) => unknown[];
  /** The branches protected beside the default one, such as the working branch. */
  working: () => Promise<ReadonlySet<string>>;
  /** The JSON at a path under the project. */
  read: (below: string) => Promise<unknown>;
  refuse: (why?: string) => never;
};

type WriteGrammar = {
  /** A merge, or a branch update the merge card owns. */
  merges: RegExp;
  /**
   * Every branch the write moves, creates or deletes. A value that is no
   * string is the branch the host would pick itself: the default one.
   */
  moves: (write: GuardedWrite) => Promise<unknown[]> | unknown[];
};

/** A field deep in a read, or undefined. */
function fieldOf(value: unknown, ...keys: string[]): unknown {
  let found = value;
  for (const key of keys)
    found =
      found !== null && typeof found === "object"
        ? (found as Record<string, unknown>)[key]
        : undefined;
  return found;
}

/** GitLab runs a quick action from a line that starts with it, in any case. */
const quickAction = (name: string) => new RegExp(`^[ \\t]*/${name}(?=\\s|$)`, "im");
const QUICK_MERGE = quickAction("merge");
const QUICK_REBASE = quickAction("rebase");

const WRITE_GRAMMAR: Record<ApiDialect, WriteGrammar> = {
  github: {
    merges:
      /^(?:pulls\/[^/]+\/(?:merge(?:-async)?|update-branch|agent-merge)(?:\/|$)|(?:merges|merge-upstream)$)/i,
    moves: async ({ rest, data, given, committed, working, refuse }) => {
      const ref = /^git\/refs?\/(?:refs\/)?heads\/(.+)$/is.exec(rest);
      if (ref) return [ref[1]];
      if (/^git\/refs$/i.test(rest))
        return given("ref").filter(
          (ref) => typeof ref !== "string" || /^\s*refs\/heads\//.test(ref),
        );
      // Renaming onto the default branch or the working branch is also a move.
      const renamed = /^branches\/(.+)\/rename$/is.exec(rest);
      if (renamed) return [renamed[1], ...given("new_name")];
      // GitHub's contents writes take branch from JSON, not a query parameter.
      if (/^contents(?:\/|$)/i.test(rest)) return "branch" in data ? given("branch") : [undefined];
      if (/^code-scanning\/alerts\/[^/]+\/autofix\/commits$/i.test(rest))
        return committed("target_ref");
      // A deployment first merges the default branch into the branch it names,
      // unless told not to; the default branch itself has nothing to take in.
      if (/^deployments$/i.test(rest) && data.auto_merge !== false) {
        const names = await working();
        if (given("ref").some((name) => typeof name === "string" && names.has(branchName(name))))
          refuse();
      }
      return [];
    },
  },
  gitlab: {
    // A pull mirror brings the default branch up to date with another project's, as merge-upstream does.
    merges:
      /^(?:merge_requests\/[^/]+\/merge|merge_trains\/merge_requests\/[^/]+|mirror\/pull)(?:\/|$)/i,
    moves: async ({ rest, given, committed, working, read, refuse }) => {
      if (rest === "" && given("mirror").some((on) => on !== false && on !== "false")) refuse();
      const branch = /^repository\/branches\/(.+)$/is.exec(rest);
      if (branch) return [branch[1]];
      if (/^repository\/branches$/i.test(rest)) return given("branch");
      if (/^repository\/(?:commits|files|submodules|changelog)(?:\/|$)/i.test(rest))
        return committed("branch");
      // GitLab keeps its default branch here, and nothing says which others go.
      if (/^repository\/merged_branches$/i.test(rest) && (await working()).size > 0) refuse();
      const request = /^merge_requests(?:\/([^/]+)(\/rebase$)?|$)/i.exec(rest);
      if (!request) return [];
      const words = ["body", "note", "description"]
        .flatMap(given)
        .filter((text): text is string => typeof text === "string")
        // GitLab drops every carriage return before it looks for a quick action.
        .map((text) => text.replaceAll("\r", ""));
      if (words.some((text) => QUICK_MERGE.test(text)))
        refuse(
          // i18n-exempt: served to the crewmate as a tool answer
          "GitLab merges on a line that starts with /merge; write it in backticks to name it.",
        );
      const [, number, rebase] = request;
      if (!number || !(rebase || words.some((text) => QUICK_REBASE.test(text)))) return [];
      return [fieldOf(await read(`merge_requests/${encodeURIComponent(number)}`), "source_branch")];
    },
  },
  bitbucket: {
    merges: /^pullrequests\/[^/]+\/merge(?:\/|$)/i,
    moves: ({ rest, given, committed, refuse }) => {
      // The repository's own write names its main branch in `mainbranch`.
      if (rest === "" && given("mainbranch").length > 0) refuse();
      const branch = /^refs\/branches\/(.+)$/is.exec(rest);
      if (branch) return [branch[1]];
      if (/^refs\/branches$/i.test(rest)) return given("name");
      // A commit through `src` lands on the branch it names, or the main branch.
      return /^src$/i.test(rest) ? committed("branch") : [];
    },
  },
  // Data Center's paths name their API first: `api/pull-requests/3/merge`.
  "bitbucket-data-center": {
    // Auto-merge (8.15+) merges later at whatever version is there; ref sync
    // brings a fork's branch up to date with its origin, as merge-upstream does.
    merges:
      /^(?:api\/pull-requests\/[^/]+\/(?:merge|auto-merge)(?:\/|$)|git\/pull-requests\/[^/]+\/rebase(?:\/|$)|sync\/synchronize$)/i,
    moves: async ({ rest, given, committed, read, refuse }) => {
      // The repository's own write names its main branch in `defaultBranch`.
      if (/^api$/i.test(rest) && given("defaultBranch").length > 0) refuse();
      if (/^api\/(?:default-branch|branches\/default)$/i.test(rest)) refuse();
      // Turning ref sync on syncs every branch before it answers.
      if (/^sync$/i.test(rest)) {
        const enabled = given("enabled");
        if (enabled.length === 0 || enabled.some((on) => on !== false && on !== "false")) refuse();
      }
      if (/^(?:branch-utils|api)\/branches$/i.test(rest)) return given("name");
      // A commit through `browse` lands on the branch it names, or the main branch.
      if (/^api\/browse(?:\/|$)/i.test(rest)) return committed("branch");
      // An applied suggestion is a commit on the pull request's own branch.
      const suggestion = /^api\/(pull-requests\/[^/]+)\/comments\/[^/]+\/apply-suggestion$/i.exec(
        rest,
      );
      return suggestion ? [fieldOf(await read(suggestion[1] ?? ""), "fromRef", "id")] : [];
    },
  },
};

/** A format ending some hosts drop before they match a path: `merge.json` is `merge`. */
const FORMAT = /\.(?:json|xml|txt|html)$/i;

const branchName = (ref: string) => ref.trim().replace(/^refs\/heads\//, "");

/** The path under the project; GitHub's numbered and agents paths are its aliases, which the policy leaves whole. */
function restOf(kind: ApiDialect, route: ApiRoute): string {
  const alias =
    kind === "github"
      ? /^\/(?:repositories\/\d+|agents\/repos\/[^/]+\/[^/]+)\/(.+)$/i.exec(
          route.path.split("?")[0] ?? "",
        )?.[1]
      : undefined;
  return (alias ?? route.rest)
    .split("/")
    .map((part) => decodeURIComponent(part))
    .join("/")
    .replace(/\/+$/, "");
}

/**
 * Recognize typed API operations, not the crewmate's words. Scope and path
 * validation run first. Read the default branch fresh only for a write that
 * could move it; an unreadable destination refuses the write, never guesses.
 */
export async function guardApiWrite(
  kind: ApiDialect,
  route: ApiRoute,
  body: unknown,
  defaultBranch: () => Promise<string>,
  /** Branch names protected as the default branch is, such as the working branch. */
  alsoProtected?: () => Promise<readonly string[]>,
  /** Reads JSON under the project, for a write whose branch only its pull request names. */
  readBelow?: (below: string) => Promise<unknown>,
): Promise<void> {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const query = new URLSearchParams(route.path.split("?")[1]);
  const refuse = (why?: string): never => {
    throw new ForgeError("refused", why ? `${why} ${mergeWriteRefusal()}` : mergeWriteRefusal());
  };
  const readable = <T>(read: Promise<T>, unread: string): Promise<T> =>
    read.catch((caught: unknown) => {
      if (caught instanceof ForgeError && caught.failure === "sign-in") throw caught;
      return refuse(unread);
    });
  const working = async () =>
    new Set(((await alsoProtected?.()) ?? []).map((name) => name.trim()).filter(Boolean));
  const given = (field: string): unknown[] => {
    // GitLab drops brackets around a query name, so `[branch]` and `branch[]` are its `branch`.
    for (const key of query.keys())
      if (key !== field && /^[[\]]*([^[\]]+)/.exec(key)?.[1] === field)
        throw new ForgeError(
          "refused",
          // i18n-exempt: served to the crewmate as a tool answer
          `The query spells "${field}" as "${key}". Write it plainly. Nothing was sent.`,
        );
    return [...(field in data ? [data[field]] : []), ...query.getAll(field)];
  };
  const write: Omit<GuardedWrite, "rest"> = {
    data,
    given,
    committed: (field) => {
      const values = given(field);
      return values.length > 0 ? values : [undefined];
    },
    working,
    read: (below) =>
      readable(
        readBelow?.(below) ?? Promise.reject(new Error("no reader")),
        // i18n-exempt: served to the crewmate as a tool answer
        "The branch this would move could not be read.",
      ),
    refuse,
  };
  const { merges, moves } = WRITE_GRAMMAR[kind];
  const whole = restOf(kind, route);
  // GitLab changes a project with a PUT. A POST on no part of one makes a new project, with no branch to move.
  if (kind === "gitlab" && whole === "" && route.method === "POST") return;
  const moved: unknown[] = [];
  // A last name may carry a format ending or be a branch called that, so both are judged.
  for (const rest of new Set([whole, whole.replace(FORMAT, "")])) {
    // A DELETE on a merge's own path calls the merge off.
    if (route.method !== "DELETE" && merges.test(rest)) refuse();
    if (rest === "" && given("default_branch").length > 0) refuse();
    moved.push(...(await moves({ ...write, rest })));
  }
  if (moved.length === 0) return;
  const names = moved.map((name) => (typeof name === "string" ? branchName(name) : ""));
  if (names.some((name) => name === "" || name === "HEAD")) refuse();
  // i18n-exempt: served to the crewmate as a tool answer
  const main = await readable(defaultBranch(), "The default branch could not be read.");
  const others = await working();
  if (names.some((name) => name === main || others.has(name))) refuse();
}
