import { describe, expect, it } from "vitest";
import type { ApiRoute } from "../forge/api";
import { guardApiWrite, MERGE_WRITE_REFUSAL } from "../forge/apiWriteGuard";
import { routeWorkingBranches } from "./protectedBranches";

const route = (rest: string): ApiRoute => ({
  method: "DELETE",
  write: true,
  path: `/repos/examples/meter/${rest}`,
  rest,
  rerun: false,
  own: true,
});

// Every write, a task's, a seat's or a panel's, names a repository in its
// route, so the working branch it must protect is that registered project's.
describe("routeWorkingBranches", () => {
  it("protects the working branch of the project the route names, and not another project's", async () => {
    const protect = routeWorkingBranches(
      {
        list: () => [
          { origin: "https://github.com/examples/meter.git", workingBranch: "staging" },
          { origin: "https://github.com/examples/other.git", workingBranch: "release" },
        ],
      },
      "/repos/examples/meter/git/refs/heads/staging",
    );
    await expect(
      guardApiWrite(
        "github",
        route("git/refs/heads/staging"),
        undefined,
        () => Promise.resolve("main"),
        protect,
      ),
    ).rejects.toMatchObject({ failure: "refused", message: MERGE_WRITE_REFUSAL });
    await expect(
      guardApiWrite(
        "github",
        route("git/refs/heads/release"),
        undefined,
        () => Promise.resolve("main"),
        protect,
      ),
    ).resolves.toBeUndefined();
  });

  it("protects a registered GitLab working branch when the route names the project by number", async () => {
    const protect = routeWorkingBranches(
      {
        list: () => [
          {
            origin: "https://git.company.example/examples/meter.git",
            host: { kind: "gitlab", name: "git.company.example" },
            workingBranch: "staging",
          },
          {
            origin: "https://github.com/examples/meter.git",
            host: { kind: "github", name: "github.com" },
            workingBranch: "release",
          },
        ],
      },
      "/projects/123/repository/branches/staging",
    );
    const numbered = (rest: string): ApiRoute => ({
      method: "DELETE",
      write: true,
      path: `/projects/123/${rest}`,
      rest,
      rerun: false,
      own: false,
    });
    await expect(
      guardApiWrite(
        "gitlab",
        numbered("repository/branches/staging"),
        undefined,
        () => Promise.resolve("main"),
        protect,
      ),
    ).rejects.toMatchObject({ failure: "refused", message: MERGE_WRITE_REFUSAL });
    await expect(
      guardApiWrite(
        "gitlab",
        numbered("repository/branches/release"),
        undefined,
        () => Promise.resolve("main"),
        protect,
      ),
    ).resolves.toBeUndefined();
  });

  // The ask: a project named another way than by its owner and name keeps its protection.
  it.each([
    ["github", "/repositories/1296269/git/refs/heads/staging"],
    ["bitbucket", "/repositories/%7B1b2c3d4e-0000-4000-8000-000000000000%7D/meter/src"],
    ["bitbucket", "/repositories/examples/%7B9a8b7c6d-0000-4000-8000-000000000000%7D/src"],
  ] as const)(
    "protects a registered %s working branch when the route is %s",
    async (kind, path) => {
      const other = kind === "github" ? "bitbucket" : "github";
      const repo = (host: string, workingBranch: string) => ({
        origin: "https://example.com/examples/meter.git",
        host: { kind: host },
        workingBranch,
      });
      const names = routeWorkingBranches(
        { list: () => [repo(kind, "staging"), repo(other, "release")] },
        path,
      );
      expect(await names()).toEqual(["staging"]);
    },
  );

  it("protects the working branch of the project GitHub's agents API names", async () => {
    const names = routeWorkingBranches(
      {
        list: () => [
          { origin: "https://github.com/examples/meter.git", workingBranch: "staging" },
          { origin: "https://github.com/examples/other.git", workingBranch: "release" },
        ],
      },
      "/agents/repos/examples/meter/pulls/7/agent-merge",
    );
    expect(await names()).toEqual(["staging"]);
  });
});
