import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "win32" as const,
}));

// A stand-in for the one process the fetcher starts: no child, no shell, no
// PATH. `calls` records each npm invocation and `version` is what it reports.
const npm = vi.hoisted(() => ({ calls: [] as string[][], version: "" }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (
    _file: string,
    args: string[],
    _options: unknown,
    done: (error: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    npm.calls.push(args);
    if (args[0] === "--version") done(null, { stdout: npm.version, stderr: "" });
    else done(new Error("stand-in npm packs nothing"));
  },
}));

import { fetchPluginSource } from "./pluginSource";

const roots: string[] = [];
afterEach(() => {
  npm.calls = [];
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fetch = () => {
  const root = mkdtempSync(join(tmpdir(), "plugin-source-win-"));
  roots.push(root);
  return fetchPluginSource({ source: "npm", spec: "./panel", workDir: join(root, "work") });
};

describe("an npm source on Windows", () => {
  it.each(["10.9.9", "", "garbage", "11", "11 (unverified)"])(
    "never reaches pack when npm reports %j",
    async (version) => {
      npm.version = version;
      await expect(fetch()).rejects.toThrow(/npm 11 or newer is needed/);
      expect(npm.calls).toEqual([["--version"]]);
    },
  );

  it("packs with scripts off once npm reports a whole release of 11 or newer", async () => {
    npm.version = "11.2.0";
    await expect(fetch()).rejects.toThrow(/Could not fetch/);
    expect(npm.calls.map((args) => args[0])).toEqual(["--version", "pack"]);
    expect(npm.calls[1]).toContain("--ignore-scripts");
  });
});
