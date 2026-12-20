import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { PULL, stub } from "../../../../../tests/helpers/githubForgeStub";
import {
  GITHUB_API_URL,
  GitHubForge,
  githubApiBaseFor,
  githubApiBaseUrl,
  githubGraphqlUrl,
  githubUploadOrigin,
} from "./githubForge";

/**
 * Where the GitHub forge sends its requests - GitHub's API, a team's own
 * server, the unpackaged app's override and a release file's upload address -
 * kept apart from githubForge.test.ts, which holds what the forge asks there.
 */

/**
 * GitHub on the person's own server (`docs/forge.md`, "Hosts on your own
 * server"): the same forge, at the host's own API, under its own path.
 */
describe("a GitHub Enterprise host", () => {
  it("is asked at its own API: api.<name>.ghe.com, or the server's /api/v3 and /api/graphql", () => {
    const options = { packaged: true, env: {} };
    expect(githubApiBaseFor("github.com", options)).toBe(GITHUB_API_URL);
    expect(githubApiBaseFor("octo.ghe.com", options)).toBe("https://api.octo.ghe.com");
    expect(githubApiBaseFor("github.corp.example", options)).toBe(
      "https://github.corp.example/api/v3",
    );
    expect(githubGraphqlUrl("https://github.corp.example/api/v3")).toBe(
      "https://github.corp.example/api/graphql",
    );
    expect(githubGraphqlUrl("https://api.octo.ghe.com")).toBe("https://api.octo.ghe.com/graphql");
    expect(githubGraphqlUrl(GITHUB_API_URL)).toBe(`${GITHUB_API_URL}/graphql`);
    // The stand-in override reaches every enterprise host, and only off a packaged app.
    const env = { INFINITARY_GITHUB_ENTERPRISE_API_URL: "http://127.0.0.1:7777/api/v3/" };
    expect(githubApiBaseFor("github.corp.example", { packaged: false, env })).toBe(
      "http://127.0.0.1:7777/api/v3",
    );
    expect(githubUploadOrigin("github.com")).toBe("https://uploads.github.com");
    expect(githubUploadOrigin("octo.ghe.com")).toBe("https://uploads.octo.ghe.com");
    expect(githubUploadOrigin("github.corp.example")).toBe(
      "https://github.corp.example/api/uploads",
    );
    expect(githubApiBaseFor("github.corp.example", { packaged: true, env })).toBe(
      "https://github.corp.example/api/v3",
    );
    expect(githubApiBaseFor("github.com", { packaged: false, env })).toBe(GITHUB_API_URL);
  });

  it("opens a pull request under the server's /api/v3 and names the host where it is not signed in", async () => {
    const { seen, base } = await stub({
      "GET /api/v3/repos/acme/meter": () => ({ json: { default_branch: "main" } }),
      "POST /api/v3/repos/acme/meter/pulls": () => ({
        status: 201,
        json: { ...PULL, html_url: "https://github.corp.example/acme/meter/pull/7" },
      }),
    });
    const location = {
      kind: "github" as const,
      host: "github.corp.example",
      owner: "acme",
      name: "meter",
      dir: "/r",
    };
    const forge = new GitHubForge(location, {
      token: async () => "ghp_enterprise",
      apiBaseUrl: `${base}/api/v3`,
    });
    expect(forge.place).toBe("github.corp.example");
    const change = await forge.openChange({ branch: "fm/x", title: "feat: x", body: "" });
    expect(change.url).toBe("https://github.corp.example/acme/meter/pull/7");
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "GET /api/v3/repos/acme/meter",
      "POST /api/v3/repos/acme/meter/pulls",
    ]);
    expect(seen[1]?.headers.authorization).toBe("Bearer ghp_enterprise");
    const signedOut = new GitHubForge(location, {
      token: async () => undefined,
      apiBaseUrl: `${base}/api/v3`,
    });
    await expect(signedOut.defaultBranch()).rejects.toMatchObject({
      failure: "sign-in",
      message: "Not signed in to github.corp.example",
    });
  });
});

describe("githubApiBaseUrl", () => {
  it("honours the dev override only in an unpackaged app", () => {
    const env = { INFINITARY_GITHUB_API_URL: "http://127.0.0.1:7777/" };
    expect(githubApiBaseUrl({ packaged: false, env })).toBe("http://127.0.0.1:7777");
    expect(githubApiBaseUrl({ packaged: true, env })).toBe(GITHUB_API_URL);
    expect(githubApiBaseUrl({ packaged: false, env: {} })).toBe(GITHUB_API_URL);
  });

  it("reads the override under the older FM3000_ name too; Infinitary's wins", () => {
    const older = { FM3000_GITHUB_API_URL: "http://127.0.0.1:7777/" };
    expect(githubApiBaseUrl({ packaged: false, env: older })).toBe("http://127.0.0.1:7777");
    const env = { ...older, INFINITARY_GITHUB_API_URL: "http://127.0.0.1:8888/" };
    expect(githubApiBaseUrl({ packaged: false, env })).toBe("http://127.0.0.1:8888");
    expect(githubApiBaseUrl({ packaged: true, env })).toBe(GITHUB_API_URL);
  });
});

