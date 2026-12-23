import type { ApiDialect, ForgeApi } from "./api";
import { ForgeError } from "./forge";

/**
 * The default branch of the project a write's own path names, for a write
 * through an integration's sign-in (docs/forge.md, "The gateway"): that
 * sign-in belongs to no project, so its forge has no default branch to tell,
 * and the merge guard refuses every write whose branch it cannot compare.
 */
const PROJECT: Record<ApiDialect, { read: (path: string) => string | null; field: string[] }> = {
  github: {
    read: (path) => /^\/repos\/[^/]+\/[^/]+/i.exec(path)?.[0] ?? null,
    field: ["default_branch"],
  },
  gitlab: {
    read: (path) => /^\/projects\/[^/]+/i.exec(path)?.[0] ?? null,
    field: ["default_branch"],
  },
  bitbucket: {
    read: (path) => {
      const project = /^\/repositories\/[^/]+\/[^/]+/.exec(path)?.[0];
      return project ? `${project}?fields=mainbranch.name` : null;
    },
    field: ["mainbranch", "name"],
  },
  "bitbucket-data-center": {
    // Every API of the server names the repository the same way; only `api` tells its branch.
    read: (path) => {
      const project = /^\/rest\/[^/]+\/[^/]+(\/(?:projects|users)\/[^/]+\/repos\/[^/]+)/.exec(path);
      return project ? `/rest/api/latest${project[1]}/default-branch` : null;
    },
    field: ["displayId"],
  },
};

export async function defaultBranchAt(
  api: ForgeApi,
  dialect: ApiDialect,
  path: string,
): Promise<string> {
  const { read, field } = PROJECT[dialect];
  const project = read(path.split("?")[0] ?? "");
  if (project === null) throw new ForgeError("not-found", "The path names no project.");
  const answer = await api.call("GET", project);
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
