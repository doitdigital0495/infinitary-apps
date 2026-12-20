import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A panel or runbook added from npm on a Windows computer with Node's
 * standard install (docs/ui-plugins.md, "Install by talking"): the fetcher
 * starts the npm.cmd that install puts on the search path, through the real
 * cmd.exe with npm's fixed locate words only, then packs with the node and
 * npm-cli.js it names, scripts off. Node's folder is reached through a
 * junction whose path has spaces and parentheses, as
 * C:\Program Files (x86)\nodejs has. npm reads only this test's own empty
 * settings files and none of the account's npm_config_ variables. It runs
 * only on Windows, in the Windows check's build job
 * (.github/workflows/windows.yml), and writes only under the account's
 * temporary folder.
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const started = vi.hoisted((): string[][] => []);
vi.mock("../utilityQos", async (importOriginal) => {
  const real = await importOriginal<typeof import("../utilityQos")>();
  return {
    ...real,
    atUtilityQos: (file: string, args: readonly string[]) => {
      started.push([file, ...args]);
      return real.atUtilityQos(file, args);
    },
  };
});

import { fetchPluginSource } from "./pluginSource";

const windows = process.platform === "win32";
const SYSTEM = win32.join(process.env.SystemRoot?.trim() || "C:\\Windows", "System32");
const REFUSED = /npm 11 or newer is needed/;
const PANEL_FILES = ["mark.js", "package.json", "panel.html"];
// A child started synchronously holds the thread Vitest's own timer needs, so
// each carries its own limit, inside a case's.
const CHILD_TIMEOUT_MS = 30_000;
// Every script npm could run while packing or installing a package.
const SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "prepack", "postpack"];

/** The folder of a standard Node install: this Node's own, or where Node's installer puts it. */
function standardNode(): string {
  const places = [
    dirname(process.execPath),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs"),
  ];
  const found = places.find((dir) =>
    ["node.exe", "npm.cmd", join("node_modules", "npm", "bin", "npm-cli.js")].every((file) =>
      existsSync(join(dir, file)),
    ),
  );
  if (!found) throw new Error(`No Node install with npm.cmd in ${places.join(" or ")}`);
  return found;
}