describe("a release file's upload address (INF-205)", () => {
  const forge = new GitHubForge(
    { kind: "github", host: "github.com", owner: "octo", name: "meter", dir: "/unused" },
    { token: async () => "gho_test" },
  );

  it("accepts the release's upload address only on GitHub's upload origin", () => {
    const placed = forge.api.releaseUpload?.(
      "https://uploads.github.com/repos/octo/meter/releases/9/assets?name=App.dmg",
      "app.dmg",
    );
    expect(placed).toMatchObject({
      own: true,
      path: "/repos/octo/meter/releases/9/assets?name=App.dmg",
    });
    const named = forge.api.releaseUpload?.("/repos/octo/meter/releases/9/assets", "app.dmg");
    expect(named?.path).toBe("/repos/octo/meter/releases/9/assets?name=app.dmg");
    expect(() =>
      forge.api.releaseUpload?.(
        "https://uploads.github.com/repos/octo/meter/releases/9/assets{?name,label}",
        "app.dmg",
      ),
    ).toThrow("Replace {?name,label}");
    expect(() =>
      forge.api.releaseUpload?.(
        "https://evil.example/repos/octo/meter/releases/9/assets?name=app.dmg",
        "app.dmg",
      ),
    ).toThrow("accepted only on GitHub's upload address");
    expect(() => forge.api.releaseUpload?.("/repos/octo/meter/issues", "app.dmg")).toThrow(
      "not this path",
    );
  });

  it("accepts a GitHub Enterprise Server upload address only under /api/uploads", () => {
    const server = new GitHubForge(
      {
        kind: "github",
        host: "github.corp.example",
        owner: "acme",
        name: "meter",
        dir: "/unused",
      },
      { token: async () => "gho_test", apiBaseUrl: "https://github.corp.example/api/v3" },
    );
    expect(
      server.api.releaseUpload?.(
        "https://github.corp.example/api/uploads/repos/acme/meter/releases/9/assets?name=app.dmg",
        "app.dmg",
      ),
    ).toMatchObject({
      own: true,
      path: "/repos/acme/meter/releases/9/assets?name=app.dmg",
    });
    expect(() =>
      server.api.releaseUpload?.(
        "https://github.corp.example/repos/acme/meter/releases/9/assets?name=app.dmg",
        "app.dmg",
      ),
    ).toThrow("accepted only on GitHub's upload address");
  });

  // INF-290 F5: an evidence upload's 401 is a sign-in only when GitHub refuses the key itself.
  it.each([
    [true, "permission", 0],
    [false, "sign-in", 1],
  ] as const)(
    "reads an evidence upload's 401 with GitHub still answering for the key: %s",
    async (keyAccepted, failure, asked) => {
      const rejected = vi.fn();
      const fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const json = (value: unknown, status = 200) =>
          new Response(JSON.stringify(value), {
            status,
            headers: { "content-type": "application/json" },
          });
        if (url.pathname === "/user")
          return keyAccepted ? json({ login: "octo" }) : json({ message: "Bad credentials" }, 401);
        if (url.pathname === "/user-attachments/assets")
          return json({ message: "Bad credentials" }, 401);
        return json({
          id: 1422452335,
          full_name: "octo/meter",
          private: false,
          visibility: "public",
          permissions: { push: true },
        });
      }) as typeof globalThis.fetch;
      const forge = new GitHubForge(
        { kind: "github", host: "github.com", owner: "octo", name: "meter", dir: "/unused" },
        {
          token: async () => "gho_test",
          apiBaseUrl: "https://api.github.com",
          fetch,
          onSignInRejected: rejected,
        },
      );
      const attachments = forge.attachments;
      if (!attachments) throw new Error("github.com offers native attachments");
      const bytes = new Uint8Array([137, 80, 78, 71]);
      await expect(
        attachments.upload(await attachments.destination(), {
          bytes,
          mediaType: "image/png",
          sha256: createHash("sha256").update(bytes).digest("hex"),
        }),
      ).rejects.toMatchObject({ outcome: "failed", failure });
      expect(rejected).toHaveBeenCalledTimes(asked);
    },
  );

  it("sends the bytes to the production upload address, including GitHub Enterprise Server", async () => {
    const sent: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return new Response("{}", { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    const file = {
      stream: Readable.from(["bytes"]),
      size: 5,
      contentType: "application/octet-stream",
      filename: "app.dmg",
    };
    const github = new GitHubForge(
      { kind: "github", host: "github.com", owner: "octo", name: "meter", dir: "/unused" },
      { token: async () => "gho_test", apiBaseUrl: "https://api.github.com", fetch },
    );
    const githubRoute = github.api.releaseUpload?.(
      "/repos/octo/meter/releases/9/assets",
      "app.dmg",
    );
    if (!githubRoute || !github.api.upload) throw new Error("upload is missing");
    await github.api.upload(githubRoute, file);
    const server = new GitHubForge(
      {
        kind: "github",
        host: "github.corp.example",
        owner: "acme",
        name: "meter",
        dir: "/unused",
      },
      {
        token: async () => "gho_test",
        apiBaseUrl: "https://github.corp.example/api/v3",
        fetch,
      },
    );
    const serverRoute = server.api.releaseUpload?.(
      "https://github.corp.example/api/uploads/repos/acme/meter/releases/9/assets?name=app.dmg",
      "app.dmg",
    );
    if (!serverRoute || !server.api.upload) throw new Error("upload is missing");
    await server.api.upload(serverRoute, { ...file, stream: Readable.from(["bytes"]) });
    expect(sent).toEqual([
      "https://uploads.github.com/repos/octo/meter/releases/9/assets?name=app.dmg",
      "https://github.corp.example/api/uploads/repos/acme/meter/releases/9/assets?name=app.dmg",
    ]);
  });
});
