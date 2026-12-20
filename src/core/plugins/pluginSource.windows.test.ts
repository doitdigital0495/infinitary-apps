import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "win32" as const,
}));

// A stand-in for the processes the fetcher starts: no child, no shell, no
// PATH. `calls` records each one by program and arguments. `npm` is what the
// running npm says about itself and `viewed` what its registry lookup prints.
const npm = vi.hoisted(() => ({
  calls: [] as string[][],
  envs: [] as Record<string, string | undefined>[],
  version: "10.9.9",
  specType: "directory" as string | undefined,
  registryName: "some-spec" as string | undefined,
  registryRange: "" as string | undefined,
  urlType: "remote",
  cli: "/stand-in/npm/bin/npm-cli.js",
  viewed: "" as string,
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (
    file: string,
    args: string[],
    options: { env?: Record<string, string | undefined> },
    done: (error: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    npm.calls.push([file, ...args]);
    npm.envs.push(options.env ?? {});
    const answer = (stdout: string) => done(null, { stdout, stderr: "" });
    if (file === "npm" && args[0] === "run")
      answer(JSON.stringify({ cli: npm.cli, node: "/stand-in/node" }));
    else if (file === "/stand-in/node" && args[0] === "-e" && args[1]?.includes("npm-package-arg"))
      answer(
        JSON.stringify({
          version: npm.version,
          type: args[3]?.startsWith("http") ? npm.urlType : npm.specType,
          name: npm.registryName,
          range: npm.registryRange,
        }),
      );
    else if (file === "/stand-in/node" && args[0]?.endsWith("fetch-registry.cjs"))
      answer(npm.viewed);
    else done(new Error("stand-in npm packs nothing"));
  },
}));

import { configureWindowsGit } from "../windowsGit";
import { fetchPluginSource } from "./pluginSource";

const roots: string[] = [];
afterEach(() => {
  npm.calls = [];
  npm.envs = [];
  npm.version = "10.9.9";
  npm.specType = "directory";
  npm.registryName = "some-spec";
  npm.registryRange = "";
  npm.urlType = "remote";
  npm.cli = "/stand-in/npm/bin/npm-cli.js";
  npm.viewed = "";
  configureWindowsGit(undefined);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fetch = (spec = "./panel", registry?: string) => {
  const root = mkdtempSync(join(tmpdir(), "plugin-source-win-"));
  roots.push(root);
  return fetchPluginSource({ source: "npm", spec, workDir: join(root, "work"), registry });
};

const packed = () => npm.calls.filter((call) => call.includes("pack"));
const REFUSED = /npm 11 or newer is needed/;

describe("an npm source on Windows", () => {
  it.each(["git", "directory", "alias", ""])(
    "never reaches pack on npm 10 when npm's parser calls the spec %j",
    async (type) => {
      npm.specType = type;
      await expect(fetch("some-spec")).rejects.toThrow(REFUSED);
      expect(packed()).toEqual([]);
    },
  );

  it("never reaches pack when npm's parser gives no verdict", async () => {
    npm.specType = undefined;
    await expect(fetch("some-spec")).rejects.toThrow(REFUSED);
    expect(packed()).toEqual([]);
  });

  it.each(["relative/npm-cli.js", "/stand-in/npm/bin/other.js"])(
    "never reaches pack when npm names its script as %j",
    async (cli) => {
      npm.cli = cli;
      npm.specType = "file";
      await expect(fetch("some-spec")).rejects.toThrow(REFUSED);
      expect(packed()).toEqual([]);
    },
  );

  it.each(["file", "remote"])(
    "packs a %s spec on npm 10 with scripts off, by the npm that was named",
    async (type) => {
      npm.specType = type;
      await expect(fetch("some-spec")).rejects.toThrow(/Could not fetch/);
      expect(packed()).toHaveLength(1);
      expect(packed()[0]?.slice(0, 3)).toEqual(["/stand-in/node", npm.cli, "pack"]);
      expect(packed()[0]).toContain("some-spec");
      expect(packed()[0]).toContain("--ignore-scripts");
    },
  );

  describe("a registry package on npm 10", () => {
    const archive = {
      name: "a",
      version: "1.0.0",
      filename: "registry-archive.tgz",
      integrity: "sha512-x",
    };
    const fetched = () => npm.calls.find((call) => call[1]?.endsWith("fetch-registry.cjs"));

    it.each(["tag", "version", "range"])(
      "downloads a %s spec through npm's own libraries, never through pack",
      async (type) => {
        npm.specType = type;
        npm.viewed = JSON.stringify(archive);
        await expect(fetch("some-spec")).rejects.toThrow(/Could not unpack/);
        expect(packed()).toEqual([]);
        expect(fetched()?.[0]).toBe("/stand-in/node");
        expect(fetched()?.[3]).toBe("some-spec");
      },
    );

    it("hands a range to npm's own selection, with the range as the spec says it", async () => {
      npm.specType = "range";
      npm.registryRange = "^1";
      npm.viewed = JSON.stringify(archive);
      await expect(fetch("some-spec@^1")).rejects.toThrow(/Could not unpack/);
      expect(fetched()?.[3]).toBe("some-spec@^1");
    });

    it("looks an alias up as the package it names", async () => {
      npm.specType = "version";
      npm.registryName = "@acme/real";
      npm.registryRange = "1.0.0";
      npm.viewed = JSON.stringify(archive);
      await expect(fetch("alias@npm:@acme/real@1.0.0")).rejects.toThrow(/Could not unpack/);
      expect(fetched()?.[3]).toBe("@acme/real@1.0.0");
    });

    it.each([
      [{ refused: "address" }, /not a plain archive/],
      [{ refused: "checksum" }, /lists no checksum/],
      [{ failed: "EINTEGRITY" }, /does not match the checksum/],
      [{ failed: "E404" }, /Could not look some-spec up in its registry\.$/],
      [{ name: "a" }, /Could not look some-spec up in its registry\.$/],
    ])("reports %j by its step, without unpacking or packing", async (answer, message) => {
      npm.specType = "version";
      npm.viewed = JSON.stringify(answer);
      await expect(fetch("some-spec")).rejects.toThrow(message);
      expect(packed()).toEqual([]);
      expect(npm.calls.some((call) => call[0] === "tar")).toBe(false);
    });

    // The lookup script gets the policy's registry and its scope, so the person's npm settings never answer it.
    it("looks a policy's package up in the policy's registry, scope included", async () => {
      npm.specType = "version";
      npm.viewed = JSON.stringify(archive);
      await expect(fetch("a", "https://registry.admin.example/")).rejects.toThrow(
        /Could not unpack/,
      );
      expect(fetched()?.slice(6)).toEqual(["https://registry.admin.example/", ""]);
      npm.viewed = JSON.stringify({ ...archive, name: "@acme/a" });
      npm.calls = [];
      await expect(fetch("@acme/a", "https://registry.admin.example/")).rejects.toThrow(
        /Could not unpack/,
      );
      expect(fetched()?.slice(6)).toEqual(["https://registry.admin.example/", "@acme"]);
    });

    it("refuses a package other than the one a policy named, from the older-npm path", async () => {
      npm.specType = "version";
      npm.viewed = JSON.stringify(archive);
      await expect(fetch("some-spec", "https://registry.admin.example/")).rejects.toThrow(
        /which is not the package named/,
      );
    });

    it("says the lookup failed, without repeating what the registry said, when nothing readable comes back", async () => {
      npm.specType = "version";
      npm.viewed = "token=secret not json";
      const failure = fetch("some-spec");
      await expect(failure).rejects.toThrow(/Could not look some-spec up in its registry/);
      await expect(failure).rejects.not.toThrow(/secret|folder or git/);
    });
  });

  it("starts every npm with the install's own cache and log folder, discovery included", async () => {
    npm.specType = "version";
    npm.viewed = JSON.stringify({
      name: "a",
      version: "1.0.0",
      filename: "f.tgz",
      integrity: "sha512-x",
    });
    await expect(fetch("some-spec")).rejects.toThrow(/Could not unpack/);
    expect(npm.envs.length).toBeGreaterThan(3);
    for (const env of npm.envs) {
      expect(env.npm_config_logs_dir).toMatch(/plugin-source-win-.*work.npm-logs$/);
      expect(env.npm_config_cache).toMatch(/plugin-source-win-.*work.npm-cache$/);
    }
  });

  it("drops an inherited spelling of a forced npm setting that differs only by case", async () => {
    vi.stubEnv("NPM_CONFIG_CACHE", "/elsewhere/cache");
    vi.stubEnv("Npm_Config_Logs_Dir", "/elsewhere/logs");
    npm.specType = "version";
    npm.viewed = JSON.stringify({
      name: "a",
      version: "1.0.0",
      filename: "f.tgz",
      integrity: "sha512-x",
    });
    await expect(fetch("some-spec")).rejects.toThrow(/Could not unpack/);
    for (const env of npm.envs) {
      const names = Object.keys(env).map((key) => key.toLowerCase());
      expect(names.filter((key) => key === "npm_config_cache")).toHaveLength(1);
      expect(names.filter((key) => key === "npm_config_logs_dir")).toHaveLength(1);
      expect(env.NPM_CONFIG_CACHE).toBeUndefined();
    }
    vi.unstubAllEnvs();
  });

  // Windows looks a bare program name up in the working directory before the
  // search path, and npm runs git inside a git address's clone, where the
  // package could ship a git.exe of its own.
  describe("names the git npm starts by its full path", () => {
    const gitOf = async () => {
      npm.version = "11.2.0";
      await expect(fetch("./panel")).rejects.toThrow(/Could not fetch/);
      const named = new Set(npm.envs.map((env) => env.npm_config_git));
      expect(named.size).toBe(1);
      return [...named][0];
    };

    it("as the app's chosen Git for Windows", async () => {
      // A full path on whatever computer runs this, as Git for Windows' own is there.
      const root = join(tmpdir(), "Git");
      const git = join(root, "cmd", "git.exe");
      configureWindowsGit({
        root,
        git,
        bash: join(root, "bin", "bash.exe"),
        version: "git version 2.56.1.windows.1",
      });
      expect(await gitOf()).toBe(git);
    });

    it("as the first git.exe on the search path without one, passing a git.cmd npm cannot start", async () => {
      const root = mkdtempSync(join(tmpdir(), "plugin-source-win-path-"));
      roots.push(root);
      const shims = join(root, "shims");
      const cmd = join(root, "Git", "cmd");
      mkdirSync(shims);
      mkdirSync(cmd, { recursive: true });
      writeFileSync(join(shims, "git.cmd"), "@git.exe %*\r\n", { mode: 0o755 });
      writeFileSync(join(cmd, "git.exe"), "", { mode: 0o755 });
      vi.stubEnv("PATH", [shims, cmd].join(delimiter));
      expect(await gitOf()).toBe(join(cmd, "git.exe"));
    });

    it("as a file in the install's own folder when no git is found, never the bare name", async () => {
      vi.stubEnv("PATH", "");
      expect(await gitOf()).toMatch(/plugin-source-win-.*work.no-git$/);
    });
  });

  it("packs the spec as given, with scripts off, once the running npm is a whole release of 11 or newer", async () => {
    npm.version = "11.2.0";
    await expect(fetch("./panel")).rejects.toThrow(/Could not fetch/);
    expect(packed()[0]?.slice(0, 4)).toEqual(["/stand-in/node", npm.cli, "pack", "./panel"]);
    expect(packed()[0]).toContain("--ignore-scripts");
  });

  it.each(["", "garbage", "11", "11 (unverified)"])(
    "never reaches pack for a folder when the running npm reports %j",
    async (version) => {
      npm.version = version;
      await expect(fetch("./panel")).rejects.toThrow(REFUSED);
      expect(packed()).toEqual([]);
    },
  );
});
