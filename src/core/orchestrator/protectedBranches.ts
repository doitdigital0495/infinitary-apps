import { forgeOf } from "@shared/forge";

type NamedRepo = {
  id?: string;
  origin?: string | null;
  workingBranch?: string | null;
  /** The registry's host, already resolved with the known hosts. */
  host?: { kind: string } | null;
};

/** An open task as the guard reads it: its project and the branch its work goes into. */
type IntoTask = { repoId: string | null; shape?: { into?: string } | null };

/**
 * Working branches of registered projects the route names, and the branches
 * their open tasks go into (docs/forge.md, "A task's own branch"), protected
 * as the default branch is.
 */
export function routeWorkingBranches(
  repos: { list(): readonly NamedRepo[] },
  path: string,
  tasks?: { listLive(): readonly IntoTask[] },
): () => Promise<readonly string[]> {
  return async () => {
    const named = repoNamedIn(path);
    const byId = kindNamedById(path);
    const live = tasks?.listLive() ?? [];
    const names = repos.list().flatMap((repo) => {
      const into = live
        .filter((task) => repo.id !== undefined && task.repoId === repo.id)
        .map((task) => task.shape?.into?.trim())
        .filter((name): name is string => !!name);
      const branches = [repo.workingBranch?.trim(), ...into].filter(
        (name): name is string => !!name,
      );
      if (branches.length === 0) return [];
      // A route can name the project by an id. That id is not the origin path,
      // and this guard does not read the project, so every registered working
      // branch of that kind is protected on that write. The kind comes from
      // the saved host: forgeOf without the known hosts reads GitLab on a
      // company's own server as plain Git.
      if (byId && repo.host?.kind === byId) return branches;
      const parsed = forgeOf(repo.origin);
      if (named) {
        if (!parsed.name || parsed.name.toLowerCase() !== named.name.toLowerCase()) return [];
        const owner = parsed.owner?.toLowerCase() ?? "";
        const askedOwner = named.owner.toLowerCase();
        const same = owner === askedOwner || owner.endsWith(`/${askedOwner}`);
        return same ? branches : [];
      }
      return [];
    });
    return [...new Set(names)];
  };
}

/**
 * The kind of host whose path names a project by an id: GitLab's
 * `/projects/123/...`, not Bitbucket Data Center's `/projects/{key}/repos/{slug}`,
 * GitHub's `/repositories/123/...`, and Bitbucket's ids in braces.
 */
function kindNamedById(path: string): "github" | "gitlab" | "bitbucket" | undefined {
  const parts = path.split("?")[0]?.split("/").filter(Boolean).map(decodePart) ?? [];
  const lead = parts[0]?.toLowerCase();
  if (lead === "repositories") {
    if (parts[1]?.startsWith("{") || parts[2]?.startsWith("{")) return "bitbucket";
    return /^\d+$/.test(parts[1] ?? "") ? "github" : undefined;
  }
  const at = parts.findIndex((part) => part.toLowerCase() === "projects");
  const id = at >= 0 ? parts[at + 1] : undefined;
  return id && /^\d+$/.test(id) && parts[at + 2]?.toLowerCase() !== "repos" ? "gitlab" : undefined;
}

function repoNamedIn(path: string): { owner: string; name: string } | undefined {
  const parts = path.split("?")[0]?.split("/").filter(Boolean).map(decodePart) ?? [];
  // GitHub's agents API puts its own name before the repository's path.
  if (parts[0]?.toLowerCase() === "agents") parts.shift();
  const lead = parts[0]?.toLowerCase();
  if ((lead === "repos" || lead === "repositories") && parts[1] && parts[2])
    return { owner: parts[1], name: parts[2] };
  if (lead === "projects" && parts[1]?.includes("/")) {
    const slash = parts[1].lastIndexOf("/");
    return { owner: parts[1].slice(0, slash), name: parts[1].slice(slash + 1) };
  }
  const projectsAt = parts.findIndex((part) => part.toLowerCase() === "projects");
  const reposAt = parts.findIndex((part) => part.toLowerCase() === "repos");
  if (projectsAt >= 0 && reposAt === projectsAt + 2 && parts[reposAt + 1])
    return { owner: parts[projectsAt + 1] ?? "", name: parts[reposAt + 1] ?? "" };
  return undefined;
}

function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
