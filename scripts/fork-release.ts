/**
 * Fork release helpers for `.github/workflows/fork-release.yml` (INA-8 / INA-20).
 *
 * Plain Node 24 TypeScript (type stripping, no third-party imports) so the
 * resolve job can run before `pnpm install`.
 *
 * Subcommands:
 *   node scripts/fork-release.ts resolve --version <v> --commit <sha>
 *       [--main-ref <ref>] [--repo <dir>] [--existing-tags <list>] [--upstream-tags <list>]
 *   node scripts/fork-release.ts assemble --version <v> --source-commit <sha>
 *       --rollback-version <v> --rollback-tag <tag> --rollback-commit <sha>
 *       --deb <path> --windows-exe <path> --windows-zip <path> --out <dir>
 *       [--release-source <path>] [--fork-commits-file <path>]
 *   node scripts/fork-release.ts verify-bundle --dir <dir> --version <v> --source-commit <sha>
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const UPSTREAM_REPOSITORY = "infinitary-labs/infinitary-apps";
export const UPSTREAM_DOWNLOAD_BASE = "https://downloads.getinfinitary.com/";
export const MIN_FORK_ALPHA = 9001;

const FORK_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)-alpha\.(\d+)$/;
const TAG_VERSION_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export type ReleaseSourceConfig = {
  repository: string;
  downloadBase: string;
  releasePage: string;
};

export type ResolvedForkRelease = {
  version: string;
  tag: string;
  sourceCommit: string;
  repository: string;
  downloadBase: string;
  releasePage: string;
  rollbackTag: string;
  rollbackVersion: string;
  rollbackCommit: string;
  forkCommitCount: number;
  forkCommits: string[];
};

export type ForkReleaseManifest = {
  schemaVersion: 1;
  version: string;
  tag: string;
  sourceCommit: string;
  repository: string;
  downloadBase: string;
  releasePage: string;
  rollbackTarget: {
    version: string;
    tag: string;
    commit: string;
  };
  forkCommits: string[];
  files: Array<{ name: string; size: number; sha256: string }>;
};

export function parseVersionTuple(version: string): [number, number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/.exec(version);
  if (!m) return null;
  const alpha = m[4] === undefined ? Number.POSITIVE_INFINITY : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), alpha];
}

export function compareVersions(a: string, b: string): number {
  const ta = parseVersionTuple(a);
  const tb = parseVersionTuple(b);
  if (!ta || !tb) return a.localeCompare(b);
  for (let i = 0; i < 4; i++) {
    const ai = ta[i] ?? 0;
    const bi = tb[i] ?? 0;
    if (ai !== bi) return ai - bi;
  }
  return 0;
}

export function validateForkVersion(version: string): void {
  const match = FORK_VERSION_RE.exec(version);
  if (!match) {
    throw new Error(
      `Invalid fork release version "${version}": expected X.Y.Z-alpha.N (for example 0.8.19-alpha.9001).`,
    );
  }
  const alphaNumber = Number(match[4]);
  if (!Number.isSafeInteger(alphaNumber) || alphaNumber < MIN_FORK_ALPHA) {
    throw new Error(
      `Fork release version "${version}" uses alpha.${alphaNumber}, below the fork range alpha.${MIN_FORK_ALPHA} reserved to avoid colliding with upstream.`,
    );
  }
}

export function validateForkReleaseSource(config: unknown): ReleaseSourceConfig {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("packaging/release-source.json must be a JSON object.");
  }
  const { repository, downloadBase, releasePage } = config as Record<string, unknown>;
  if (typeof repository !== "string" || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) {
    throw new Error(`Invalid release-source repository: ${JSON.stringify(repository)}`);
  }
  if (repository === UPSTREAM_REPOSITORY) {
    throw new Error(
      `packaging/release-source.json still points at upstream (${UPSTREAM_REPOSITORY}); refusing to build a fork release.`,
    );
  }
  if (typeof downloadBase !== "string" || typeof releasePage !== "string") {
    throw new Error("packaging/release-source.json must define downloadBase and releasePage strings.");
  }
  const baseUrl = new URL(downloadBase);
  const pageUrl = new URL(releasePage);
  if (
    baseUrl.protocol !== "https:" ||
    baseUrl.pathname !== "/" ||
    baseUrl.search ||
    baseUrl.hash ||
    baseUrl.username ||
    baseUrl.password
  ) {
    throw new Error(`Invalid release-source downloadBase "${downloadBase}": must be an https:// origin with path "/".`);
  }
  if (baseUrl.href === UPSTREAM_DOWNLOAD_BASE) {
    throw new Error(
      `packaging/release-source.json still uses upstream downloadBase (${UPSTREAM_DOWNLOAD_BASE}); refusing to build a fork release.`,
    );
  }
  if (pageUrl.protocol !== "https:" || pageUrl.username || pageUrl.password || pageUrl.hash) {
    throw new Error(`Invalid release-source releasePage "${releasePage}".`);
  }
  return {
    repository,
    downloadBase: baseUrl.href,
    releasePage: pageUrl.href,
  };
}

/** Files whose changes alter saved-data schemas and would make rollback to upstream lossy. */
export function isSavedDataSchemaPath(filePath: string): boolean {
  if (filePath.endsWith(".test.ts")) return false;
  if (
    filePath === "src/core/storage/migrations.ts" ||
    filePath === "src/core/storage/db.ts" ||
    filePath === "src/core/storage/knowledgeStore.ts"
  ) {
    return true;
  }
  return /^src\/core\/storage\/[^/]*migrat[^/]*\.ts$/i.test(filePath);
}

