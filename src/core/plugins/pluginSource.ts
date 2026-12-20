import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import { hostEnv, hostPath } from "../hostEnv";
import { hostPlatform } from "../platform";
import { isExecutable, programFiles } from "../userBin";
import { atUtilityQos } from "../utilityQos";
import { windowsGit } from "../windowsGit";
import { git } from "../workspace/git";
import type { PluginInstallSource } from "./pluginRecords";

const execFileAsync = promisify(execFile);

/**
 * Where an installed plugin's files come from (one plugin vehicle, Phase A
 * item 3; captain's A2a: npm, a git address, or a folder, pinned). Every
 * source ends the same way: its files are COPIED as plain files into a
 * directory the installer owns - a link, a device or a tree past the caps
 * is refused - and the copy is pinned to exactly what was fetched.
 *
 * Nothing a plugin ships runs here. npm is asked to pack with
 * `--ignore-scripts` (no lifecycle script, not even for a git or folder
 * dependency's `prepare`) and starts the app's git by its full path, never
 * one a package's own .npmrc names or its clone holds (see `hostGit`), git
 * clones with hooks pointed at /dev/null and checks out no submodule, and
 * the folder source only reads. The copy is data until the frame realm
 * draws its panel, contained (Phase A item 4).
 */

/** A plugin tree bigger than this is refused: a panel is a few small files. */
export const PLUGIN_FILE_CAP = 400;
export const PLUGIN_BYTES_CAP = 8 * 1024 * 1024;
/** How long one fetch step may take before the install is refused. */
const FETCH_TIMEOUT_MS = 120_000;

const SKIPPED_DIRS = new Set([".git", "node_modules"]);

export class PluginSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginSourceError";
  }
}

export type FetchedPlugin = {
  /** The plugin's files, copied as plain files. */
  dir: string;
  /** What the install is pinned to (see `StagedPlugin.pinned`). */
  pinned: string;
  /** The id the source suggests: the folder's name, the repository's, or the package's. */
  suggestedId: string;
  /** What identifies the source across versions: the folder, the address, the package name. */
  identity: string;
};

export type PluginFetchRequest = {
  source: PluginInstallSource;
  spec: string;
  /** A fresh directory the fetch may fill; the caller removes it. */
  workDir: string;
  /**
   * The registry an npm pack must name, which an administrator's install
   * sources chose: given on the command line for the package's scope and
   * for every other, so the person's own npm settings cannot send it
   * elsewhere. Absent, npm's own settings choose, as with no policy.
   */
  registry?: string;
};

export type PluginFetcher = (request: PluginFetchRequest) => Promise<FetchedPlugin>;

export const fetchPluginSource: PluginFetcher = async (request) => {
  const spec = request.spec.trim();
  if (!spec) throw new PluginSourceError("Name where it comes from.");
  if (spec.startsWith("-")) {
    throw new PluginSourceError(`"${spec}" is not a place it can come from.`);
  }
  await mkdir(request.workDir, { recursive: true });
  const dest = join(request.workDir, "files");
  switch (request.source) {
    case "path":
      return fetchFolder(spec, dest);
    case "git":
      return fetchGit(spec, request.workDir, dest);
    case "npm":
      return fetchNpm(spec, request.workDir, dest, request.registry);
  }
};

/**
 * What names the same source across versions: the folder, the git address
 * without its version, the package name. An add from a different source
 * under an id already taken is refused rather than read as an update.
 */
export function sourceIdentity(source: PluginInstallSource, spec: string, pinned: string): string {
  const trimmed = spec.trim();
  if (source === "path") {
    const expanded =
      trimmed === "~" || trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(1)) : trimmed;
    return resolve(expanded);
  }
  if (source === "git") {
    const hash = trimmed.lastIndexOf("#");
    return hash > 0 ? trimmed.slice(0, hash) : trimmed;
  }
  const nameAtVersion = pinned.split(" ")[0] ?? pinned;
  return nameAtVersion.slice(0, Math.max(nameAtVersion.lastIndexOf("@"), 0)) || nameAtVersion;
}

