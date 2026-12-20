import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
 * C:\Program Files (x86)\nodejs has. It runs only on Windows, in the
 * Windows check's build job (.github/workflows/windows.yml), and writes only
 * under the account's temporary folder.
 */

vi.setConfig({ testTimeout: 60_000 });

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
  let archive = "";
  let markers = "";

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "plugin-source-win-native-"));
    nodejs = join(root, "Program Files (x86)", "nodejs");
    mkdirSync(dirname(nodejs), { recursive: true });
    symlinkSync(standardNode(), nodejs, "junction");
    const staging = join(root, "staging");
    writePackage(join(staging, "package"), "acme-panel");
    archive = join(root, "acme-panel.tgz");
    execFileSync(join(SYSTEM, "tar.exe"), ["-czf", archive, "-C", staging, "package"]);
    markers = join(root, "markers");
    mkdirSync(markers);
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
    const fetched = await fetchNpm(archive, "work-archive");
    expect(readdirSync(fetched.dir).sort()).toEqual(PANEL_FILES);
    const sha512 = createHash("sha512").update(readFileSync(archive)).digest("base64");
    expect(fetched.pinned).toBe(`acme-panel@1.0.0 sha512-${sha512}`);
    expect(throughCmd()).toEqual([LOCATE()]);
    const pack = started.find((start) => start[2] === "pack");
    expect(pack?.[1]).toMatch(/\\npm-cli\.js$/);
    expect(pack).toContain(archive);
    expect(pack).toContain("--ignore-scripts");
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

  it("never runs a folder's prepare: packed with scripts off on npm 11 or newer, refused on older npm", async () => {
    const folder = join(root, "acme-folder");
    writePackage(folder, "acme-folder");
    // The control: the same npm packing the folder without the install's
    // settings runs prepare, so a marker would show a script that ran.
    const control = join(root, "control");
    mkdirSync(join(control, "markers"), { recursive: true });
    execFileSync(
      join(nodejs, "node.exe"),
      [join(nodejs, "node_modules", "npm", "bin", "npm-cli.js"), "pack", folder],
      {
        cwd: control,
        env: {
          ...process.env,
          PLUGIN_SOURCE_MARKERS: join(control, "markers"),
          npm_config_cache: join(control, "cache"),
          npm_config_logs_max: "0",
          npm_config_update_notifier: "false",
        },
      },
    );
    expect(readdirSync(join(control, "markers"))).toContain("prepare");

    const outcome = await fetchNpm(folder, "work-folder").then(
      (fetched) => readdirSync(fetched.dir).sort(),
      (error: Error) => error.message,
    );
    const read = started.find((start) => start[1] === "-e");
    const version = JSON.parse(readFileSync(join(read?.[3] ?? "", "package.json"), "utf8")) as {
      version: string;
    };
    if (Number(version.version.split(".")[0]) >= 11) expect(outcome).toEqual(PANEL_FILES);
    else expect(outcome).toMatch(REFUSED);
    expect(readdirSync(markers)).toEqual([]);
  });

  it("refuses before anything starts when no npm launcher is on the search path", async () => {
    vi.stubEnv("PATH", SYSTEM);
    await expect(fetchNpm(archive, "work-none")).rejects.toThrow(
      /no npm was found on this computer's search path/,
    );
    expect(started).toEqual([]);
  });
});
