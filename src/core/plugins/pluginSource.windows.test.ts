import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "win32" as const,
}));

// A stand-in for the processes the fetcher starts: no child, no shell, no
// PATH. `calls` records each one by program and arguments; `version` is what
// npm reports and `specType` what npm's own parser answers for the spec.
const npm = vi.hoisted(() => ({
  calls: [] as string[][],
  version: "",
  parserVersion: undefined as string | undefined,
  specType: "directory",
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
    if (args[0] === "--version") answer(npm.version);
    else if (args[0] === "run") answer("/stand-in/npm/bin/npm-cli.js\n");
    else if (file === "node")
      answer(JSON.stringify({ type: npm.specType, npm: npm.parserVersion ?? npm.version }));
    else done(new Error("stand-in npm packs nothing"));
  },
}));

import { fetchPluginSource } from "./pluginSource";

const roots: string[] = [];
afterEach(() => {
  npm.calls = [];
  npm.specType = "directory";
  npm.parserVersion = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fetch = (spec = "./panel") => {
  const root = mkdtempSync(join(tmpdir(), "plugin-source-win-"));
  roots.push(root);
  return fetchPluginSource({ source: "npm", spec, workDir: join(root, "work") });
};

const packed = () => npm.calls.filter((call) => call[1] === "pack");

describe("an npm source on Windows", () => {
  it.each(["10.9.9", "", "garbage", "11", "11 (unverified)"])(
    "never reaches pack for a folder when npm reports %j",
    async (version) => {
      npm.version = version;
      await expect(fetch()).rejects.toThrow(/npm 11 or newer is needed/);
      expect(packed()).toEqual([]);
    },
  );

  it.each(["git", "directory", "alias", ""])(
    "never reaches pack on npm 10 when npm's parser calls the spec %j",
    async (type) => {
      npm.version = "10.9.9";
      npm.specType = type;
      await expect(fetch("some-spec")).rejects.toThrow(/npm 11 or newer is needed/);
      expect(packed()).toEqual([]);
    },
  );

  it("never reaches pack when the parser belongs to another npm than the one that runs", async () => {
    npm.version = "10.9.9";
    npm.parserVersion = "10.8.0";
    npm.specType = "range";
    await expect(fetch("some-spec")).rejects.toThrow(/npm 11 or newer is needed/);
    expect(packed()).toEqual([]);
  });

  it.each(["range", "tag", "version", "file", "remote"])(
    "packs a %s spec on npm 10 with scripts off",
    async (type) => {
      npm.version = "10.9.9";
      npm.specType = type;
      await expect(fetch("some-spec")).rejects.toThrow(/Could not fetch/);
      expect(packed()).toHaveLength(1);
      expect(packed()[0]).toContain("--ignore-scripts");
    },
  );

  it("packs with scripts off, without asking npm's parser, once npm reports a whole release of 11 or newer", async () => {
    npm.version = "11.2.0";
    await expect(fetch()).rejects.toThrow(/Could not fetch/);
    expect(npm.calls.map((call) => call[1])).toEqual(["--version", "pack"]);
    expect(packed()[0]).toContain("--ignore-scripts");
  });
});