/** A package whose every script would leave a marker named for it in `PLUGIN_SOURCE_MARKERS`. */
function writePackage(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  const scripts = Object.fromEntries(SCRIPTS.map((script) => [script, `node mark.js ${script}`]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", scripts }));
  writeFileSync(
    join(dir, "mark.js"),
    "require('fs').writeFileSync(require('path').join(process.env.PLUGIN_SOURCE_MARKERS, process.argv[2]), '');\n",
  );
  writeFileSync(join(dir, "panel.html"), "<p>Plants to water this week</p>\n");
}

describe.runIf(windows)("a plugin added from npm through Windows' own npm launcher", () => {
  let root = "";
  let nodejs = "";
  let otherNode = "";
  let archive = "";
  let markers = "";

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "plugin-source-win-native-"));
    nodejs = join(root, "Program Files (x86)", "nodejs");
    mkdirSync(dirname(nodejs), { recursive: true });
    symlinkSync(standardNode(), nodejs, "junction");
    // A second node.exe with no npm beside it, such as a standalone Node
    // earlier on the search path, which a script's bare `node` starts.
    otherNode = join(root, "other-node");
    mkdirSync(otherNode);
    copyFileSync(join(nodejs, "node.exe"), join(otherNode, "node.exe"));
    const staging = join(root, "staging");
    writePackage(join(staging, "package"), "acme-panel");
    archive = join(root, "acme-panel.tgz");
    execFileSync(join(SYSTEM, "tar.exe"), ["-czf", archive, "-C", staging, "package"], {
      timeout: CHILD_TIMEOUT_MS,
    });
    markers = join(root, "markers");
    mkdirSync(markers);
    writeFileSync(join(root, "user.npmrc"), "");
    writeFileSync(join(root, "global.npmrc"), "");
  });

  afterAll(() => {
    // The junction goes by itself first, so nothing under it is ever removed.
    if (existsSync(nodejs)) unlinkSync(nodejs);
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    started.length = 0;
    vi.stubEnv("PATH", [nodejs, process.env.PATH ?? ""].join(delimiter));
    vi.stubEnv("PLUGIN_SOURCE_MARKERS", markers);
    // npm reads a setting from any variable so named, in any case, such as
    // NPM_CONFIG_PREFIX choosing another npm or NPM_CONFIG_SCRIPT_SHELL
    // another shell: none of the account's reaches the fetch or the control.
    for (const key of Object.keys(process.env)) {
      if (/^npm_config_/i.test(key)) vi.stubEnv(key, undefined);
    }
    vi.stubEnv("npm_config_userconfig", join(root, "user.npmrc"));
    vi.stubEnv("npm_config_globalconfig", join(root, "global.npmrc"));
    return () => vi.unstubAllEnvs();
  });

  const fetchNpm = (spec: string, work: string) =>
    fetchPluginSource({ source: "npm", spec, workDir: join(root, work) });
  const throughCmd = () => started.filter(([file]) => /\\cmd\.exe$/i.test(file ?? ""));
  const LOCATE = () => [
    join(SYSTEM, "cmd.exe"),
    "/d",
    "/s",
    "/v:off",
    "/c",
    `""${join(nodejs, "npm.cmd")}" run where --silent"`,
  ];

  it("adds an archive through Node's npm.cmd, started by cmd.exe with npm's locate words only", async () => {
    vi.stubEnv("PATH", [otherNode, nodejs, process.env.PATH ?? ""].join(delimiter));
    const fetched = await fetchNpm(archive, "work-archive");
    expect(readdirSync(fetched.dir).sort()).toEqual(PANEL_FILES);
    const sha512 = createHash("sha512").update(readFileSync(archive)).digest("base64");
    expect(fetched.pinned).toBe(`acme-panel@1.0.0 sha512-${sha512}`);
    expect(throughCmd()).toEqual([LOCATE()]);
    const pack = started.find((start) => start[2] === "pack");
    expect(pack?.[1]).toMatch(/\\npm-cli\.js$/);
    expect(pack).toContain(archive);
    expect(pack).toContain("--ignore-scripts");
    // Every step runs on the node.exe beside npm.cmd, which npm itself runs
    // on, never the other node.exe the search path finds first.
    const runtime = realpathSync.native(join(nodejs, "node.exe"));
    const read = started.find((start) => start[1] === "-e");
    expect([read?.[0], pack?.[0]].map((node) => realpathSync.native(node ?? ""))).toEqual([
      runtime,
      runtime,
    ]);
    expect(runtime).not.toBe(realpathSync.native(join(otherNode, "node.exe")));
    // Windows' own tar.exe unpacks it, never a tar the search path finds first.
    expect(started.find((start) => start[1] === "-xzf")?.[0]).toBe(join(SYSTEM, "tar.exe"));
    expect(readdirSync(markers)).toEqual([]);
  });

  it("hands npm a spec holding cmd.exe's special characters as one argument, starting nothing it names", async () => {
    const odd = join(root, "a & mkdir injected (%USERNAME%) ^x", "acme-panel.tgz");
    mkdirSync(dirname(odd), { recursive: true });
    copyFileSync(archive, odd);
    const fetched = await fetchNpm(odd, "work-odd");
    expect(readdirSync(fetched.dir).sort()).toEqual(PANEL_FILES);
    expect(started.find((start) => start[2] === "pack")).toContain(odd);
    expect(throughCmd()).toEqual([LOCATE()]);
    expect(existsSync(join(root, "work-odd", "injected"))).toBe(false);
    expect(existsSync(join(root, "work-odd", "locate-npm", "injected"))).toBe(false);
    expect(readdirSync(markers)).toEqual([]);
  });

  it("never runs a folder's prepare: packed with scripts off on npm 11 or newer, refused before packing on older npm", async () => {
    const folder = join(root, "acme-folder");
    writePackage(folder, "acme-folder");
    const outcome = await fetchNpm(folder, "work-folder").then(
      (fetched) => readdirSync(fetched.dir).sort(),
      (error: Error) => error.message,
    );
    expect(readdirSync(markers)).toEqual([]);
    // The npm the launcher named, by its runtime and folder, as its spec reading was started.
    const read = started.find((start) => start[1] === "-e");
    expect(read, "npm's own reading of the spec").toBeDefined();
    const [node = "", , , npmFolder = ""] = read ?? [];
    const { version } = JSON.parse(readFileSync(join(npmFolder, "package.json"), "utf8")) as {
      version: string;
    };
    if (Number(version.split(".")[0]) >= 11) expect(outcome).toEqual(PANEL_FILES);
    else {
      expect(outcome).toMatch(REFUSED);
      expect(started.find((start) => start[2] === "pack")).toBeUndefined();
    }

    // The control: that same npm, with the same settings but scripts forced
    // on, runs prepare, so a marker above would show a script that ran.
    const control = join(root, "control");
    mkdirSync(join(control, "markers"), { recursive: true });
    execFileSync(
      node,
      [join(npmFolder, "bin", "npm-cli.js"), "pack", folder, "--ignore-scripts=false"],
      {
        cwd: control,
        env: {
          ...process.env,
          PLUGIN_SOURCE_MARKERS: join(control, "markers"),
          npm_config_cache: join(control, "cache"),
          npm_config_logs_max: "0",
          npm_config_update_notifier: "false",
        },
        timeout: CHILD_TIMEOUT_MS,
      },
    );
    expect(readdirSync(join(control, "markers"))).toContain("prepare");
  });

  it("refuses before anything starts when no npm launcher is on the search path", async () => {
    vi.stubEnv("PATH", SYSTEM);
    await expect(fetchNpm(archive, "work-none")).rejects.toThrow(
      /no npm was found on this computer's search path/,
    );
    expect(started).toEqual([]);
  });
});
