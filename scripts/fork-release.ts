/**
 * Fork release helpers for `.github/workflows/fork-release.yml` (`docs/alpha.md`, "Fork releases").
 *
 * Plain Node 24 TypeScript (type stripping, no third-party imports) so the
 * resolve job can run before `pnpm install`.
 *
 * Subcommands:
 *   node scripts/fork-release.ts resolve --version <v> --commit <sha>
 *       [--main-ref <ref>] [--repo <dir>] [--existing-tags <list>] [--upstream-tags <list>]
 *   node scripts/fork-release.ts assemble --version <v> --source-commit <sha>
 *       --rollback-version <v> --rollback-tag <tag> --rollback-commit <sha>
 *       --deb <path> --appimage <path> --windows-exe <path> --windows-zip <path> --android-apk <path> --out <dir>
 *       --build-run-id <n> --build-run-attempt <n> --windows-checks fresh|hosted
 *       [--release-source <path>] [--fork-commits-file <path>]
 *   node scripts/fork-release.ts verify-bundle --dir <dir> --version <v> --source-commit <sha>
 *
 * The Android app's release build (`docs/android.md`, "Fork releases"):
 *   node scripts/fork-release.ts android-version-code --version <v>
 *   node scripts/fork-release.ts check-android --apk <path> --version <v> --keystore <path> --mapping <path>
 *       [--sdk <dir>]
 *
 * The publish mode's gate, each reading GitHub's own answers the job saved:
 *   node scripts/fork-release.ts find-draft --releases <ndjson> --version <v>
 *   node scripts/fork-release.ts read-provenance --draft <json> --dir <dir> --repository <owner/name>
 *       --version <v> [--commit <sha>]    (only SHA256SUMS and the manifest need be in <dir>)
 *   node scripts/fork-release.ts verify-draft --draft <json> --dir <dir> --repository <owner/name>
 *       --version <v> [--commit <sha>]
 *   node scripts/fork-release.ts verify-checks --run <json> --jobs <ndjson> --repository <owner/name>
 *       --build-run-id <n> --build-run-attempt <n> --default-branch <name> --windows-checks fresh|hosted --draft-sums <path> --kept-sums <path>
 *   node scripts/fork-release.ts check-release --draft <json> --release <json> --refs <json>
 *       --state draft|published
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  BRAND_FILE_STEM,
  BRAND_NAME,
  brandAssetNames,
  previousAssetNames,
} from "../src/shared/brand.ts";
import { compareSemver, isAlphaVersion, parseSemver } from "../src/shared/semver.ts";

export const UPSTREAM_REPOSITORY = "infinitary-labs/infinitary-apps";
export const UPSTREAM_DOWNLOAD_BASE = "https://downloads.getinfinitary.com/";
export const MIN_FORK_ALPHA = 9001;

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
  /**
   * The fork-release.yml run and attempt that built, checked and assembled
   * these files. A publish reads that attempt's checks, so a draft whose
   * manifest names no run can never publish.
   */
  buildRun: BuildRun;
  /**
   * Which Windows checks the build ran, as the run's own update-check job
   * result says: "fresh" when the fresh Windows 11 desktop checks ran, "hosted"
   * when the fork has no runner for them and the release publishes without
   * them. A publish reads the path from here, never from which jobs skipped.
   */
  windowsChecks: WindowsChecks;
  files: Array<{ name: string; size: number; sha256: string }>;
};

export type BuildRun = { id: number; attempt: number };
export type WindowsChecks = "fresh" | "hosted";

function checkWindowsChecks(value: unknown): WindowsChecks {
  if (value !== "fresh" && value !== "hosted") {
    throw new Error(`Invalid windowsChecks ${JSON.stringify(value)}: expected fresh or hosted.`);
  }
  return value;
}

