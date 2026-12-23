import type { ApiRoute, Forge } from "../forge";
import { type ApiDialect, apiDialectAt } from "../forge/api";

/** What the gateway knows of each host's own REST paths (`docs/forge.md`, "The gateway"). */

export function isDispatch(forge: Forge, rest: string): boolean {
  return forge.kind === "github" && /^actions\/workflows\/[^/]+\/dispatches$/.test(rest);
}

/**
 * Whether a path names its project another way than the task's own is named:
 * by an id, or through GitHub's agents API.
 */
export function namesProjectById(kind: ApiDialect, path: string): boolean {
  let plain = path.split("?")[0] ?? "";
  try {
    plain = decodeURIComponent(plain);
  } catch {}
  return (
    KIND_REST[kind].numberedProject?.path.test(plain) === true ||
    (kind === "github" && /^\/agents\/repos\//i.test(plain))
  );
}

export function isPipelineStart(forge: Forge, rest: string): boolean {
  const kind = apiDialectAt(forge.kind, forge.host);
  return kind !== undefined && KIND_REST[kind].startsPipeline === rest.replace(/\/+$/, "");
}

/**
 * Each kind's own REST paths the gateway reads: where a change is opened,
 * where a pipeline starts and which field of its answer is the run's number,
 * whether a retry answers with its run, which write sends a comment on a
 * change, and how a project is named by an id rather than its path.
 */
export const KIND_REST: Record<
  ApiDialect,
  {
    opensChange: string;
    /** The call that rewrites a change's description: its path, method and the fields that carry it. */
    description: { path: RegExp; method: "PATCH" | "PUT"; fields: string[] };
    startsPipeline?: string;
    /** The field of a pipeline start's answer that is the run's number; `id` when absent. */
    startedRun?: string;
    retryNamesRun: boolean;
    /** A write that sends a comment, a reply or a review on a change, kept so its own words never wake it. */
    commentWrite?: RegExp;
    numberedProject?: { path: RegExp; hint: string };
  }
> = {
  github: {
    opensChange: "pulls",
    // GitHub's issues route is an alias for a pull request's description.
    description: { path: /^(?:pulls|issues)\/(\d+)$/, method: "PATCH", fields: ["body"] },
    retryNamesRun: false,
    numberedProject: {
      path: /^\/repositories\/\d+(?:\/|$)/i,
      // i18n-exempt: served to the crewmate in the kept ask's answer
      hint: "name it as /repos/{owner}/{repo} instead",
    },
    commentWrite:
      /^(?:issues\/\d+\/comments|pulls\/\d+\/comments(?:\/\d+\/replies)?|pulls\/\d+\/reviews)$/,
  },
  gitlab: {
    opensChange: "merge_requests",
    // GitLab's issues are their own, never a merge request's description.
    description: { path: /^merge_requests\/(\d+)$/, method: "PUT", fields: ["description"] },
    startsPipeline: "pipeline",
    retryNamesRun: true,
    numberedProject: {
      path: /^\/projects\/\d+(?:\/|$)/,
      hint: "name it by its URL-encoded path instead",
    },
  },
  bitbucket: {
    opensChange: "pullrequests",
    // Bitbucket keeps a pull request's description in `description` and its `summary`.
    description: {
      path: /^pullrequests\/(\d+)$/,
      method: "PUT",
      fields: ["description", "summary"],
    },
    // Bitbucket offers no rerun: a run is a new pipeline, numbered by its build number.
    startsPipeline: "pipelines",
    startedRun: "build_number",
    retryNamesRun: false,
    commentWrite: /^pullrequests\/\d+\/comments$/,
    numberedProject: {
      path: /^\/repositories\/(?:[^/]+\/)?(?:%7B|\{)/i,
      // i18n-exempt: served to the crewmate in the kept ask's answer
      hint: "name it by its workspace and repository slugs instead of an id in braces",
    },
  },
  // Data Center runs no pipelines of its own; its paths name their API first.
  "bitbucket-data-center": {
    opensChange: "api/pull-requests",
    description: { path: /^api\/pull-requests\/(\d+)$/, method: "PUT", fields: ["description"] },
    retryNamesRun: false,
    commentWrite: /^api\/pull-requests\/\d+\/comments$/,
  },
};

/**
 * A start or rerun of a run on the task's own project: a workflow dispatch
 * or a run or job rerun on GitHub, a pipeline start, a pipeline or job
 * retry or a manual job's play on GitLab. A task that only answers sends
 * these at once (INF-729).
 */
export function startsRun(forge: Forge, route: ApiRoute): boolean {
  if (!route.own || route.method !== "POST") return false;
  const rest = route.rest.split("/").map(decodeURIComponent).join("/");
  return isDispatch(forge, rest) || isPipelineStart(forge, rest) || route.rerun;
}
