import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "win32" as const,
}));

import { fetchPluginSource } from "./pluginSource";

const savedPath = process.env.PATH;
const roots: string[] = [];
afterEach(() => {
  process.env.PATH = savedPath;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A stand-in npm that logs each call and answers `--version` with `version`. */
function standInNpm(version: string): { calls: () => string[]; workDir: string } {
  const root = mkdtempSync(join(tmpdir(), "plugin-source-win-"));
  roots.push(root);
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  const bin = join(root, "npm");
  writeFileSync(
    bin,
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nif [ "$1" = "--version" ]; then echo ${JSON.stringify(version)}; exit 0; fi\nexit 1\n`,
  );
  chmodSync(bin, 0o755);
  process.env.PATH = `${root}:${savedPath}`;
  return {
    workDir: join(root, "work"),
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

describe("an npm source on Windows", () => {
  it.each(["10.9.9", "", "garbage", "11", "11 (unverified)"])(
    "never reaches pack when npm reports %j",
    async (version) => {
      const npm = standInNpm(version);
      await expect(
        fetchPluginSource({ source: "npm", spec: "./panel", workDir: npm.workDir }),
      ).rejects.toThrow(/npm 11 or newer is needed/);
      expect(npm.calls()).toEqual(["--version"]);
    },
  );

  it("packs once npm reports a whole release of 11 or newer", async () => {
    const npm = standInNpm("11.2.0");
    await expect(
      fetchPluginSource({ source: "npm", spec: "./panel", workDir: npm.workDir }),
    ).rejects.toThrow(/Could not fetch/);
    expect(npm.calls().map((call) => call.split(" ")[0])).toEqual(["--version", "pack"]);
  });
});