async function fetchFolder(spec: string, dest: string): Promise<FetchedPlugin> {
  const expanded = spec === "~" || spec.startsWith("~/") ? join(homedir(), spec.slice(1)) : spec;
  if (!isAbsolute(expanded)) {
    throw new PluginSourceError(`"${spec}" is not a full folder path; name it from the top.`);
  }
  const folder = resolve(expanded);
  const info = await lstat(folder).catch(() => null);
  if (!info?.isDirectory()) throw new PluginSourceError(`There is no folder at ${folder}.`);
  const pinned = await copyPlainTree(folder, dest);
  return { dir: dest, pinned, suggestedId: basename(folder), identity: folder };
}

/**
 * The address git would fetch for `address` once the person's own git
 * settings rewrite it (`url.<base>.insteadOf`): read without reaching the
 * network, so an install source is judged by where it really goes too.
 */
export async function gitFetchAddress(address: string, cwd: string): Promise<string> {
  return (await git(cwd, ["ls-remote", "--get-url", "--", address])).trim();
}

async function fetchGit(spec: string, workDir: string, dest: string): Promise<FetchedPlugin> {
  const hash = spec.lastIndexOf("#");
  const address = hash > 0 ? spec.slice(0, hash) : spec;
  const ref = hash > 0 ? spec.slice(hash + 1) : "";
  if (address.startsWith("-") || /^ext::/i.test(address)) {
    throw new PluginSourceError(`"${address}" is not an address it can come from.`);
  }
  if (ref && (!/^[A-Za-z0-9._/-]+$/.test(ref) || ref.startsWith("-"))) {
    throw new PluginSourceError(`"${ref}" is not a version it can be pinned to.`);
  }
  const clone = join(workDir, "clone");
  try {
    await git(workDir, ["clone", "--quiet", "--no-recurse-submodules", "--", address, clone], {
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if (ref) {
      await git(
        clone,
        ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", ref],
        {
          timeoutMs: FETCH_TIMEOUT_MS,
        },
      );
    }
  } catch (error) {
    throw new PluginSourceError(
      `Could not fetch ${address}${ref ? ` at ${ref}` : ""}: ${firstLine(error)}`,
    );
  }
  const commit = await git(clone, ["rev-parse", "HEAD"]);
  await copyPlainTree(clone, dest);
  const name =
    address
      .replace(/[/\\]+$/, "")
      .split(/[/:\\]/)
      .pop() ?? "";
  return {
    dir: dest,
    pinned: commit,
    suggestedId: name.replace(/\.git$/, ""),
    identity: address,
  };
}

interface PackedArchive {
  name: string;
  version: string;
  filename: string;
  integrity?: string;
}

async function fetchNpm(
  spec: string,
  workDir: string,
  dest: string,
  registry?: string,
): Promise<FetchedPlugin> {
  const packed = join(workDir, "packed");
  const scope = /^(@[^/]+)\//.exec(spec)?.[1];
  const named = registry
    ? [`--registry=${registry}`, ...(scope ? [`--${scope}:registry=${registry}`] : [])]
    : [];
  await mkdir(packed, { recursive: true });
  const plan = await packPlan(spec, workDir);
  // Under a policy the administrator's registry answers on both paths, never the person's own npm settings.
  const policy = registry ? { registry, scope } : undefined;
  const archive = plan.registry
    ? await downloadRegistryArchive(plan.registry, spec, packed, workDir, policy)
    : await packWithNpm(plan, spec, packed, workDir, named);
  const { name, version, filename, integrity } = archive;
  // Under a policy the spec named one registry package: whichever path fetched it, any other is refused.
  const at = spec.indexOf("@", 1);
  if (registry && name !== (at > 0 ? spec.slice(0, at) : spec)) {
    throw new PluginSourceError(`npm fetched ${name} for ${spec}, which is not the package named.`);
  }
  const unpacked = join(workDir, "unpacked");
  await mkdir(unpacked, { recursive: true });
  // Windows' own tar.exe, in every Windows 10 since 1803, reads a drive
  // letter as part of a path; a GNU tar earlier on the search path, such as
  // Git for Windows' own, reads `C:` as a remote host to connect to.
  const tar = hostPlatform() === "win32" ? windowsSystemProgram("tar.exe") : "tar";
  try {
    await run(tar, ["-xzf", join(packed, basename(filename)), "-C", unpacked], workDir);
  } catch (error) {
    throw new PluginSourceError(`Could not unpack ${name}@${version}: ${firstLine(error)}`);
  }
  await copyPlainTree(join(unpacked, "package"), dest);
  return {
    dir: dest,
    pinned: `${name}@${version}${integrity ? ` ${integrity}` : ""}`,
    suggestedId: name.replace(/^@[^/]+\//, ""),
    identity: name,
  };
}

async function packWithNpm(
  plan: PackPlan,
  spec: string,
  packed: string,
  workDir: string,
  named: string[],
): Promise<PackedArchive> {
  let stdout: string;
  try {
    // A throwaway cache of its own: nothing this install fetches is read
    // back by any other, and nothing another left behind is trusted here.
    stdout = await run(
      plan.file,
      [
        ...plan.prefix,
        "pack",
        plan.spec,
        "--ignore-scripts",
        ...plan.flags,
        "--json",
        "--pack-destination",
        packed,
        "--cache",
        join(workDir, "npm-cache"),
        ...named,
      ],
      workDir,
    );
  } catch (error) {
    throw new PluginSourceError(`Could not fetch ${spec}: ${firstLine(error)}`);
  }
  let entry:
    | { name?: unknown; version?: unknown; filename?: unknown; integrity?: unknown }
    | undefined;
  try {
    [entry] = JSON.parse(stdout.slice(stdout.indexOf("["))) as NonNullable<typeof entry>[];
  } catch {
    throw new PluginSourceError(`Could not read what npm fetched for ${spec}.`);
  }
  const { name, version, filename, integrity } = entry ?? {};
  if (typeof name !== "string" || typeof version !== "string" || typeof filename !== "string") {
    throw new PluginSourceError(`Could not read what npm fetched for ${spec}.`);
  }
  return {
    name,
    version,
    filename,
    integrity: typeof integrity === "string" ? integrity : undefined,
  };
}

// The script the older-npm Windows lookup runs under the running npm's node. Its arguments are the npm root, the
// spec, the destination folder, the cache folder, then the policy's registry and scope, when a policy names one.
// i18n-exempt: a script for node to run, not words for a person
export const REGISTRY_LOOKUP_SCRIPT = [
  "const path = require('path');",
  "const [root, registrySpec, destDir, cache, policyRegistry, policyScope] = process.argv.slice(2);",
  "process.argv = [process.argv[0]];",
  "const report = (error) => { console.log(JSON.stringify({ failed: String((error && error.code) || 'unknown') })); process.exit(0); };",
  "process.on('uncaughtException', report); process.on('unhandledRejection', report);",
  "(async () => {",
  "try {",
  "const Npm = require(path.join(root, 'lib', 'npm.js'));",
  "const npm = new Npm(); await npm.load();",
  "const pacote = require(path.join(root, 'node_modules', 'pacote'));",
  "const parse = require(path.join(root, 'node_modules', 'npm-package-arg'));",
  "const opts = { ...npm.flatOptions, cache: path.join(cache, '_cacache') };",
  "if (policyRegistry) { opts.registry = policyRegistry; if (policyScope) opts[policyScope + ':registry'] = policyRegistry; }",
  "const m = await pacote.manifest(registrySpec, opts);",
  "const integrity = m._integrity && String(m._integrity);",
  "if (!integrity) return console.log(JSON.stringify({ refused: 'checksum' }));",
  "if (typeof m._resolved !== 'string' || parse(m._resolved).type !== 'remote') return console.log(JSON.stringify({ refused: 'address' }));",
  "const filename = 'registry-archive.tgz';",
  "const file = path.join(destDir, filename);",
  "await pacote.tarball.file(m._resolved, file, opts);",
  "const ssri = require(path.join(root, 'node_modules', 'ssri'));",
  "await ssri.checkStream(require('fs').createReadStream(file), integrity).catch((error) => { require('fs').rmSync(file, { force: true }); throw error; });",
  "const sha512 = await ssri.fromStream(require('fs').createReadStream(file), { algorithms: ['sha512'] });",
  "console.log(JSON.stringify({ name: m.name, version: m.version, filename, integrity: String(sha512) }));",
  "} catch (error) { report(error); }",
  "})();",
].join("\n");

/**
 * Older npm on Windows, registry package: the running npm's own libraries do
 * what `npm pack` would, in two steps that stop short of its second fetcher
 * choice. `pacote.manifest` selects the version with npm's own selection and
 * configuration (registry, tags, credentials) and names the archive and the
 * registry's checksum for it. Only an archive address that npm's parser
 * reads as a plain remote archive goes on: `pacote.tarball.file` saves it to
 * a file, and only then does `ssri` check the finished file against the
 * registry's checksum, in whatever form the registry lists it. Nothing is
 * unpacked before that check passes. The pin is the file's own SHA-512, the
 * form `npm pack` reports, so an unchanged archive pins the same either way.
 * Failures are reported by step, without what the registry said.
 */
async function downloadRegistryArchive(
  registry: { npm: RunningNpm; spec: string },
  spec: string,
  packed: string,
  workDir: string,
  policy: { registry: string; scope?: string } | undefined,
): Promise<PackedArchive> {
  const script = join(workDir, "fetch-registry.cjs");
  await writeFile(script, REGISTRY_LOOKUP_SCRIPT);
  const failed = () => new PluginSourceError(`Could not look ${spec} up in its registry.`);
  let answer: {
    name?: unknown;
    version?: unknown;
    filename?: unknown;
    integrity?: unknown;
    refused?: unknown;
    failed?: unknown;
  };
  try {
    answer = JSON.parse(
      await run(
        registry.npm.node,
        [
          script,
          registry.npm.folder,
          registry.spec,
          packed,
          join(workDir, "npm-cache"),
          policy?.registry ?? "",
          policy?.scope ?? "",
        ],
        workDir,
      ),
    );
  } catch {
    throw failed();
  }
  const { name, version, filename, integrity } = answer;
  if (answer.refused === "address") {
    // i18n-exempt: served to a model, never shown to a person
    throw new PluginSourceError(
      `Its registry names an address for ${spec} that is not a plain archive.`,
    );
  }
  if (answer.refused === "checksum") {
    // i18n-exempt: served to a model, never shown to a person
    throw new PluginSourceError(`Its registry lists no checksum for ${spec}.`);
  }
  if (answer.failed === "EINTEGRITY") {
    // i18n-exempt: served to a model, never shown to a person
    throw new PluginSourceError(
      `What was fetched for ${spec} does not match the checksum its registry lists for it.`,
    );
  }
  if (
    typeof name !== "string" ||
    typeof version !== "string" ||
    typeof filename !== "string" ||
    typeof integrity !== "string"
  ) {
    throw failed();
  }
  return { name, version, filename, integrity };
}

/**
 * What `npm pack` runs, and what it is asked to pack: the program and its
 * leading arguments, the spec, and the flags that keep scripts off.
 */
interface PackPlan {
  file: string;
  prefix: string[];
  spec: string;
  flags: string[];
  /** A registry package fetched through the running npm's own libraries, not `npm pack`. */
  registry?: { npm: RunningNpm; spec: string };
}

/**
 * npm 10 runs a folder's `prepare` on `npm pack` even under
 * `--ignore-scripts` (pacote's folder fetcher ignores the flag; npm 11
 * honours it). Off Windows, the script shell is a do-nothing script this
 * install writes itself and names by absolute path: a bare name would be
 * looked up on a path the package can put its own folders on.
 *
 * Windows has no such shell to name. There the install starts the npm
 * launcher a person's `npm` would start (`windowsNpmLauncher`) once, to learn
 * the one npm that runs by absolute script and runtime paths, and every
 * later step uses that pair. On npm 11 or newer the flag holds. On an older
 * npm only a ready-made archive is packed as asked. A registry package is not handed to `npm pack`,
 * which would pick a second fetcher for whatever the registry's answer says,
 * a folder or git address included; see `downloadRegistryArchive`. Anything
 * else, or any answer that cannot be confirmed, is refused before anything is
 * packed or fetched.
 */
async function packPlan(spec: string, workDir: string): Promise<PackPlan> {
  if (hostPlatform() !== "win32") {
    const shell = join(workDir, "no-script-shell");
    // i18n-exempt: a script for the shell to run, not words for a person
    await writeFile(shell, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return { file: "npm", prefix: [], spec, flags: ["--script-shell", shell] };
  }
  const launcher = windowsNpmLauncher();
  if (!launcher) {
    // i18n-exempt: served to a model, never shown to a person
    throw new PluginSourceError(
      `Could not add ${spec} from npm: no npm was found on this computer's search path.`,
    );
  }
  let running: RunningNpm | undefined;
  let reading: SpecReading | undefined;
  try {
    running = await findRunningNpm(launcher, workDir);
    reading = await readSpec(running, spec, workDir);
  } catch (error) {
    // A step that says why it stopped stands; anything else is left unconfirmed, refused below.
    if (error instanceof PluginSourceError) throw error;
  }
  const refuse = () =>
    new PluginSourceError(
      // i18n-exempt: served to a model, never shown to a person
      `Could not add ${spec} from npm: this npm (${reading?.version || "version unknown"}) may run package scripts for it; npm 11 or newer is needed for a folder or git address.`,
    );
  if (!running || !reading) throw refuse();
  const base = { file: running.node, prefix: [running.cli], flags: [] };
  const major = /^(\d+)\.\d+\.\d+(-[\w.-]+)?$/.exec(reading.version)?.[1];
  if (major !== undefined && Number(major) >= 11) return { ...base, spec };
  if (reading.type === "file" || reading.type === "remote") return { ...base, spec };
  if (REGISTRY_SPEC_TYPES.has(reading.type ?? "") && reading.name) {
    const range = reading.range ? `@${reading.range}` : "";
    return { ...base, spec, registry: { npm: running, spec: `${reading.name}${range}` } };
  }
  throw refuse();
}

const REGISTRY_SPEC_TYPES = new Set(["tag", "version", "range"]);

interface RunningNpm {
  node: string;
  cli: string;
  folder: string;
  version: string;
}

/** What npm's own `npm-package-arg` makes of a spec (an alias reads as its target). */
interface SpecReading {
  version: string;
  type?: string;
  name?: string;
  range?: string;
}

/**
 * The npm that `launcher` starts, named by itself: npm tells a script it runs
 * its own script file and the node that runs it, so a global folder or a
 * program name found on a path never stands in for it. The script's own
 * `node` is whichever the search path finds first, which need not be npm's:
 * Node's npm.cmd starts the node.exe beside it.
 */
async function findRunningNpm(launcher: string, workDir: string): Promise<RunningNpm> {
  const locate = join(workDir, "locate-npm");
  await mkdir(locate, { recursive: true });
  // i18n-exempt: a script for npm to run, not words for a person
  const where =
    'node -p "JSON.stringify({cli:process.env.npm_execpath,node:process.env.npm_node_execpath})"';
  await writeFile(
    join(locate, "package.json"),
    JSON.stringify({ name: "locate-npm", version: "0.0.0", scripts: { where } }),
  );
  const start = launcherStart(launcher);
  const named = JSON.parse(await run(start.file, start.args, locate, workDir, start.verbatim)) as {
    cli?: unknown;
    node?: unknown;
  };
  const { cli, node } = named;
  if (
    typeof cli !== "string" ||
    typeof node !== "string" ||
    !isAbsolute(cli) ||
    !isAbsolute(node) ||
    basename(cli) !== "npm-cli.js"
  ) {
    throw new Error("npm did not name its own script and runtime");
  }
  return { node, cli, folder: dirname(dirname(cli)), version: "" };
}

/**
 * The npm launcher a person's `npm` starts on Windows, by its full path: the
 * first npm.com, npm.exe, npm.bat or npm.cmd, in PATHEXT's order, in a folder
 * of the app's search path. Node's own installer puts npm.cmd beside
 * node.exe, and Node starts no batch file without a shell; a version manager
 * may put an npm.exe there instead. As in `hostGit`, a folder named relative
 * to the working directory is skipped and one named from a root without a
 * drive is qualified before it is checked; a folder in quotes is read
 * without them, as cmd.exe reads it.
 */
function windowsNpmLauncher(): string | undefined {
  for (const raw of hostPath().split(delimiter)) {
    const entry = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(entry)) continue;
    const found = programFiles(resolve(entry), "npm", process.env, "win32").find(
      (file) => /\.(com|exe|bat|cmd)$/i.test(file) && isExecutable(file),
    );
    if (found) return found;
  }
  return undefined;
}

/** The words the launcher is started with: fixed, so nothing a spec says reaches cmd.exe. */
const LOCATE_ARGS = ["run", "where", "--silent"];

/**
 * How the launcher starts: an .exe or .com by itself, a batch file through
 * the system's own cmd.exe, as Node's `shell` option would start it (`/d`
 * skips the AutoRun commands the registry may name, `/s` keeps the line
 * inside the outer quotes as given), with delayed expansion off so a `!`
 * stays literal. cmd.exe still expands `%NAME%` inside quotes, so a launcher
 * whose path holds a `%` is refused, never started.
 */
function launcherStart(launcher: string): { file: string; args: string[]; verbatim: boolean } {
  if (!/\.(bat|cmd)$/i.test(launcher)) {
    return { file: launcher, args: [...LOCATE_ARGS], verbatim: false };
  }
  if (/[%"]/.test(launcher)) {
    // i18n-exempt: served to a model, never shown to a person
    throw new PluginSourceError(
      `Could not start the npm at ${launcher}: cmd.exe would not read its path whole.`,
    );
  }
  const cmd = windowsSystemProgram("cmd.exe");
  const line = `"${launcher}" ${LOCATE_ARGS.join(" ")}`;
  return { file: cmd, args: ["/d", "/s", "/v:off", "/c", `"${line}"`], verbatim: true };
}

/**
 * A program Windows keeps in System32, by its full path, so no program of
 * the same name on the search path stands in for it.
 */
function windowsSystemProgram(name: string): string {
  return win32.join(process.env.SystemRoot?.trim() || "C:\\Windows", "System32", name);
}

/**
 * Reads `spec` with the parser of that same npm, the one `npm pack` reads it
 * with. A spec the parser throws on has no type.
 */
async function readSpec(npm: RunningNpm, spec: string, workDir: string): Promise<SpecReading> {
  // i18n-exempt: a script for node to run, not words for a person
  const read = [
    "const path = require('path'); const out = {};",
    "out.version = require(path.join(process.argv[1], 'package.json')).version;",
    "try {",
    "const arg = require(path.join(process.argv[1], 'node_modules', 'npm-package-arg'))(process.argv[2], process.argv[3]);",
    "const target = arg.type === 'alias' ? arg.subSpec : arg;",
    "out.type = target.type; out.name = target.name; out.range = target.rawSpec;",
    "} catch {}",
    "console.log(JSON.stringify(out));",
  ].join(" ");
  const answer = JSON.parse(
    await run(npm.node, ["-e", read, npm.folder, spec, workDir], workDir),
  ) as {
    version?: unknown;
    type?: unknown;
    name?: unknown;
    range?: unknown;
  };
  if (typeof answer.version !== "string") throw new Error("npm reported no version");
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return {
    version: answer.version,
    type: text(answer.type),
    name: text(answer.name),
    range: text(answer.range),
  };
}

/**
 * The git npm starts, by its full path: the app's chosen Git for Windows,
 * else the first git on the app's search path. npm's own default is the
 * bare name, which Windows looks up in the working directory before the
 * search path, and npm runs git inside the package's clone, where a
 * `git.exe` the package ships would be found first. A folder named
 * relative to the working directory is skipped for the same reason; with
 * no git found, npm is given a file that does not exist, so a git address
 * fails instead of starting whatever the clone holds.
 *
 * Every path is qualified before it is checked and handed over: Windows
 * reads one named from a root without a drive, such as `\Tools\git.exe`,
 * on the drive of the working directory, and the clone npm starts git in
 * can sit on another drive than the app's.
 */
function hostGit(scratch: string): string {
  const platform = hostPlatform();
  const chosen = platform === "win32" ? windowsGit()?.git : undefined;
  if (chosen) return resolve(chosen);
  for (const entry of hostPath().split(delimiter)) {
    if (!isAbsolute(entry)) continue;
    // Windows starts a .cmd or .bat only through a shell, and npm starts git without one.
    const found = programFiles(resolve(entry), "git", process.env, platform).find(
      (file) => (platform !== "win32" || /\.(com|exe)$/i.test(file)) && isExecutable(file),
    );
    if (found) return found;
  }
  return resolve(scratch, "no-git");
}

/**
 * The settings every npm start here forces. Windows reads an environment
 * name without regard to case and passes the first of duplicates, so an
 * inherited spelling such as NPM_CONFIG_CACHE is dropped, never left to beat
 * the lowercase one.
 */
function npmEnv(scratch: string): NodeJS.ProcessEnv {
  const forced: Record<string, string> = {
    npm_config_ignore_scripts: "true",
    npm_config_audit: "false",
    // npm checks the registry for a newer npm whenever its cache has no note
    // of a recent check, and each install's cache is new: without this, even
    // packing a folder asks the network about npm itself.
    npm_config_update_notifier: "false",
    // npm prepares a git address's package with a dependency install inside
    // its clone, which reads the clone's own .npmrc, where `git` could name
    // a file the package ships, started for each git dependency. Set here,
    // it outranks any project's setting (see `hostGit`).
    npm_config_git: hostGit(scratch),
    // npm opens its cache and writes a log as it starts, before any option
    // of ours is read: both belong to this install's own folder.
    npm_config_cache: join(scratch, "npm-cache"),
    npm_config_logs_dir: join(scratch, "npm-logs"),
    npm_config_logs_max: "0",
  };
  const taken = new Set(Object.keys(forced));
  const env = hostEnv(forced);
  for (const key of Object.keys(env)) {
    if (!taken.has(key) && taken.has(key.toLowerCase())) delete env[key];
  }
  return env;
}

/** `verbatim` hands Windows the arguments unquoted, for a cmd.exe line `launcherStart` quoted itself. */
async function run(
  file: string,
  args: string[],
  cwd: string,
  scratch: string = cwd,
  verbatim = false,
): Promise<string> {
  const command = atUtilityQos(file, args);
  const { stdout } = await execFileAsync(command.file, command.args, {
    cwd,
    env: npmEnv(scratch),
    maxBuffer: 16 * 1024 * 1024,
    timeout: FETCH_TIMEOUT_MS,
    // The app has no console of its own, so a console program it starts
    // would open a window of its own on Windows.
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  });
  return stdout;
}

/**
 * Copies a plugin tree as plain files and directories, and returns the
 * pin of what it copied: `sha256:` over every relative path and its bytes,
 * in order. A link anywhere is refused - it could point outside the tree -
 * as is a device, a socket, or a tree past the caps. Version control and
 * installed dependencies stay behind.
 */
export async function copyPlainTree(from: string, to: string): Promise<string> {
  const files: { rel: string; bytes: Buffer }[] = [];
  let total = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), child);
      } else if (entry.isFile()) {
        const bytes = await readFile(join(dir, entry.name));
        total += bytes.byteLength;
        files.push({ rel: child, bytes });
        if (files.length > PLUGIN_FILE_CAP || total > PLUGIN_BYTES_CAP) {
          throw new PluginSourceError(
            `It is too big for a panel: at most ${PLUGIN_FILE_CAP} files and ${PLUGIN_BYTES_CAP / 1024 / 1024} MB.`,
          );
        }
      } else if (entry.isSymbolicLink()) {
        throw new PluginSourceError(`It holds a link (${child}); a panel is plain files.`);
      } else {
        throw new PluginSourceError(`It holds something that is not a file (${child}).`);
      }
    }
  };
  await walk(from, "");
  await rm(to, { recursive: true, force: true });
  const hash = createHash("sha256");
  for (const file of files) {
    const target = join(to, ...file.rel.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, file.bytes);
    hash.update(file.rel);
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  await mkdir(to, { recursive: true });
  return `sha256:${hash.digest("hex")}`;
}

function firstLine(error: unknown): string {
  const text =
    (error as { stderr?: unknown })?.stderr && String((error as { stderr: unknown }).stderr).trim()
      ? String((error as { stderr: unknown }).stderr)
      : error instanceof Error
        ? error.message
        : String(error);
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "unknown error"
  );
}
