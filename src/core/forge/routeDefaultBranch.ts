import type { ApiDialect, ForgeApi } from "./api";
import { ForgeError } from "./forge";

/**
 * The project a write's own path names, in each dialect's paths: `at` is that
 * project's own address, however the path named it, and `tells` the read that
 * holds its default branch, in `field`.
 */
const PROJECT: Record<
  ApiDialect,
  { at: (path: string) => string | null; tells?: (project: string) => string; field: string[] }
> = {
  github: {
    // GitHub takes a repository's number too, and its agents API puts its own name first.
    at: (path) => {
      const [, named, numbered] =
        /^(?:\/agents)?(\/repos\/[^/]+\/[^/]+)|^(\/repositories\/\d+)/i.exec(path) ?? [];
      return named ?? numbered ?? null;
    },
    field: ["default_branch"],
  },
  gitlab: {
    at: (path) => /^\/projects\/[^/]+/i.exec(path)?.[0] ?? null,
    field: ["default_branch"],
  },
  bitbucket: {
    at: (path) => /^\/repositories\/[^/]+\/[^/]+/.exec(path)?.[0] ?? null,
    tells: (project) => `${project}?fields=mainbranch.name`,
    field: ["mainbranch", "name"],
  },
  "bitbucket-data-center": {
    // Every API of the server names the repository the same way; only `api` tells its branch.
    at: (path) => {
      const project = /^\/rest\/[^/]+\/[^/]+(\/(?:projects|users)\/[^/]+\/repos\/[^/]+)/.exec(path);
      return project ? `/rest/api/latest${project[1]}` : null;
    },
    tells: (project) => `${project}/default-branch`,
    field: ["displayId"],
  },
};

/** The address of the project a path names, for a read beside a write to it. */
export function projectAt(dialect: ApiDialect, path: string): string | null {
  return PROJECT[dialect].at(path.split("?")[0] ?? "");
}

/**
 * The default branch of the project a write's own path names, for a write
 * that no project's forge can answer for (docs/forge.md, "The gateway"): one
 * through an integration's or the account's sign-in, which belongs to no
 * project, or one that names its project by id. The merge guard refuses every
 * write whose branch it cannot compare.
 */
export async function defaultBranchAt(
  api: ForgeApi,
  dialect: ApiDialect,
  path: string,
): Promise<string> {
  const { tells, field } = PROJECT[dialect];
  const project = projectAt(dialect, path);
  if (project === null) throw new ForgeError("not-found", "The path names no project.");
  const answer = await api.call("GET", tells?.(project) ?? project);
  let found: unknown;
  try {
    found = answer.status < 300 ? JSON.parse(answer.body) : undefined;
  } catch {
    found = undefined;
  }
  for (const key of field)
    found =
      found !== null && typeof found === "object"
        ? (found as Record<string, unknown>)[key]
        : undefined;
  if (typeof found !== "string" || found === "")
    throw new ForgeError("not-found", `${api.place} named no default branch.`);
  return found;
}