export function validateForkVersion(version: string): void {
  if (!isAlphaVersion(version)) {
    throw new Error(
      `Invalid fork release version "${version}": expected strict SemVer X.Y.Z-alpha.N (for example 0.8.19-alpha.9001).`,
    );
  }
  const parsed = parseSemver(version);
  const alphaNumber = Number(parsed?.prerelease[1]);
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
    throw new Error(
      `Invalid release-source downloadBase "${downloadBase}": must be an https:// origin with path "/".`,
    );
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

/** Files whose changes alter saved-data schemas or format revisions and make rollback to upstream lossy. */
export function isSavedDataSchemaPath(filePath: string): boolean {
  if (filePath.endsWith(".test.ts")) return false;
  if (
    filePath === "src/core/storage/migrations.ts" ||
    filePath === "src/core/storage/db.ts" ||
    filePath === "src/core/storage/knowledgeStore.ts" ||
    filePath === "src/core/storage/savedDataCompatibility.ts"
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

  if (!gitOk(repo, ["cat-file", "-e", `${commit}:scripts/fork-release.ts`])) {
    throw new Error(
      `Commit ${commit} predates scripts/fork-release.ts; pin a commit on fork main that includes the fork release tooling.`,
    );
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
    if (!candidate.startsWith("v")) continue;
    const candidateVersion = candidate.slice(1);
    const parsed = parseSemver(candidateVersion);
    if (!parsed || parsed.build.length > 0) continue;
    if (parsed.prerelease.length > 0) {
      if (!isAlphaVersion(candidateVersion)) continue;
      if (Number(parsed.prerelease[1]) >= MIN_FORK_ALPHA) continue;
    }
    upstreamAncestors.push({ tag: candidate, version: candidateVersion });
  }
  if (upstreamAncestors.length === 0) {
    throw new Error(
      `No upstream release tag (vX.Y.Z or vX.Y.Z-alpha.N with N < ${MIN_FORK_ALPHA}) is an ancestor of ${commit}; cannot determine a rollback target.`,
    );
  }
  upstreamAncestors.sort((a, b) => compareSemver(b.version, a.version) ?? 0);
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

/**
 * The files a fork release carries. A release made before the rename carries
 * the older download names (`previous`); every release since carries the
 * name setting's (packaging/brand.json).
 */
export function expectedAssetNames(version: string, generation: "brand" | "previous" = "brand") {
  const downloads = generation === "brand" ? brandAssetNames(version) : previousAssetNames(version);
  return {
    deb: downloads.linuxDeb,
    // The name every installed home asks for (src/core/devices/publishedBuilds.ts), so the brand never renames it.
    appImage: `infinitary-${version}-linux-x86_64.AppImage`,
    windowsExe: downloads.windowsExe,
    windowsZip: downloads.windowsZip,
    androidApk: `infinitary-${version}-android.apk`,
    downloadsArchive: `infinitary-${version}-downloads.tar.gz`,
    buildsFeed: "infinitary-builds.json",
    manifest: "fork-release-manifest.json",
    sums: "SHA256SUMS",
  };
}

/** The names the build jobs' own files carry, which assembling renames to `expectedAssetNames`. */
export function builtAssetNames(version: string) {
  return expectedAssetNames(version, "previous");
}

/** Which generation of download names a folder of a release's files holds. */
export function assetNamesIn(version: string, dir: string) {
  const brand = expectedAssetNames(version, "brand");
  const previous = expectedAssetNames(version, "previous");
  return !existsSync(join(dir, brand.windowsExe)) && existsSync(join(dir, previous.windowsExe))
    ? previous
    : brand;
}

/** Play and Android refuse a version code above this (developer.android.com, "Version your app"). */
const LARGEST_ANDROID_VERSION_CODE = 2_100_000_000;

/**
 * The Android version code of a fork release: it rises with every release and stays above the 1 of the first file
 * (docs/android.md, "Fork releases"). Android installs an update only when its code is higher than the installed one's,
 * so the code is the version's own order: major, minor, patch, then the fork alpha's place in its range (alpha.9001 is 1).
 * 0.8.19-alpha.9001 is 8019001, and the widest version the fields hold, 20.99.999-alpha.9999, is 2099999999.
 */
export function androidVersionCode(version: string): number {
  validateForkVersion(version);
  const parsed = parseSemver(version);
  const major = Number(parsed?.major);
  const minor = Number(parsed?.minor);
  const patch = Number(parsed?.patch);
  const place = Number(parsed?.prerelease[1]) - (MIN_FORK_ALPHA - 1);
  if (major > 20 || minor > 99 || patch > 999 || place > 999) {
    throw new Error(
      `Version ${version} is beyond what an Android version code holds: major up to 20, minor up to 99, patch up to 999 and alpha up to ${MIN_FORK_ALPHA + 998}.`,
    );
  }
  const code = ((major * 100 + minor) * 1000 + patch) * 1000 + place;
  if (code <= 1 || code > LARGEST_ANDROID_VERSION_CODE) {
    throw new Error(`Version ${version} makes version code ${code}, outside 2 to ${LARGEST_ANDROID_VERSION_CODE}.`);
  }
  return code;
}

export const ANDROID_PACKAGE = "com.getinfinitary.app";

/**
 * What keeps a built Android file from joining a fork release, from the tools' own answers: aapt2's badging, apksigner's
 * verdict with the certificates it reads, and the SHA-256 of the certificate android/app/debug.keystore holds. The file
 * must be this version, not debuggable, signed once with that certificate (the one the app's card alerts depend on, so a
 * phone keeps its join when it updates from the first file), and built through R8, whose mapping the build kept.
 */
export function androidApkProblems(options: {
  version: string;
  badging: string;
  apksigner: string;
  keystoreCertificate: string;
  mapping: { size: number } | null;
}): string[] {
  const problems: string[] = [];
  const head = /^package: name='([^']*)' versionCode='([^']*)' versionName='([^']*)'/m.exec(options.badging);
  if (!head) {
    problems.push("The file's badging names no package, version code and version name.");
  } else {
    const [, name, code, versionName] = head;
    const wantCode = androidVersionCode(options.version);
    if (name !== ANDROID_PACKAGE) problems.push(`The file is package ${name}, not ${ANDROID_PACKAGE}.`);
    if (Number(code) !== wantCode) problems.push(`The file's version code is ${code}, not ${wantCode}.`);
    if (versionName !== options.version) problems.push(`The file's version name is ${versionName}, not ${options.version}.`);
  }
  if (/^application-debuggable/m.test(options.badging)) problems.push("The file is debuggable.");
  if (!/^Verifies$/m.test(options.apksigner)) problems.push("apksigner does not verify the file's signature.");
  const signers = /^Number of signers: (\d+)$/m.exec(options.apksigner)?.[1];
  if (signers !== "1") problems.push(`The file has ${signers ?? "no count of"} signers, not one.`);
  // Build-tools 36 and later print "V2 Signer: certificate SHA-256 digest" per signature scheme; older ones print
  // "Signer #1 certificate SHA-256 digest". One certificate signing under several schemes is still one certificate.
  const certificates = [
    ...new Set(
      [
        ...options.apksigner.matchAll(
          /^(?:Signer #\d+|V\d(?:\.\d)? Signer:) certificate SHA-256 digest: ([0-9a-f]{64})$/gm,
        ),
      ].map((match) => match[1]),
    ),
  ];
  if (certificates.length !== 1 || certificates[0] !== options.keystoreCertificate) {
    problems.push(
      `The file is signed with certificate ${certificates.join(", ") || "none"}, not android/app/debug.keystore's ${options.keystoreCertificate}.`,
    );
  }
  if (!options.mapping || options.mapping.size === 0) {
    problems.push("The build kept no R8 mapping, so R8 did not shrink the file.");
  }
  return problems;
}

function androidBuildTool(sdk: string, tool: string): string {
  const folders = readdirSync(join(sdk, "build-tools")).sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );
  const newest = folders.at(-1);
  if (!newest) throw new Error(`${sdk} holds no build-tools.`);
  return join(sdk, "build-tools", newest, tool);
}

/** Runs the Android SDK's tools and the JDK's keytool on a built file; empty when it can join a release. */
export function checkAndroidApk(options: {
  apk: string;
  version: string;
  keystore: string;
  mapping: string;
  sdk: string;
}): string[] {
  const run = (file: string, args: string[]) =>
    execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const keytool = run("keytool", [
    "-list",
    "-v",
    "-keystore",
    options.keystore,
    "-storepass",
    "android",
    "-alias",
    "androiddebugkey",
  ]);
  const fingerprint = /^\s*SHA256: ([0-9A-F:]{95})$/m.exec(keytool)?.[1];
  if (!fingerprint) throw new Error("keytool printed no SHA-256 for the debug key's certificate.");
  return androidApkProblems({
    version: options.version,
    badging: run(androidBuildTool(options.sdk, "aapt2"), ["dump", "badging", options.apk]),
    apksigner: run(androidBuildTool(options.sdk, "apksigner"), ["verify", "-v", "--print-certs", options.apk]),
    keystoreCertificate: fingerprint.replaceAll(":", "").toLowerCase(),
    mapping: existsSync(options.mapping) ? { size: statSync(options.mapping).size } : null,
  });
}

export function buildForkFeed(options: {
  version: string;
  sourceCommit: string;
  releaseSource: ReleaseSourceConfig;
  deb: { name: string; sha256: string };
  appImage: { name: string; sha256: string };
  windowsExe: { name: string; sha256: string };
  windowsZip: { name: string; sha256: string };
}) {
  const { version, sourceCommit, releaseSource, deb, appImage, windowsExe, windowsZip } = options;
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
              appimage: { url: `${prefix}${appImage.name}`, sha256: appImage.sha256 },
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
  appImagePath: string;
  windowsExePath: string;
  windowsZipPath: string;
  androidApkPath: string;
  outDir: string;
  releaseSourcePath?: string;
  forkCommits?: string[];
  buildRun: BuildRun;
  windowsChecks: WindowsChecks;
}): ForkReleaseManifest {
  validateForkVersion(options.version);
  const buildRun = checkBuildRun(options.buildRun);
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
  const built = builtAssetNames(options.version);

  const checkInput = (filePath: string, builtName: string, expectedName: string) => {
    const resolved = resolve(filePath);
    if (!existsSync(resolved) || !lstatSync(resolved).isFile()) {
      throw new Error(`Missing release artifact: ${filePath}`);
    }
    if (basename(resolved) !== builtName && basename(resolved) !== expectedName) {
      throw new Error(`Expected artifact named ${builtName}, got ${basename(resolved)}`);
    }
    return {
      path: resolved,
      name: expectedName,
      sha256: sha256File(resolved),
      size: statSync(resolved).size,
    };
  };

  const deb = checkInput(options.debPath, built.deb, names.deb);
  const appImage = checkInput(options.appImagePath, built.appImage, names.appImage);
  const windowsExe = checkInput(options.windowsExePath, built.windowsExe, names.windowsExe);
  const windowsZip = checkInput(options.windowsZipPath, built.windowsZip, names.windowsZip);
  const androidApk = checkInput(options.androidApkPath, names.androidApk, names.androidApk);

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const feed = buildForkFeed({
    version: options.version,
    sourceCommit: options.sourceCommit,
    releaseSource,
    deb,
    appImage,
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
    for (const asset of [deb, appImage, windowsExe, windowsZip]) {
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
  copyFileSync(appImage.path, join(outDir, names.appImage));
  copyFileSync(windowsExe.path, join(outDir, names.windowsExe));
  copyFileSync(windowsZip.path, join(outDir, names.windowsZip));
  copyFileSync(androidApk.path, join(outDir, names.androidApk));
  writeFileSync(join(outDir, names.buildsFeed), feedJson);

  const baseFiles = [
    names.deb,
    names.appImage,
    names.windowsExe,
    names.windowsZip,
    names.androidApk,
    names.buildsFeed,
    names.downloadsArchive,
  ].sort();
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
    buildRun,
    windowsChecks: checkWindowsChecks(options.windowsChecks),
    files: manifestFiles,
  };
  writeFileSync(join(outDir, names.manifest), `${JSON.stringify(manifest, null, 2)}\n`);

  const allSumFiles = [...baseFiles, names.manifest].sort();
  const sumsText = `${allSumFiles.map((name) => `${sha256File(join(outDir, name))}  ${name}`).join("\n")}\n`;
  writeFileSync(join(outDir, names.sums), sumsText);

  return manifest;
}

/** SHA256SUMS as a map from file name to its hex digest. */
function readSums(sumsPath: string): Map<string, string> {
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
  return byName;
}

function checkBuildRun(value: unknown): BuildRun {
  const run = value as { id?: unknown; attempt?: unknown } | null | undefined;
  const id = run?.id;
  const attempt = run?.attempt;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof attempt !== "number" ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  ) {
    throw new Error(
      `Invalid build run ${JSON.stringify(value)}: expected a positive run id and attempt.`,
    );
  }
  return { id, attempt };
}

export function verifyForkBundle(options: {
  dir: string;
  version: string;
  sourceCommit: string;
}): { verifiedFiles: number; version: string } {
  validateForkVersion(options.version);
  const dir = resolve(options.dir);
  const names = assetNamesIn(options.version, dir);
  const sumsPath = join(dir, names.sums);
  if (!existsSync(sumsPath)) {
    throw new Error(`Missing ${names.sums} in ${dir}`);
  }
  const byName = readSums(sumsPath);
  const required = [
    names.deb,
    names.appImage,
    names.windowsExe,
    names.windowsZip,
    names.androidApk,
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
          linux?: {
            x64?: {
              deb?: { url?: string; sha256?: string };
              appimage?: { url?: string; sha256?: string };
            };
          };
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
  const appImageEntry = alpha.systems?.linux?.x64?.appimage;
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
    !appImageEntry?.sha256 ||
    !SHA256_RE.test(appImageEntry.sha256) ||
    appImageEntry.sha256 !== byName.get(names.appImage)
  ) {
    throw new Error("infinitary-builds.json linux.x64.appimage sha256 does not match SHA256SUMS.");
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
      throw new Error(
        "downloads archive feeds/infinitary-builds.json does not match top-level feed.",
      );
    }
    for (const name of [names.deb, names.appImage, names.windowsExe, names.windowsZip]) {
      const packedAsset = join(unpackDir, "releases", `v${options.version}`, name);
      if (!existsSync(packedAsset) || sha256File(packedAsset) !== byName.get(name)) {
        throw new Error(
          `downloads archive releases/v${options.version}/${name} is missing or mismatched.`,
        );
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

// The publish mode (`docs/alpha.md`, "Fork releases"). It reads only GitHub's
// own answers, which the publish job saves to files: the release list, the
// draft's files, and the build run with its jobs.

export const FORK_RELEASE_WORKFLOW_PATH = ".github/workflows/fork-release.yml";

/**
 * The jobs every build run must have passed before its draft publishes, by the
 * names GitHub lists them under: the checks `assemble` needed, and the
 * assembly itself. A job outside the fresh Windows 11 checks that GitHub lists
 * as skipped never covers a publish either.
 */
export const FORK_RELEASE_REQUIRED_JOBS: ReadonlyArray<{ check: string; job: string }> = [
  { check: "the release inputs", job: "Manual request · Resolve fork release inputs" },
  { check: "the release notes catalog", job: "Manual request · Build fork release notes catalog" },
  {
    check: "the Windows installer build",
    job: "Manual request · Windows installer / Manual request · Build the Windows installer",
  },
  {
    check: "the Linux x64 package build",
    job: "Manual request · Linux packages / Manual request · Build Linux packages",
  },
  {
    check: "the Linux ARM64 package build",
    job: "Manual request · Linux packages / Manual request · Build Linux packages (ARM64)",
  },
  // Each install test the Linux packages workflow runs; a test missing from the build's
  // jobs is as much a refusal as a failed one.
  { check: "the Linux test Install and run package (ARM64; Fedora; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Fedora; latest image)" },
  { check: "the Linux test Install and run AppImage (ARM64; Fedora; latest image)", job: "Manual request · Linux packages / Manual request · Install and run AppImage (ARM64; Fedora; latest image)" },
  { check: "the Linux test Install and run package (ARM64; Nix on Ubuntu 24.04)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Nix on Ubuntu 24.04)" },
  { check: "the Linux test Install and run package (ARM64; Ubuntu 24.04 host)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Ubuntu 24.04 host)" },
  { check: "the Linux test Install and run package (ARM64; Arch; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Arch; latest image)" },
  { check: "the Linux test Install and run package (ARM64; Ubuntu 26.04 container)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Ubuntu 26.04 container)" },
  { check: "the Linux test Install and run package (ARM64; openSUSE Tumbleweed; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; openSUSE Tumbleweed; latest image)" },
  { check: "the Linux test Install and run package (ARM64; Ubuntu 24.04 container)", job: "Manual request · Linux packages / Manual request · Install and run package (ARM64; Ubuntu 24.04 container)" },
  { check: "the Linux test Install and run package (Ubuntu 24.04 container)", job: "Manual request · Linux packages / Manual request · Install and run package (Ubuntu 24.04 container)" },
  { check: "the Linux test Install and run package (openSUSE Tumbleweed; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (openSUSE Tumbleweed; latest image)" },
  { check: "the Linux test Install and run package (Ubuntu 24.04 host)", job: "Manual request · Linux packages / Manual request · Install and run package (Ubuntu 24.04 host)" },
  { check: "the Linux test Install and run package (Arch; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (Arch; latest image)" },
  { check: "the Linux test Install and run package (Ubuntu 26.04 host)", job: "Manual request · Linux packages / Manual request · Install and run package (Ubuntu 26.04 host)" },
  { check: "the Linux test Install and run package (Ubuntu 26.04 container)", job: "Manual request · Linux packages / Manual request · Install and run package (Ubuntu 26.04 container)" },
  { check: "the Linux test Install and run AppImage (Fedora; latest image)", job: "Manual request · Linux packages / Manual request · Install and run AppImage (Fedora; latest image)" },
  { check: "the Linux test Install and run package (Nix on Ubuntu 24.04)", job: "Manual request · Linux packages / Manual request · Install and run package (Nix on Ubuntu 24.04)" },
  { check: "the Linux test Install and run package (openSUSE Leap 16.0 container)", job: "Manual request · Linux packages / Manual request · Install and run package (openSUSE Leap 16.0 container)" },
  { check: "the Linux test Install and run package (Fedora; latest image)", job: "Manual request · Linux packages / Manual request · Install and run package (Fedora; latest image)" },
  { check: "the Android release build", job: "Manual request · Build and check the Android release app" },
  {
    check: "the Android update from the first file",
    job: "Manual request · Update the Android app from the first file (emulator)",
  },
  {
    check: "the Android build, JVM tests and pictures",
    job: "Manual request · Android checks / Manual request · Android build, JVM tests and pictures (Linux)",
  },
  {
    check: "the choice of Android journeys",
    job: "Manual request · Android checks / Manual request · Choose the Android journeys (Linux)",
  },
  { check: "the bundle's assembly", job: "Manual request · Assemble fork release bundle" },
];

/**
 * The fresh Windows 11 desktop checks. A build runs them only while the fork
 * registers a runner for them (`WINDOWS_CLEAN_RUNNER`). The manifest records
 * which path the build took: on the clean-runner path each of these must have
 * passed, and on the hosted-only path the fork chose none may have run. The
 * path never follows which of these jobs happened to run or skip.
 */
export const FORK_RELEASE_FRESH_WINDOWS_JOBS: ReadonlyArray<{ check: string; job: string }> = [
  {
    check: "the fresh Windows 11 install check",
    job: "Manual request · Windows installer / Manual request · Install and run the Windows app (fresh Windows 11)",
  },
  {
    check: "the fresh Windows 11 card overlay check",
    job: "Manual request · Windows installer / Manual request · Show the card overlay over a game (fresh Windows 11)",
  },
  {
    check: "the fresh Windows 11 update check on Alpha",
    job: "Manual request · Windows update check / Manual request · Update the Windows app on alpha (fresh Windows 11)",
  },
  {
    check: "the fresh Windows 11 update check on Stable",
    job: "Manual request · Windows update check / Manual request · Update the Windows app on stable (fresh Windows 11)",
  },
];

/**
 * The jobs a build lists as skipped by design: only a publish run starts the
 * publish job, and the update-check call starts only when the fork registers a
 * clean Windows 11 runner.
 */
export const FORK_RELEASE_NOT_STARTED_JOBS: readonly string[] = [
  "Manual request · Publish the checked draft release",
  "Manual request · Windows update check",
];

const FRESH_WINDOWS_MARK = "(fresh Windows 11";

/** The fields of GitHub's release answer the gate reads. */
export type ReleaseAnswer = {
  id: number;
  tag_name: string;
  target_commitish: string;
  draft: boolean;
  prerelease: boolean;
  assets: Array<{ id: number; name: string; size: number; state: string; digest: string | null }>;
};

/** The fields of GitHub's workflow run attempt answer the gate reads. */
export type RunAnswer = {
  id: number;
  path: string;
  event: string;
  head_branch: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  repository: { full_name: string };
};

export type JobAnswer = { name: string; status: string; conclusion: string | null };

/** One entry of GitHub's matching-refs answer. */
export type RefAnswer = { ref: string; object: { sha: string; type: string } };

/** The draft a publish verified: what it must still be when it publishes. */
export type ForkDraft = {
  id: number;
  tag: string;
  sourceCommit: string;
  assets: Array<{ id: number; name: string; size: number; digest: string }>;
};

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** The one draft prerelease saved for `version`, holding exactly the files a build attaches. */
export function findForkDraft(options: { releases: ReleaseAnswer[]; version: string }): ForkDraft {
  validateForkVersion(options.version);
  const tag = `v${options.version}`;
  const matches = options.releases.filter((release) => release.tag_name === tag);
  const release = matches[0];
  if (!release) {
    throw new Error(`The fork has no release for ${tag}; cut ${options.version} with build first.`);
  }
  if (matches.length > 1) {
    throw new Error(`The fork has ${matches.length} releases for ${tag}; keep only the build's draft.`);
  }
  if (!release.draft) {
    throw new Error(`The release for ${tag} is already published.`);
  }
  if (!release.prerelease) {
    throw new Error(`The draft for ${tag} is not a prerelease, as a build saves it.`);
  }
  if (!SHA40_RE.test(release.target_commitish)) {
    throw new Error(
      `The draft for ${tag} targets "${release.target_commitish}", not the full commit a build names.`,
    );
  }
  const held = release.assets.map((asset) => asset.name);
  const brandNames = expectedAssetNames(options.version);
  const expected = Object.values(
    !held.includes(brandNames.windowsExe) &&
      held.includes(expectedAssetNames(options.version, "previous").windowsExe)
      ? expectedAssetNames(options.version, "previous")
      : brandNames,
  );
  const missing = expected.filter((name) => !held.includes(name));
  const extra = held.filter((name) => !expected.includes(name));
  if (missing.length > 0 || extra.length > 0 || held.length !== expected.length) {
    throw new Error(
      `The draft for ${tag} does not hold exactly the files a build attaches${missing.length ? `; missing ${missing.join(", ")}` : ""}${extra.length ? `; extra ${extra.join(", ")}` : ""}.`,
    );
  }
  const assets = release.assets.map((asset) => {
    if (asset.state !== "uploaded" || !asset.digest || !DIGEST_RE.test(asset.digest)) {
      throw new Error(
        `The draft's ${asset.name} is ${asset.state} with digest ${asset.digest}; every file must be uploaded with a SHA-256 digest.`,
      );
    }
    return { id: asset.id, name: asset.name, size: asset.size, digest: asset.digest };
  });
  return { id: release.id, tag, sourceCommit: release.target_commitish, assets };
}

type DraftCheck = {
  dir: string;
  draft: ForkDraft;
  repository: string;
  version: string;
  commit?: string;
};

/**
 * Reads the build run a draft's manifest names, from only its small files:
 * SHA256SUMS and the manifest. GitHub's digest of each must match the bytes,
 * SHA256SUMS must list exactly the files a build checksums, and its line for
 * the manifest must match, so the build run is named by authenticated bytes
 * before the large files are read or unpacked.
 */
export function readForkDraftProvenance(options: DraftCheck): {
  sourceCommit: string;
  buildRun: BuildRun;
  windowsChecks: WindowsChecks;
} {
  const { draft, version } = options;
  const dir = resolve(options.dir);
  const names = assetNamesIn(version, dir);
  if (draft.tag !== `v${version}`) {
    throw new Error(`The draft is for ${draft.tag}, not v${version}.`);
  }
  if (options.commit && options.commit !== draft.sourceCommit) {
    throw new Error(
      `The draft for ${draft.tag} targets ${draft.sourceCommit}, not the requested ${options.commit}.`,
    );
  }
  const listed = (name: string) => draft.assets.find((asset) => asset.name === name)?.digest;
  const sumsPath = join(dir, names.sums);
  const manifestPath = join(dir, names.manifest);
  if (!existsSync(sumsPath) || !existsSync(manifestPath)) {
    throw new Error(`Missing ${names.sums} or ${names.manifest} in ${dir}`);
  }
  const sumsDigest = `sha256:${sha256File(sumsPath)}`;
  if (listed(names.sums) !== sumsDigest) {
    throw new Error(`GitHub lists ${names.sums} as ${listed(names.sums)}, but its bytes are ${sumsDigest}.`);
  }
  const sums = readSums(sumsPath);
  const expected = [
    names.deb,
    names.appImage,
    names.windowsExe,
    names.windowsZip,
    names.androidApk,
    names.buildsFeed,
    names.downloadsArchive,
    names.manifest,
  ];
  const unexpected = [...sums.keys()].filter((name) => !expected.includes(name));
  const absent = expected.filter((name) => !sums.has(name));
  if (unexpected.length > 0 || absent.length > 0) {
    throw new Error(
      `${names.sums} must list exactly the files a build checksums${absent.length ? `; missing ${absent.join(", ")}` : ""}${unexpected.length ? `; extra ${unexpected.join(", ")}` : ""}.`,
    );
  }
  const manifestDigest = sha256File(manifestPath);
  if (sums.get(names.manifest) !== manifestDigest || listed(names.manifest) !== `sha256:${manifestDigest}`) {
    throw new Error(
      `${names.manifest} does not match its ${names.sums} line or the digest GitHub lists for it.`,
    );
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<
    Record<keyof ForkReleaseManifest, unknown>
  >;
  if (manifest.version !== version || manifest.tag !== draft.tag) {
    throw new Error(
      `The draft's manifest names ${String(manifest.tag)} (${String(manifest.version)}), not ${draft.tag}.`,
    );
  }
  if (manifest.repository !== options.repository) {
    throw new Error(
      `The draft's manifest names ${String(manifest.repository)}, not ${options.repository}.`,
    );
  }
  if (manifest.sourceCommit !== draft.sourceCommit) {
    throw new Error(
      `The draft's manifest names source commit ${String(manifest.sourceCommit)}, but the draft targets ${draft.sourceCommit}.`,
    );
  }
  if (manifest.buildRun === undefined) {
    throw new Error(
      `The draft for ${draft.tag} names no build run, so the checks its files passed cannot be read: a build saved it before the publish mode existed. Delete the draft and cut ${version} again with build.`,
    );
  }
  if (manifest.windowsChecks === undefined) {
    throw new Error(
      `The draft for ${draft.tag} does not say which Windows checks its build ran. Delete the draft and cut ${version} again with build.`,
    );
  }
  return {
    sourceCommit: draft.sourceCommit,
    buildRun: checkBuildRun(manifest.buildRun),
    windowsChecks: checkWindowsChecks(manifest.windowsChecks),
  };
}

/**
 * Checks the draft's downloaded files as the build checked its bundle, binds
 * GitHub's digest of each file to them, and returns the build run the
 * verified manifest names. The small files are authenticated first.
 */
export function verifyForkDraft(options: DraftCheck): ReturnType<typeof readForkDraftProvenance> {
  const { draft, version } = options;
  const dir = resolve(options.dir);
  const names = assetNamesIn(version, dir);
  const provenance = readForkDraftProvenance(options);
  verifyForkBundle({ dir, version, sourceCommit: draft.sourceCommit });

  // The digests compared again just before publishing are then the digests
  // of exactly these verified bytes.
  const sums = readSums(join(dir, names.sums));
  for (const asset of draft.assets) {
    const verified =
      asset.name === names.sums ? sha256File(join(dir, names.sums)) : sums.get(asset.name);
    if (asset.digest !== `sha256:${verified}`) {
      throw new Error(
        `GitHub lists ${asset.name} as ${asset.digest}, but its verified bytes are sha256:${verified}.`,
      );
    }
  }
  return provenance;
}

/**
 * What keeps a build run from covering a publish of its draft: that attempt
 * must be a dispatched fork-release.yml run in this repository that passed,
 * with no job failed, every required job passed, and the SHA256SUMS it kept
 * byte for byte the draft's. Empty when it covers it.
 */
export function forkBuildChecksProblems(options: {
  run: RunAnswer;
  jobs: JobAnswer[];
  repository: string;
  buildRun: BuildRun;
  windowsChecks: WindowsChecks;
  defaultBranch: string;
  draftSums: string;
  keptSums: string | null;
}): string[] {
  const { run, jobs, buildRun } = options;
  const label = `Build run ${buildRun.id} attempt ${buildRun.attempt}`;
  const problems: string[] = [];
  if (run.id !== buildRun.id || run.run_attempt !== buildRun.attempt) {
    problems.push(
      `GitHub answered run ${run.id} attempt ${run.run_attempt}, not run ${buildRun.id} attempt ${buildRun.attempt}.`,
    );
  }
  if (run.repository?.full_name !== options.repository) {
    problems.push(`${label} belongs to ${run.repository?.full_name}, not ${options.repository}.`);
  }
  if (run.path !== FORK_RELEASE_WORKFLOW_PATH || run.event !== "workflow_dispatch") {
    problems.push(
      `${label} is a ${run.event} run of ${run.path}, not a dispatched run of ${FORK_RELEASE_WORKFLOW_PATH}.`,
    );
  }
  // Only a merged workflow revision's build is reviewed code; a branch's is not.
  if (run.head_branch !== options.defaultBranch) {
    problems.push(
      `${label} ran the workflow from ${run.head_branch}, not the default branch ${options.defaultBranch}.`,
    );
  }
  if (run.status !== "completed") {
    problems.push(`${label} is still ${run.status}.`);
  } else if (run.conclusion !== "success") {
    problems.push(`${label} ended ${run.conclusion}.`);
  }
  const fresh = jobs.filter((job) => job.name.includes(FRESH_WINDOWS_MARK));
  for (const job of jobs) {
    if (job.status !== "completed") {
      problems.push(`${job.name} is still ${job.status}.`);
    } else if (job.conclusion === "skipped" && !fresh.includes(job) && !FORK_RELEASE_NOT_STARTED_JOBS.includes(job.name)) {
      problems.push(`${job.name} was skipped, so its check never ran.`);
    } else if (job.conclusion !== "success" && job.conclusion !== "skipped") {
      problems.push(`${job.name} ended ${job.conclusion}.`);
    }
  }
  const needed = [...FORK_RELEASE_REQUIRED_JOBS];
  if (options.windowsChecks === "fresh") {
    needed.push(...FORK_RELEASE_FRESH_WINDOWS_JOBS);
  } else {
    for (const job of fresh.filter((job) => job.conclusion !== "skipped")) {
      problems.push(`${job.name} ran, but the build's manifest says it took the hosted-only path.`);
    }
    // A reading that lists none of them may be cut short; hosted-only shows them skipped.
    if (fresh.length === 0) {
      problems.push(
        `${label} lists no skipped fresh Windows 11 job, so a hosted-only build cannot be told from an incomplete reading.`,
      );
    }
  }
  for (const required of needed) {
    const ran = jobs.filter((job) => job.name === required.job);
    if (ran.length === 0) {
      problems.push(`${label} never ran ${required.check} ("${required.job}").`);
    } else if (!ran.every((job) => job.status === "completed" && job.conclusion === "success")) {
      problems.push(`${label} did not pass ${required.check} ("${required.job}").`);
    }
  }
  if (options.keptSums === null) {
    problems.push(
      `${label} kept no SHA256SUMS (its fork-release-sums artifact is missing or expired), so the draft cannot be matched to it.`,
    );
  } else if (options.keptSums !== options.draftSums) {
    problems.push(
      `The draft's SHA256SUMS differs from the one ${label.toLowerCase()} kept, so its files are not the ones that run checked.`,
    );
  }
  return problems;
}

/**
 * What keeps `release` from being the verified draft in the state a publish
 * expects: before publishing, still a draft with the same files and no tag
 * yet (GitHub attaches a published release to a tag that already exists,
 * wherever it points); after, published with the same files and GitHub's new
 * tag at the source commit.
 */
export function forkReleaseStateProblems(options: {
  draft: ForkDraft;
  release: ReleaseAnswer;
  refs: RefAnswer[];
  published: boolean;
}): string[] {
  const { draft, release, published } = options;
  const problems: string[] = [];
  if (release.id !== draft.id || release.tag_name !== draft.tag) {
    problems.push(
      `GitHub answered release ${release.id} (${release.tag_name}), not ${draft.id} (${draft.tag}).`,
    );
  }
  // Once published, the tag GitHub made is what holds the commit.
  if (!published && release.target_commitish !== draft.sourceCommit) {
    problems.push(`The release now targets ${release.target_commitish}, not ${draft.sourceCommit}.`);
  }
  if (release.draft === published) {
    problems.push(`The release for ${draft.tag} is ${release.draft ? "still a draft" : "already published"}.`);
  }
  if (!release.prerelease) {
    problems.push(`The release for ${draft.tag} is no longer a prerelease.`);
  }
  const key = (asset: { id: number; name: string; size: number; digest: string | null }) =>
    `${asset.id} ${asset.name} ${asset.size} ${asset.digest}`;
  const verified = draft.assets.map(key).sort();
  const now = release.assets.map(key).sort();
  if (JSON.stringify(verified) !== JSON.stringify(now)) {
    problems.push(`The release's files changed since they were verified: ${now.join(", ")}.`);
  }
  const tag = options.refs.find((ref) => ref.ref === `refs/tags/${draft.tag}`);
  if (!published && tag) {
    problems.push(
      `Tag ${draft.tag} already exists at ${tag.object.sha}; publishing would attach the release to it.`,
    );
  }
  if (published && (tag?.object.type !== "commit" || tag.object.sha !== draft.sourceCommit)) {
    problems.push(
      `Tag ${draft.tag} is ${tag ? `a ${tag.object.type} at ${tag.object.sha}` : "missing"}, not the source commit ${draft.sourceCommit}.`,
    );
  }
  return problems;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** The objects `gh api --paginate --jq '.[]'` writes, one per line. */
function readJsonLines<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "brand-env") {
    // Shell assignments for a workflow step: the name setting, quoted.
    process.stdout.write(
      `BRAND_NAME='${BRAND_NAME}'\nBRAND_FILE_STEM='${BRAND_FILE_STEM}'\n`,
    );
    return;
  }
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
        appimage: { type: "string" },
        "windows-exe": { type: "string" },
        "windows-zip": { type: "string" },
        "android-apk": { type: "string" },
        out: { type: "string" },
        "release-source": { type: "string" },
        "fork-commits-file": { type: "string" },
        "build-run-id": { type: "string" },
        "build-run-attempt": { type: "string" },
        "windows-checks": { type: "string" },
      },
    });
    const required = [
      "version",
      "source-commit",
      "rollback-version",
      "rollback-tag",
      "rollback-commit",
      "deb",
      "appimage",
      "windows-exe",
      "windows-zip",
      "android-apk",
      "out",
      "build-run-id",
      "build-run-attempt",
      "windows-checks",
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
      appImagePath: values.appimage!,
      windowsExePath: values["windows-exe"]!,
      windowsZipPath: values["windows-zip"]!,
      androidApkPath: values["android-apk"]!,
      outDir: values.out!,
      releaseSourcePath: values["release-source"],
      forkCommits,
      buildRun: {
        id: Number(values["build-run-id"]),
        attempt: Number(values["build-run-attempt"]),
      },
      windowsChecks: checkWindowsChecks(values["windows-checks"]),
    });
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }

  if (command === "android-version-code") {
    const { values } = parseArgs({ args: rest, options: { version: { type: "string" } } });
    if (!values.version) throw new Error("android-version-code requires --version");
    process.stdout.write(`${androidVersionCode(values.version)}\n`);
    return;
  }

  if (command === "check-android") {
    const { values } = parseArgs({
      args: rest,
      options: {
        apk: { type: "string" },
        version: { type: "string" },
        keystore: { type: "string" },
        mapping: { type: "string" },
        sdk: { type: "string" },
      },
    });
    const sdk = values.sdk || process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
    if (!values.apk || !values.version || !values.keystore || !values.mapping || !sdk) {
      throw new Error("check-android requires --apk, --version, --keystore, --mapping and --sdk (or ANDROID_HOME)");
    }
    const problems = checkAndroidApk({
      apk: values.apk,
      version: values.version,
      keystore: values.keystore,
      mapping: values.mapping,
      sdk,
    });
    if (problems.length > 0) throw new Error(`The Android file cannot join the release:\n- ${problems.join("\n- ")}`);
    process.stdout.write(
      `The Android file is ${values.version} (version code ${androidVersionCode(values.version)}), not debuggable, signed with the debug key's certificate and shrunk by R8.\n`,
    );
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

  if (command === "find-draft") {
    const { values } = parseArgs({
      args: rest,
      options: { releases: { type: "string" }, version: { type: "string" } },
    });
    if (!values.releases || !values.version) {
      throw new Error("find-draft requires --releases and --version");
    }
    const draft = findForkDraft({
      releases: readJsonLines<ReleaseAnswer>(values.releases),
      version: values.version,
    });
    process.stdout.write(`${JSON.stringify(draft, null, 2)}\n`);
    return;
  }

  if (command === "read-provenance" || command === "verify-draft") {
    const { values } = parseArgs({
      args: rest,
      options: {
        draft: { type: "string" },
        dir: { type: "string" },
        repository: { type: "string" },
        version: { type: "string" },
        commit: { type: "string" },
      },
    });
    if (!values.draft || !values.dir || !values.repository || !values.version) {
      throw new Error(`${command} requires --draft, --dir, --repository, and --version`);
    }
    const verified = (command === "verify-draft" ? verifyForkDraft : readForkDraftProvenance)({
      draft: readJson<ForkDraft>(values.draft),
      dir: values.dir,
      repository: values.repository,
      version: values.version,
      commit: values.commit || undefined,
    });
    process.stdout.write(`${JSON.stringify(verified, null, 2)}\n`);
    return;
  }

  if (command === "verify-checks") {
    const { values } = parseArgs({
      args: rest,
      options: {
        run: { type: "string" },
        jobs: { type: "string" },
        repository: { type: "string" },
        "build-run-id": { type: "string" },
        "build-run-attempt": { type: "string" },
        "default-branch": { type: "string" },
        "windows-checks": { type: "string" },
        "draft-sums": { type: "string" },
        "kept-sums": { type: "string" },
      },
    });
    for (const key of [
      "run",
      "jobs",
      "repository",
      "build-run-id",
      "build-run-attempt",
      "default-branch",
      "windows-checks",
      "draft-sums",
      "kept-sums",
    ] as const) {
      if (!values[key]) throw new Error(`verify-checks requires --${key}`);
    }
    const keptSums = values["kept-sums"]!;
    const problems = forkBuildChecksProblems({
      run: readJson<RunAnswer>(values.run!),
      jobs: readJsonLines<JobAnswer>(values.jobs!),
      repository: values.repository!,
      buildRun: checkBuildRun({
        id: Number(values["build-run-id"]),
        attempt: Number(values["build-run-attempt"]),
      }),
      defaultBranch: values["default-branch"]!,
      windowsChecks: checkWindowsChecks(values["windows-checks"]),
      draftSums: readFileSync(values["draft-sums"]!, "utf8"),
      keptSums: existsSync(keptSums) ? readFileSync(keptSums, "utf8") : null,
    });
    if (problems.length > 0) {
      throw new Error(
        `The draft cannot publish until its build passed every required check:\n- ${problems.join("\n- ")}\nDelete the draft and cut the version again with build from the default branch, then publish.`,
      );
    }
    process.stdout.write(
      `Build run ${values["build-run-id"]} attempt ${values["build-run-attempt"]} passed every required check: ${FORK_RELEASE_REQUIRED_JOBS.map((job) => job.check).join(", ")}, and the fresh Windows 11 checks when its manifest says it ran them.\n`,
    );
    return;
  }

  if (command === "check-release") {
    const { values } = parseArgs({
      args: rest,
      options: {
        draft: { type: "string" },
        release: { type: "string" },
        refs: { type: "string" },
        state: { type: "string" },
      },
    });
    if (
      !values.draft ||
      !values.release ||
      !values.refs ||
      (values.state !== "draft" && values.state !== "published")
    ) {
      throw new Error("check-release requires --draft, --release, --refs, and --state draft|published");
    }
    const problems = forkReleaseStateProblems({
      draft: readJson<ForkDraft>(values.draft),
      release: readJson<ReleaseAnswer>(values.release),
      refs: readJson<RefAnswer[]>(values.refs),
      published: values.state === "published",
    });
    if (problems.length > 0) {
      throw new Error(`The release is not as verified:\n- ${problems.join("\n- ")}`);
    }
    process.stdout.write(`The release is ${values.state} with the verified files.\n`);
    return;
  }

  throw new Error(
    `Unknown command "${command ?? ""}". Expected resolve, assemble, android-version-code, check-android, verify-bundle, find-draft, read-provenance, verify-draft, verify-checks, or check-release.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
