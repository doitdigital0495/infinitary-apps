import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  version: "10.9.9",
  specType: "directory" as string | undefined,
  registrySpec: "some-spec" as string | undefined,
  cli: "/stand-in/npm/bin/npm-cli.js",
  viewed: "" as string,
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (
    file: string,
    args: string[],
    _options: unknown,
    done: (error: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    npm.calls.push([file, ...args]);
    const answer = (stdout: string) => done(null, { stdout, stderr: "" });
    if (file === "npm" && args[0] === "run")
      answer(JSON.stringify({ cli: npm.cli, node: "/stand-in/node" }));
    else if (file === "/stand-in/node" && args[0] === "-e" && args[1]?.includes("npm-package-arg"))
      answer(
        JSON.stringify({
          version: npm.version,
          type: npm.specType,
          registrySpec: npm.registrySpec,
        }),
      );
    else if (file === "/stand-in/node" && args[1] === "view") answer(npm.viewed);
    else if (file === "/stand-in/node" && args[0] === "-e")
      answer(`${args.slice(3).sort().reverse()[0]}\n`);
    else done(new Error("stand-in npm packs nothing"));
  },
}));

import { fetchPluginSource } from "./pluginSource";

const roots: string[] = [];
afterEach(() => {
  npm.calls = [];
  npm.version = "10.9.9";
  npm.specType = "directory";
  npm.registrySpec = "some-spec";
  npm.cli = "/stand-in/npm/bin/npm-cli.js";
  npm.viewed = "";
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fetch = (spec = "./panel") => {
  const root = mkdtempSync(join(tmpdir(), "plugin-source-win-"));
  roots.push(root);
  return fetchPluginSource({ source: "npm", spec, workDir: join(root, "work") });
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
    it.each(["tag", "version", "range"])(
      "packs the archive address the registry names for a %s spec, never the spec itself",
      async (type) => {
        npm.specType = type;
        npm.viewed = JSON.stringify({
          version: "1.0.0",
          dist: { tarball: "https://registry.example/some-spec-1.0.0.tgz" },
        });
        await expect(fetch("some-spec")).rejects.toThrow(/Could not fetch/);
        expect(packed()).toHaveLength(1);
        expect(packed()[0]).toContain("https://registry.example/some-spec-1.0.0.tgz");
        expect(packed()[0]).not.toContain("some-spec");
        expect(packed()[0]).toContain("--ignore-scripts");
      },
    );

    it("takes the highest version when a range names several", async () => {
      npm.specType = "range";
      npm.viewed = JSON.stringify([
        { version: "1.1.0", dist: { tarball: "https://r.example/a-1.1.0.tgz" } },
        { version: "1.2.0", dist: { tarball: "https://r.example/a-1.2.0.tgz" } },
      ]);
      await expect(fetch("some-spec")).rejects.toThrow(/Could not fetch/);
      expect(packed()[0]).toContain("https://r.example/a-1.2.0.tgz");
    });

    it.each([
      "git+ssh://git@example.com/acme/panel.git",
      "file:../panel",
      "github:acme/panel",
      "not an address",
    ])("never reaches pack when the registry names %j as the archive", async (tarball) => {
      npm.specType = "version";
      npm.viewed = JSON.stringify({ version: "1.0.0", dist: { tarball } });
      await expect(fetch("some-spec")).rejects.toThrow(REFUSED);
      expect(packed()).toEqual([]);
    });

    it("never reaches pack when the registry lookup shows no version or archive", async () => {
      npm.specType = "version";
      npm.viewed = JSON.stringify({ version: "1.0.0" });
      await expect(fetch("some-spec")).rejects.toThrow(REFUSED);
      expect(packed()).toEqual([]);
    });

    it("looks an alias up as the package it names", async () => {
      npm.specType = "version";
      npm.registrySpec = "@acme/real@1.0.0";
      npm.viewed = JSON.stringify({
        version: "1.0.0",
        dist: { tarball: "https://r.example/real-1.0.0.tgz" },
      });
      await expect(fetch("alias@npm:@acme/real@1.0.0")).rejects.toThrow(/Could not fetch/);
      expect(npm.calls.find((call) => call[2] === "view")?.[3]).toBe("@acme/real@1.0.0");
      expect(packed()[0]).toContain("https://r.example/real-1.0.0.tgz");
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