function git(repo: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitOk(repo: string, args: string[]): boolean {
  try {
    execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function parseTagList(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
}

export function resolveForkRelease(options: {
  repo: string;
  version: string;
  commit: string;
  mainRef?: string;
  existingTags?: string;
  upstreamTags?: string;
}): ResolvedForkRelease {
  const { repo, version, commit } = options;
  const mainRef = options.mainRef || "refs/heads/main";

  validateForkVersion(version);
  if (!SHA40_RE.test(commit)) {
    throw new Error(`Invalid commit "${commit}": expected a full 40-character lowercase hex SHA.`);
  }
  if (!gitOk(repo, ["cat-file", "-e", `${commit}^{commit}`])) {
    throw new Error(`Commit ${commit} does not exist in this repository.`);
  }
  if (!gitOk(repo, ["rev-parse", "--verify", "--quiet", `${mainRef}^{commit}`])) {
    throw new Error(`Main ref "${mainRef}" does not resolve to a commit.`);
  }
  if (!gitOk(repo, ["merge-base", "--is-ancestor", commit, mainRef])) {
    throw new Error(
      `Commit ${commit} is not reachable from ${mainRef}; fork releases must pin a commit on fork main.`,
    );
  }

  const tag = `v${version}`;
  if (gitOk(repo, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`])) {
    throw new Error(`Tag ${tag} already exists in git; refusing to reuse a version.`);
  }
  const existing = parseTagList(options.existingTags);
  if (existing.has(tag) || existing.has(version)) {
    throw new Error(`Version ${version} (${tag}) already exists on the fork; refusing to reuse it.`);
  }
  const upstream = parseTagList(options.upstreamTags);
  if (upstream.has(tag) || upstream.has(version)) {
    throw new Error(`Version ${version} (${tag}) already exists upstream; refusing to reuse it.`);
  }

  let rawSource: string;
  try {
    rawSource = git(repo, ["show", `${commit}:packaging/release-source.json`]);
  } catch {
    throw new Error(`Commit ${commit} has no packaging/release-source.json.`);
  }
  const releaseSource = validateForkReleaseSource(JSON.parse(rawSource));

  const mergedTags = git(repo, ["tag", "--merged", commit, "--list", "v*"])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const upstreamAncestors: Array<{ tag: string; version: string }> = [];
  for (const candidate of mergedTags) {
    const m = TAG_VERSION_RE.exec(candidate);
    if (!m) continue;
    const alpha = m[4] === undefined ? undefined : Number(m[4]);
    if (alpha !== undefined && alpha >= MIN_FORK_ALPHA) continue;
    upstreamAncestors.push({ tag: candidate, version: candidate.slice(1) });
  }
  if (upstreamAncestors.length === 0) {
    throw new Error(
      `No upstream release tag (vX.Y.Z or vX.Y.Z-alpha.N with N < ${MIN_FORK_ALPHA}) is an ancestor of ${commit}; cannot determine a rollback target.`,
    );
  }
  upstreamAncestors.sort((a, b) => compareVersions(b.version, a.version));
  const rollback = upstreamAncestors[0];
  if (!rollback) {
    throw new Error(`No upstream release tag found as an ancestor of ${commit}.`);
  }
  const rollbackCommit = git(repo, ["rev-list", "-n", "1", rollback.tag]);

  const changedStorage = git(repo, [
    "diff",
    "--name-only",
    `${rollback.tag}..${commit}`,
    "--",
    "src/core/storage/",
  ])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const migrationChanges = changedStorage.filter(isSavedDataSchemaPath);
  if (migrationChanges.length > 0) {
    throw new Error(
      `Refusing fork release: saved-data schema or migration files changed since upstream rollback target ${rollback.tag}: ${migrationChanges.join(", ")}. Rollback to ${rollback.version} could lose data.`,
    );
  }

  const forkCommits = git(repo, ["log", "--format=%H %s", `${rollback.tag}..${commit}`])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    version,
    tag,
    sourceCommit: commit,
    repository: releaseSource.repository,
    downloadBase: releaseSource.downloadBase,
    releasePage: releaseSource.releasePage,
    rollbackTag: rollback.tag,
    rollbackVersion: rollback.version,
    rollbackCommit,
    forkCommitCount: forkCommits.length,
    forkCommits,
  };
}

export function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function expectedAssetNames(version: string) {
  return {
    deb: `infinitary-${version}-linux-amd64.deb`,
    windowsExe: `Infinitary-${version}-windows-x64-setup.exe`,
    windowsZip: `Infinitary-${version}-windows-x64.zip`,
    downloadsArchive: `infinitary-${version}-downloads.tar.gz`,
    buildsFeed: "infinitary-builds.json",
    manifest: "fork-release-manifest.json",
    sums: "SHA256SUMS",
  };
}

export function buildForkFeed(options: {
  version: string;
  sourceCommit: string;
  releaseSource: ReleaseSourceConfig;
  deb: { name: string; sha256: string };
  windowsExe: { name: string; sha256: string };
  windowsZip: { name: string; sha256: string };
}) {
  const { version, sourceCommit, releaseSource, deb, windowsExe, windowsZip } = options;
  const prefix = `${releaseSource.downloadBase}releases/v${version}/`;
  return {
    schemaVersion: 1 as const,
    channels: {
      alpha: {
        version,
        releaseUrl: releaseSource.releasePage,
        sourceCommit,
        systems: {
          linux: {
            x64: {
              deb: { url: `${prefix}${deb.name}`, sha256: deb.sha256 },
            },
          },
          windows: {
            x64: {
              exe: { url: `${prefix}${windowsExe.name}`, sha256: windowsExe.sha256 },
              zip: { url: `${prefix}${windowsZip.name}`, sha256: windowsZip.sha256 },
            },
          },
        },
      },
    },
  };
}

export function assembleForkBundle(options: {
  version: string;
  sourceCommit: string;
  rollbackVersion: string;
  rollbackTag: string;
  rollbackCommit: string;
  debPath: string;
  windowsExePath: string;
  windowsZipPath: string;
  outDir: string;
  releaseSourcePath?: string;
  forkCommits?: string[];
}): ForkReleaseManifest {
  validateForkVersion(options.version);
  if (!SHA40_RE.test(options.sourceCommit)) {
    throw new Error(`Invalid sourceCommit "${options.sourceCommit}".`);
  }
  if (!SHA40_RE.test(options.rollbackCommit)) {
    throw new Error(`Invalid rollbackCommit "${options.rollbackCommit}".`);
  }

  const releaseSource = validateForkReleaseSource(
    JSON.parse(readFileSync(options.releaseSourcePath || "packaging/release-source.json", "utf8")),
  );
  const names = expectedAssetNames(options.version);

  const checkInput = (filePath: string, expectedName: string) => {
    const resolved = resolve(filePath);
    if (!existsSync(resolved) || !lstatSync(resolved).isFile()) {
      throw new Error(`Missing release artifact: ${filePath}`);
    }
    if (basename(resolved) !== expectedName) {
      throw new Error(`Expected artifact named ${expectedName}, got ${basename(resolved)}`);
    }
    return { path: resolved, name: expectedName, sha256: sha256File(resolved), size: statSync(resolved).size };
  };

  const deb = checkInput(options.debPath, names.deb);
  const windowsExe = checkInput(options.windowsExePath, names.windowsExe);
  const windowsZip = checkInput(options.windowsZipPath, names.windowsZip);

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const feed = buildForkFeed({
    version: options.version,
    sourceCommit: options.sourceCommit,
    releaseSource,
    deb,
    windowsExe,
    windowsZip,
  });
  const feedJson = `${JSON.stringify(feed, null, 2)}\n`;

  const treeDir = mkdtempSync(join(tmpdir(), "fork-downloads-tree-"));
  try {
    const feedsDir = join(treeDir, "feeds");
    const releaseDir = join(treeDir, "releases", `v${options.version}`);
    mkdirSync(feedsDir, { recursive: true });
    mkdirSync(releaseDir, { recursive: true });
    writeFileSync(join(feedsDir, names.buildsFeed), feedJson);
    for (const asset of [deb, windowsExe, windowsZip]) {
      copyFileSync(asset.path, join(releaseDir, asset.name));
      writeFileSync(join(releaseDir, `${asset.name}.sha256`), `${asset.sha256}  ${asset.name}\n`);
    }

    const archiveOut = join(outDir, names.downloadsArchive);
    execFileSync("tar", ["-czf", archiveOut, "-C", treeDir, "feeds", "releases"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    rmSync(treeDir, { recursive: true, force: true });
  }

  copyFileSync(deb.path, join(outDir, names.deb));
  copyFileSync(windowsExe.path, join(outDir, names.windowsExe));
  copyFileSync(windowsZip.path, join(outDir, names.windowsZip));
  writeFileSync(join(outDir, names.buildsFeed), feedJson);

  const baseFiles = [names.deb, names.windowsExe, names.windowsZip, names.buildsFeed, names.downloadsArchive].sort();
  const manifestFiles = baseFiles.map((name) => {
    const full = join(outDir, name);
    return { name, size: statSync(full).size, sha256: sha256File(full) };
  });

  const manifest: ForkReleaseManifest = {
    schemaVersion: 1,
    version: options.version,
    tag: `v${options.version}`,
    sourceCommit: options.sourceCommit,
    repository: releaseSource.repository,
    downloadBase: releaseSource.downloadBase,
    releasePage: releaseSource.releasePage,
    rollbackTarget: {
      version: options.rollbackVersion,
      tag: options.rollbackTag,
      commit: options.rollbackCommit,
    },
    forkCommits: options.forkCommits ?? [],
    files: manifestFiles,
  };
  writeFileSync(join(outDir, names.manifest), `${JSON.stringify(manifest, null, 2)}\n`);

  const allSumFiles = [...baseFiles, names.manifest].sort();
  const sumsText =
    allSumFiles.map((name) => `${sha256File(join(outDir, name))}  ${name}`).join("\n") + "\n";
  writeFileSync(join(outDir, names.sums), sumsText);

  return manifest;
}

export function verifyForkBundle(options: {
  dir: string;
  version: string;
  sourceCommit: string;
}): { verifiedFiles: number; version: string } {
  validateForkVersion(options.version);
  const dir = resolve(options.dir);
  const names = expectedAssetNames(options.version);
  const sumsPath = join(dir, names.sums);
  if (!existsSync(sumsPath)) {
    throw new Error(`Missing ${names.sums} in ${dir}`);
  }
  const lines = readFileSync(sumsPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const byName = new Map<string, string>();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    const digest = m?.[1];
    const name = m?.[2];
    if (!digest || !name) throw new Error(`Invalid SHA256SUMS line: ${line}`);
    if (byName.has(name)) throw new Error(`Duplicate SHA256SUMS entry: ${name}`);
    byName.set(name, digest);
  }
  const required = [
    names.deb,
    names.windowsExe,
    names.windowsZip,
    names.buildsFeed,
    names.downloadsArchive,
    names.manifest,
  ];
  for (const name of required) {
    if (!byName.has(name)) {
      throw new Error(`SHA256SUMS is missing required asset ${name}`);
    }
  }
  for (const [name, expected] of byName) {
    const filePath = join(dir, name);
    if (!existsSync(filePath) || !lstatSync(filePath).isFile()) {
      throw new Error(`SHA256SUMS references missing file ${name}`);
    }
    const actual = sha256File(filePath);
    if (actual !== expected) {
      throw new Error(`SHA-256 mismatch for ${name}: expected ${expected}, got ${actual}`);
    }
  }

  const feedRaw = readFileSync(join(dir, names.buildsFeed), "utf8");
  const feed = JSON.parse(feedRaw) as {
    schemaVersion?: number;
    channels?: {
      alpha?: {
        version?: string;
        sourceCommit?: string;
        systems?: {
          linux?: { x64?: { deb?: { url?: string; sha256?: string } } };
          windows?: {
            x64?: {
              exe?: { url?: string; sha256?: string };
              zip?: { url?: string; sha256?: string };
            };
          };
        };
      };
    };
  };
  const alpha = feed.channels?.alpha;
  if (feed.schemaVersion !== 1 || !alpha) {
    throw new Error("infinitary-builds.json does not have schemaVersion 1 and channels.alpha.");
  }
  if (alpha.version !== options.version || alpha.sourceCommit !== options.sourceCommit) {
    throw new Error(
      `infinitary-builds.json names ${alpha.version}@${alpha.sourceCommit}, expected ${options.version}@${options.sourceCommit}.`,
    );
  }
  const debEntry = alpha.systems?.linux?.x64?.deb;
  const exeEntry = alpha.systems?.windows?.x64?.exe;
  const zipEntry = alpha.systems?.windows?.x64?.zip;
  if (
    !debEntry?.sha256 ||
    !SHA256_RE.test(debEntry.sha256) ||
    debEntry.sha256 !== byName.get(names.deb)
  ) {
    throw new Error("infinitary-builds.json linux.x64.deb sha256 does not match SHA256SUMS.");
  }
  if (
    !exeEntry?.sha256 ||
    !SHA256_RE.test(exeEntry.sha256) ||
    exeEntry.sha256 !== byName.get(names.windowsExe)
  ) {
    throw new Error("infinitary-builds.json windows.x64.exe sha256 does not match SHA256SUMS.");
  }
  if (
    !zipEntry?.sha256 ||
    !SHA256_RE.test(zipEntry.sha256) ||
    zipEntry.sha256 !== byName.get(names.windowsZip)
  ) {
    throw new Error("infinitary-builds.json windows.x64.zip sha256 does not match SHA256SUMS.");
  }

  const unpackDir = mkdtempSync(join(tmpdir(), "fork-downloads-verify-"));
  try {
    execFileSync("tar", ["-xzf", join(dir, names.downloadsArchive), "-C", unpackDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const packedFeed = join(unpackDir, "feeds", names.buildsFeed);
    if (!existsSync(packedFeed) || readFileSync(packedFeed, "utf8") !== feedRaw) {
      throw new Error("downloads archive feeds/infinitary-builds.json does not match top-level feed.");
    }
    for (const name of [names.deb, names.windowsExe, names.windowsZip]) {
      const packedAsset = join(unpackDir, "releases", `v${options.version}`, name);
      if (!existsSync(packedAsset) || sha256File(packedAsset) !== byName.get(name)) {
        throw new Error(`downloads archive releases/v${options.version}/${name} is missing or mismatched.`);
      }
      const packedSidecar = join(unpackDir, "releases", `v${options.version}`, `${name}.sha256`);
      const expectedSidecar = `${byName.get(name)}  ${name}\n`;
      if (!existsSync(packedSidecar) || readFileSync(packedSidecar, "utf8") !== expectedSidecar) {
        throw new Error(
          `downloads archive releases/v${options.version}/${name}.sha256 is missing or mismatched.`,
        );
      }
    }
  } finally {
    rmSync(unpackDir, { recursive: true, force: true });
  }

  return { verifiedFiles: byName.size, version: options.version };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "resolve") {
    const { values } = parseArgs({
      args: rest,
      options: {
        version: { type: "string" },
        commit: { type: "string" },
        "main-ref": { type: "string" },
        repo: { type: "string" },
        "existing-tags": { type: "string" },
        "upstream-tags": { type: "string" },
      },
    });
    if (!values.version || !values.commit) {
      throw new Error("resolve requires --version and --commit");
    }
    const result = resolveForkRelease({
      repo: resolve(values.repo || process.cwd()),
      version: values.version,
      commit: values.commit,
      mainRef: values["main-ref"],
      existingTags: values["existing-tags"],
      upstreamTags: values["upstream-tags"],
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === "assemble") {
    const { values } = parseArgs({
      args: rest,
      options: {
        version: { type: "string" },
        "source-commit": { type: "string" },
        "rollback-version": { type: "string" },
        "rollback-tag": { type: "string" },
        "rollback-commit": { type: "string" },
        deb: { type: "string" },
        "windows-exe": { type: "string" },
        "windows-zip": { type: "string" },
        out: { type: "string" },
        "release-source": { type: "string" },
        "fork-commits-file": { type: "string" },
      },
    });
    const required = [
      "version",
      "source-commit",
      "rollback-version",
      "rollback-tag",
      "rollback-commit",
      "deb",
      "windows-exe",
      "windows-zip",
      "out",
    ] as const;
    for (const key of required) {
      if (!values[key]) throw new Error(`assemble requires --${key}`);
    }
    const forkCommits = values["fork-commits-file"]
      ? readFileSync(values["fork-commits-file"], "utf8")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    const manifest = assembleForkBundle({
      version: values.version!,
      sourceCommit: values["source-commit"]!,
      rollbackVersion: values["rollback-version"]!,
      rollbackTag: values["rollback-tag"]!,
      rollbackCommit: values["rollback-commit"]!,
      debPath: values.deb!,
      windowsExePath: values["windows-exe"]!,
      windowsZipPath: values["windows-zip"]!,
      outDir: values.out!,
      releaseSourcePath: values["release-source"],
      forkCommits,
    });
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }

  if (command === "verify-bundle") {
    const { values } = parseArgs({
      args: rest,
      options: {
        dir: { type: "string" },
        version: { type: "string" },
        "source-commit": { type: "string" },
      },
    });
    if (!values.dir || !values.version || !values["source-commit"]) {
      throw new Error("verify-bundle requires --dir, --version, and --source-commit");
    }
    const result = verifyForkBundle({
      dir: values.dir,
      version: values.version,
      sourceCommit: values["source-commit"],
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  throw new Error(`Unknown command "${command ?? ""}". Expected resolve, assemble, or verify-bundle.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
