import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANDROID_PACKAGE,
  androidApkProblems,
  androidVersionCode,
  assembleForkBundle,
  expectedAssetNames,
  FORK_RELEASE_FRESH_WINDOWS_JOBS,
  FORK_RELEASE_NOT_STARTED_JOBS,
  FORK_RELEASE_REQUIRED_JOBS,
  type ForkDraft,
  findForkDraft,
  forkBuildChecksProblems,
  forkReleaseStateProblems,
  isSavedDataSchemaPath,
  type JobAnswer,
  type ReleaseAnswer,
  type RunAnswer,
  readForkDraftProvenance,
  resolveForkRelease,
  validateForkReleaseSource,
  validateForkVersion,
  verifyForkBundle,
  verifyForkDraft,
} from "../scripts/fork-release.ts";
import { checkJourneys } from "../scripts/windows-journeys.ts";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { buildsFileSchema, channelBuildsProblem } from "../src/core/update/releaseBuilds";
import { PUBLIC_RELEASE_NAMES, releaseSource } from "../src/core/update/releaseSource";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { brandAssetNames, previousAssetNames } from "../src/shared/brand";
import {
  jobStarts,
  loadYamlFile,
  read,
  workflowString,
  workflowValue,
} from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// Fork release workflow and helper contracts (`docs/alpha.md`, "Fork releases").

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fork Release Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Fork Release Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function initFixtureRepo(options?: {
  upstreamReleaseSource?: boolean;
  addMigration?: boolean;
  bumpFormatRevision?: boolean;
  omitTooling?: boolean;
}) {
  const dir = scratchDir("fork-release-repo-");
  git(dir, ["init", "-b", "main"]);
  mkdirSync(join(dir, "packaging"), { recursive: true });
  mkdirSync(join(dir, "src/core/storage"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(
    join(dir, "packaging/release-source.json"),
    JSON.stringify({
      repository: "infinitary-labs/infinitary-apps",
      downloadBase: "https://downloads.getinfinitary.com/",
      releasePage: "https://getinfinitary.com/alpha-downloads/",
    }),
  );
  writeFileSync(join(dir, "src/core/storage/migrations.ts"), "export const MIGRATIONS = [1];\n");
  writeFileSync(
    join(dir, "src/core/storage/savedDataCompatibility.ts"),
    "export const PERSISTED_FORMAT_REVISION = 1;\n",
  );
  writeFileSync(join(dir, "src/core/storage/taskEventStore.ts"), "export const v = 1;\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: upstream base"]);
  git(dir, ["tag", "v0.8.19-alpha.190"]);

  if (!options?.upstreamReleaseSource) {
    writeFileSync(
      join(dir, "packaging/release-source.json"),
      JSON.stringify({
        repository: "doitdigital0495/infinitary-apps",
        downloadBase: "https://infinitary-vm.tail1dbb2d.ts.net/",
        releasePage: "https://github.com/doitdigital0495/infinitary-apps/releases",
      }),
    );
  }
  if (!options?.omitTooling) {
    writeFileSync(join(dir, "scripts/fork-release.ts"), "export {};\n");
  }
  writeFileSync(join(dir, "src/core/storage/taskEventStore.ts"), "export const v = 2;\n");
  if (options?.addMigration) {
    writeFileSync(
      join(dir, "src/core/storage/migrations.ts"),
      "export const MIGRATIONS = [1, 2];\n",
    );
  }
  if (options?.bumpFormatRevision) {
    writeFileSync(
      join(dir, "src/core/storage/savedDataCompatibility.ts"),
      "export const PERSISTED_FORMAT_REVISION = 2;\n",
    );
  }
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "fix(updates): point fork at its own release source"]);
  const head = git(dir, ["rev-parse", "HEAD"]);
  return { dir, head };
}

describe("fork-release.yml workflow contract", () => {
  type Step = { uses?: string; with?: Record<string, unknown>; run?: string };
  type Job = {
    if?: string;
    "runs-on"?: string;
    uses?: string;
    with?: Record<string, unknown>;
    permissions?: Record<string, string>;
    needs?: string[];
    steps?: Step[];
  };
  const workflow = loadYamlFile(".github/workflows/fork-release.yml") as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };

  it("is dispatch-only, calls linux-packages.yml hosted, calls windows.yml for the installer, and runs its own jobs on ubuntu-24.04", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
    expect(workflow.jobs.resolve?.["runs-on"]).toBe("ubuntu-24.04");
    expect(workflow.jobs.notes?.["runs-on"]).toBe("ubuntu-24.04");
    expect(workflow.jobs.assemble?.["runs-on"]).toBe("ubuntu-24.04");
    expect(workflow.jobs.assemble?.permissions).toEqual({ contents: "write" });
    expect(workflow.jobs.linux?.uses).toBe("./.github/workflows/linux-packages.yml");
    expect(workflow.jobs.linux?.with?.hosted).toBe(true);
    expect(workflow.jobs.windows?.uses).toBe("./.github/workflows/windows.yml");
    expect(workflow.jobs["windows-update"]?.uses).toBe("./.github/workflows/windows.yml");
    expect(workflow.jobs["windows-update"]?.with?.update_check).toBe(true);
    expect(workflow.jobs.assemble?.needs).toEqual(
      expect.arrayContaining(["windows", "windows-update"]),
    );
  });

  // The captain's choice on the Windows checks' review card: the fresh
  // Windows 11 desktop checks run only where the fork has registered a
  // machine for them (WINDOWS_CLEAN_RUNNER), as hosted Windows Server
  // cannot stand in for one. d:d-9jyc4g still holds for every other job.
  describe("its Windows checks, read as GitHub does", () => {
    const withVariable = (value: string) => ({ vars: { WINDOWS_CLEAN_RUNNER: value } });
    const startsWindowsUpdate = (value: string) =>
      Boolean(
        workflowValue(String(workflow.jobs["windows-update"]?.if ?? "true"), withVariable(value)),
      );
    const hostedCall = (value: string) =>
      Boolean(workflowValue(String(workflow.jobs.windows?.with?.hosted), withVariable(value)));
    const assembles = (results: Record<string, string>) =>
      Boolean(
        workflowValue(String(workflow.jobs.assemble?.if), {
          needs: Object.fromEntries(
            Object.entries(results).map(([job, result]) => [job, { result }]),
          ),
        }),
      );
    const passed = {
      resolve: "success",
      linux: "success",
      windows: "success",
      android: "success",
      "android-update": "success",
      "android-checks": "success",
    };

    it("skips the desktop checks while no runner is registered and runs them once one is", () => {
      expect(hostedCall("")).toBe(true);
      expect(startsWindowsUpdate("")).toBe(false);
      expect(hostedCall("shell-pc-win11")).toBe(false);
      expect(startsWindowsUpdate("shell-pc-win11")).toBe(true);
    });

    it("assembles after a skipped update check but never after a failed or missing check", () => {
      expect(assembles({ ...passed, "windows-update": "skipped" })).toBe(true);
      expect(assembles({ ...passed, "windows-update": "success" })).toBe(true);
      expect(assembles({ ...passed, "windows-update": "failure" })).toBe(false);
      expect(assembles({ ...passed, windows: "failure", "windows-update": "skipped" })).toBe(false);
      expect(assembles({ ...passed, linux: "failure", "windows-update": "success" })).toBe(false);
      // The Android release build and its checks gate the bundle as the Windows and Linux ones do.
      expect(assembles({ ...passed, android: "failure", "windows-update": "skipped" })).toBe(false);
      expect(
        assembles({ ...passed, "android-update": "failure", "windows-update": "skipped" }),
      ).toBe(false);
      expect(
        assembles({ ...passed, "android-checks": "failure", "windows-update": "skipped" }),
      ).toBe(false);
      expect(
        assembles({ ...passed, "android-checks": "skipped", "windows-update": "skipped" }),
      ).toBe(false);
    });
  });

  // d:d-9jyc4g: both Windows 11 checks run before assemble, so each call into
  // windows.yml must start its own build steps and its own check job, and the
  // two builds in one run must not share a concurrency group.
  describe("its two calls into windows.yml, read as GitHub does", () => {
    type WindowsStep = { name?: string; if?: string };
    const windows = loadYamlFile(".github/workflows/windows.yml") as {
      jobs: Record<string, { if?: string; concurrency?: { group: string }; steps?: WindowsStep[] }>;
    };
    const version = "0.8.19-alpha.9001";
    const calls = {
      windows: { hosted: false, update_check: false, version },
      "windows-update": { hosted: false, update_check: true, version: "" },
    };
    // A called workflow never takes the dispatch-only reuse step, so it has no outputs.
    const contexts = (inputs: Record<string, unknown>) => ({
      inputs,
      github: {
        event_name: "workflow_dispatch",
        workflow: "fork-release",
        run_id: "1",
        run_attempt: "1",
      },
      steps: { reuse: { outputs: {} }, catalog: { outcome: "success" } },
    });
    const ran = (call: keyof typeof calls, name: string): boolean => {
      const step = windows.jobs.build?.steps?.find((candidate) => candidate.name === name);
      expect(step, name).toBeDefined();
      return Boolean(workflowValue(step?.if ?? "true", contexts(calls[call])));
    };

    it("passes each call the inputs the simulation reads", () => {
      // The runner-enabled path: the variable that names the runner is set, so the call is not hosted.
      expect(
        workflowValue(String(workflow.jobs.windows?.with?.hosted), {
          vars: { WINDOWS_CLEAN_RUNNER: "shell-pc-win11" },
        }),
      ).toBe(false);
      expect(workflow.jobs["windows-update"]?.with?.version).toBeUndefined();
      expect(workflow.jobs["windows-update"]?.with?.update_check).toBe(true);
    });

    it("builds the installer, with its release notes, only for the install check", () => {
      for (const [name, installCheck] of [
        ["Build the installer", true],
        ["Fetch the verified release notes catalog", true],
        ["Place the release notes catalog", true],
        ["Verify the packaged release notes", true],
        ["Build the update check's test versions", false],
      ] as const) {
        expect(ran("windows", name), `windows: ${name}`).toBe(installCheck);
        expect(ran("windows-update", name), `windows-update: ${name}`).toBe(!installCheck);
      }
    });

    it("starts the install job for one call and the update job for the other", () => {
      const starts = (job: string, call: keyof typeof calls) =>
        Boolean(workflowValue(windows.jobs[job]?.if ?? "true", contexts(calls[call])));
      expect([starts("check", "windows"), starts("update", "windows")]).toEqual([true, false]);
      expect([starts("check", "windows-update"), starts("update", "windows-update")]).toEqual([
        false,
        true,
      ]);
    });

    it("gives the two builds in one run separate concurrency groups", () => {
      const group = (call: keyof typeof calls) =>
        workflowString(windows.jobs.build?.concurrency?.group ?? "", contexts(calls[call]));
      expect(group("windows")).toBe("batch-stop-1-1-windows-build");
      expect(group("windows-update")).toBe("batch-stop-1-1-windows-update-build");
    });
  });

  it("sets up Node 24 in every job that runs TypeScript scripts directly", () => {
    for (const id of ["resolve", "notes", "assemble"]) {
      const steps = workflow.jobs[id]?.steps ?? [];
      const setupNode = steps.find(
        (step) =>
          step.uses?.startsWith("actions/setup-node@") && step.with?.["node-version"] === 24,
      );
      expect(setupNode, `${id} sets up Node 24`).toBeDefined();
    }
  });
});

describe("fork release guards and rollback resolution", () => {
  it("accepts only strict SemVer fork alpha versions at or above alpha.9001", () => {
    expect(() => validateForkVersion("0.8.19-alpha.9001")).not.toThrow();
    expect(() => validateForkVersion("0.9.0-alpha.10000")).not.toThrow();
    expect(() => validateForkVersion("0.8.19-alpha.09001")).toThrow(/strict SemVer/);
    expect(() => validateForkVersion("0.8.19-alpha.190")).toThrow(/alpha\.9001/);
    expect(() => validateForkVersion("0.8.19")).toThrow(/strict SemVer/);
    expect(() => validateForkVersion("v0.8.19-alpha.9001")).toThrow(/strict SemVer/);
  });

  it("refuses upstream release-source.json configurations", () => {
    expect(() =>
      validateForkReleaseSource({
        repository: "infinitary-labs/infinitary-apps",
        downloadBase: "https://downloads.getinfinitary.com/",
        releasePage: "https://getinfinitary.com/alpha-downloads/",
      }),
    ).toThrow(/upstream/);
    expect(() =>
      validateForkReleaseSource({
        repository: "doitdigital0495/infinitary-apps",
        downloadBase: "https://downloads.getinfinitary.com/",
        releasePage: "https://github.com/doitdigital0495/infinitary-apps/releases",
      }),
    ).toThrow(/upstream downloadBase/);
  });

  it("identifies saved-data schema and format-revision files without flagging non-migration stores or tests", () => {
    expect(isSavedDataSchemaPath("src/core/storage/migrations.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/db.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/knowledgeStore.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/savedDataCompatibility.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/cardMigrations.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/taskEventStore.ts")).toBe(false);
    expect(isSavedDataSchemaPath("src/core/storage/taskMigrations.test.ts")).toBe(false);
  });

  it("resolves the upstream rollback target and fork-only commits on a clean fork checkout", () => {
    const { dir, head } = initFixtureRepo();
    const resolved = resolveForkRelease({
      repo: dir,
      version: "0.8.19-alpha.9001",
      commit: head,
    });
    expect(resolved.version).toBe("0.8.19-alpha.9001");
    expect(resolved.tag).toBe("v0.8.19-alpha.9001");
    expect(resolved.rollbackTag).toBe("v0.8.19-alpha.190");
    expect(resolved.rollbackVersion).toBe("0.8.19-alpha.190");
    expect(resolved.forkCommitCount).toBe(1);
    expect(resolved.forkCommits[0]).toContain("fix(updates): point fork at its own release source");
  });

  it("refuses fork-only saved-data migrations and persisted format-revision bumps", () => {
    const migrationFixture = initFixtureRepo({ addMigration: true });
    expect(() =>
      resolveForkRelease({
        repo: migrationFixture.dir,
        version: "0.8.19-alpha.9001",
        commit: migrationFixture.head,
      }),
    ).toThrow(/saved-data schema or migration files changed.*src\/core\/storage\/migrations\.ts/);

    const formatFixture = initFixtureRepo({ bumpFormatRevision: true });
    expect(() =>
      resolveForkRelease({
        repo: formatFixture.dir,
        version: "0.8.19-alpha.9001",
        commit: formatFixture.head,
      }),
    ).toThrow(
      /saved-data schema or migration files changed.*src\/core\/storage\/savedDataCompatibility\.ts/,
    );
  });

  it("refuses commits not on main, pre-tooling commits, existing tags, and upstream release-source", () => {
    const { dir, head } = initFixtureRepo();
    expect(() =>
      resolveForkRelease({
        repo: dir,
        version: "0.8.19-alpha.9001",
        commit: head,
        existingTags: "v0.8.19-alpha.9001",
      }),
    ).toThrow(/already exists on the fork/);

    git(dir, ["checkout", "-b", "side-branch"]);
    writeFileSync(join(dir, "extra.txt"), "side\n");
    git(dir, ["add", "extra.txt"]);
    git(dir, ["commit", "-m", "chore: side branch commit"]);
    const sideHead = git(dir, ["rev-parse", "HEAD"]);
    expect(() =>
      resolveForkRelease({
        repo: dir,
        version: "0.8.19-alpha.9001",
        commit: sideHead,
        mainRef: "refs/heads/main",
      }),
    ).toThrow(/not reachable from refs\/heads\/main/);

    const preTooling = initFixtureRepo({ omitTooling: true });
    expect(() =>
      resolveForkRelease({
        repo: preTooling.dir,
        version: "0.8.19-alpha.9001",
        commit: preTooling.head,
      }),
    ).toThrow(/predates scripts\/fork-release\.ts/);

    const upstreamFixture = initFixtureRepo({ upstreamReleaseSource: true });
    expect(() =>
      resolveForkRelease({
        repo: upstreamFixture.dir,
        version: "0.8.19-alpha.9001",
        commit: upstreamFixture.head,
      }),
    ).toThrow(/upstream/);
  });
});

describe("fork release bundle assembly and update-checker integration", () => {
  it("assembles a verified downloads archive and feed accepted by updateChecker and PublishedBuilds", async () => {
    const work = scratchDir("fork-bundle-");
    const inputs = join(work, "inputs");
    const out = join(work, "out");
    mkdirSync(inputs, { recursive: true });

    const version = "0.8.19-alpha.9001";
    const sourceCommit = "da97bf089ff8bb442ff793005fba25d3667cb1ee";
    const rollbackCommit = "6fbe74cf75eea8a6983fefc5abea1c474293f5a7";
    const names = expectedAssetNames(version);

    const debPath = join(inputs, names.deb);
    const exePath = join(inputs, names.windowsExe);
    const zipPath = join(inputs, names.windowsZip);
    writeFileSync(debPath, "synthetic-deb-payload-for-checksum-test");
    const appImagePath = join(inputs, names.appImage);
    writeFileSync(appImagePath, "synthetic-appimage-payload-for-checksum-test");
    writeFileSync(exePath, "synthetic-nsis-payload-for-checksum-test");
    writeFileSync(zipPath, "synthetic-zip-payload-for-checksum-test");
    const apkPath = join(inputs, names.androidApk);
    writeFileSync(apkPath, "synthetic-apk-payload-for-checksum-test");

    const manifest = assembleForkBundle({
      version,
      sourceCommit,
      rollbackVersion: "0.8.19-alpha.190",
      rollbackTag: "v0.8.19-alpha.190",
      rollbackCommit,
      debPath,
      appImagePath,
      windowsExePath: exePath,
      windowsZipPath: zipPath,
      androidApkPath: apkPath,
      outDir: out,
      forkCommits: [`${sourceCommit} fix(updates): keep fork builds on their release source`],
      buildRun: { id: 50304474747, attempt: 1 },
      windowsChecks: "hosted",
    });
    expect(manifest.version).toBe(version);
    expect(manifest.rollbackTarget.version).toBe("0.8.19-alpha.190");

    const verified = verifyForkBundle({ dir: out, version, sourceCommit });
    expect(verified).toEqual({ verifiedFiles: 8, version });
    // The app's file travels beside the archive: in SHA256SUMS and the manifest, never in the downloads tree.
    expect(manifest.files.map((file) => file.name)).toContain(names.androidApk);
    expect(readFileSync(join(out, names.sums), "utf8")).toContain(
      `${sha256(readFileSync(apkPath))}  ${names.androidApk}\n`,
    );
    const listing = execFileSync("tar", ["-tzf", join(out, names.downloadsArchive)], {
      encoding: "utf8",
    });
    expect(listing).not.toContain("android");
    for (const name of [names.appImage, `${names.appImage}.sha256`])
      expect(listing.split("\n")).toContain(`releases/v${version}/${name}`);

    // Validate generated infinitary-builds.json against the app's own schema and updateChecker.
    const feed = buildsFileSchema.parse(
      JSON.parse(readFileSync(join(out, names.buildsFeed), "utf8")),
    );
    const alpha = feed.channels.alpha;
    if (!alpha) throw new Error("Expected alpha channel in infinitary-builds.json");
    expect(channelBuildsProblem("alpha", alpha, PUBLIC_RELEASE_NAMES)).toBeNull();

    const fetchImpl: typeof fetch = async () => Response.json(feed);
    const checker = createUpdateChecker({
      currentVersion: "0.8.18",
      channel: () => "alpha",
      linux: { chip: "x64", package: "deb" },
      fetchImpl,
      openExternal: () => {},
    });
    expect(await checker.checkNow()).toMatchObject({
      latestVersion: version,
      updateAvailable: true,
    });

    const published = new PublishedBuilds({
      version,
      dir: join(work, "cache"),
      fetchImpl,
    });
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" })).toEqual({
      url: `${releaseSource.downloadBase}releases/v${version}/${names.deb}`,
      sha256: alpha.systems.linux?.x64?.deb?.sha256,
    });
    // A home sends a paired Debian computer the AppImage its feed names, or the one beside its .sha256.
    const appImageDownload = {
      url: `${releaseSource.downloadBase}releases/v${version}/${names.appImage}`,
      sha256: sha256(readFileSync(appImagePath)),
    };
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "appimage" })).toEqual(
      appImageDownload,
    );
    const sidecarOnly = new PublishedBuilds({
      version,
      dir: join(work, "sidecar-cache"),
      fetchImpl: async (input) =>
        String(input) === `${appImageDownload.url}.sha256`
          ? new Response(`${appImageDownload.sha256}  ${names.appImage}\n`)
          : new Response("Not Found", { status: 404 }),
    });
    expect(
      await sidecarOnly.downloadFor({ system: "linux", chip: "x64", kind: "appimage" }),
    ).toEqual(appImageDownload);
    expect(await published.downloadFor({ system: "windows", chip: "x64", kind: "zip" })).toEqual({
      url: `${releaseSource.downloadBase}releases/v${version}/${names.windowsZip}`,
      sha256: alpha.systems.windows?.x64?.zip?.sha256,
    });
    expect(alpha.systems.windows?.x64?.exe).toEqual({
      url: `${releaseSource.downloadBase}releases/v${version}/${names.windowsExe}`,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    // Tampering with a file must fail verification.
    writeFileSync(join(out, names.deb), "tampered-bytes");
    expect(() => verifyForkBundle({ dir: out, version, sourceCommit })).toThrow(/SHA-256 mismatch/);
    writeFileSync(join(out, names.deb), "synthetic-deb-payload-for-checksum-test");
    writeFileSync(join(out, names.appImage), "tampered-bytes");
    expect(() => verifyForkBundle({ dir: out, version, sourceCommit })).toThrow(
      new RegExp(`SHA-256 mismatch for ${names.appImage}`),
    );
    writeFileSync(join(out, names.appImage), "synthetic-appimage-payload-for-checksum-test");
    const feedText = readFileSync(join(out, names.buildsFeed), "utf8");
    const sumsText = readFileSync(join(out, names.sums), "utf8");
    const otherFeed = feedText.replace(appImageDownload.sha256, "0".repeat(64));
    writeFileSync(join(out, names.buildsFeed), otherFeed);
    writeFileSync(join(out, names.sums), sumsText.replace(sha256(feedText), sha256(otherFeed)));
    expect(() => verifyForkBundle({ dir: out, version, sourceCommit })).toThrow(
      "linux.x64.appimage sha256 does not match SHA256SUMS",
    );
    writeFileSync(join(out, names.buildsFeed), feedText);
    writeFileSync(join(out, names.sums), sumsText);
    writeFileSync(join(out, names.androidApk), "a fake app");
    expect(() => verifyForkBundle({ dir: out, version, sourceCommit })).toThrow(
      new RegExp(`SHA-256 mismatch for ${names.androidApk}`),
    );
  });
});

// The publish mode: it "publishes a verified draft release only after every
// required check has passed" (INA-220's goal), as the captain asked of the
// fork: every check passes before a release (docs/alpha.md, "Fork releases").
describe("fork-release.yml publish mode, read as GitHub does", () => {
  type Step = { name?: string; if?: string; "continue-on-error"?: unknown };
  type Job = {
    concurrency?: Record<string, unknown>;
    if?: string;
    name?: string;
    "runs-on"?: string;
    permissions?: Record<string, string>;
    with?: Record<string, unknown>;
    steps?: Step[];
  };
  const workflow = loadYamlFile(".github/workflows/fork-release.yml") as {
    on: { workflow_dispatch: { inputs: Record<string, { options?: string[] }> } };
    concurrency?: Record<string, unknown>;
    jobs: Record<string, Job>;
  };
  const jobs = workflow.jobs;

  it("offers publish beside dry-run and build", () => {
    expect(workflow.on.workflow_dispatch.inputs.mode?.options).toEqual([
      "dry-run",
      "build",
      "publish",
    ]);
  });

  it("starts only the publish job in publish mode, and never it in dry-run or build", () => {
    const vars = { WINDOWS_CLEAN_RUNNER: "shell-pc-win11" };
    const starts = (job: string, mode: string) =>
      jobStarts(
        jobs[job]?.if ?? "true",
        { inputs: { mode }, vars },
        {
          success: true,
          failure: false,
          always: true,
          cancelled: false,
        },
      );
    expect(starts("resolve", "publish")).toBe(false);
    expect(starts("publish", "publish")).toBe(true);
    for (const mode of ["dry-run", "build"]) {
      expect(starts("resolve", mode), mode).toBe(true);
      expect(starts("publish", mode), mode).toBe(false);
    }
    // With resolve skipped, GitHub reads success() false for every job behind it.
    const skipped = { result: "skipped" };
    for (const job of ["notes", "linux", "windows", "windows-update", "assemble"]) {
      const started = jobStarts(
        jobs[job]?.if ?? "true",
        {
          inputs: { mode: "publish" },
          vars,
          needs: { resolve: skipped, notes: skipped, linux: skipped, windows: skipped },
        },
        { success: false, failure: false, always: true, cancelled: false },
      );
      expect(started, job).toBe(false);
    }
  });

  it("publishes from a hosted job that may write releases and read the build run, refusing upstream first", () => {
    expect(jobs.publish?.["runs-on"]).toBe("ubuntu-24.04");
    expect(jobs.publish?.permissions).toEqual({ contents: "write", actions: "read" });
    expect(jobs.publish?.steps?.[0]).toEqual(jobs.resolve?.steps?.[0]);
    expect(jobs.publish?.steps?.[0]?.name).toBe("Refuse upstream repository");
  });

  it("reaches its publishing step only after every verifying step passed, the small files before the large ones", () => {
    const steps = jobs.publish?.steps ?? [];
    const at = (name: string) => steps.findIndex((step) => step.name === name);
    const order = [
      "Require the default branch",
      "Require the single release writer",
      "Find the draft and read its build provenance",
      "Check the build run passed every required check",
      "Download the draft's files and verify them",
      "Publish the draft and read it back",
    ].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBe(1);
    // The workflow's own group queues every run, a publish included, one at a time.
    expect(workflow.concurrency).toEqual({ group: "fork-release", "cancel-in-progress": false });
    expect(jobs.publish?.concurrency).toBeUndefined();
    // A step with no condition runs only when every step before it passed.
    for (const step of steps.slice(0, (order.at(-1) ?? -1) + 1)) {
      expect(step.if, step.name).toBeUndefined();
      expect(step["continue-on-error"], step.name).toBeUndefined();
    }
  });

  it("asks the build run for each job by the name GitHub lists it under", () => {
    const windows = loadYamlFile(".github/workflows/windows.yml") as {
      jobs: Record<string, { name: string; strategy: { matrix: { channel?: string[] } } }>;
    };
    const trigger = String(jobs.windows?.with?.trigger);
    expect(jobs["windows-update"]?.with?.trigger).toBe(trigger);
    // fork-release.yml asks for one round, so no name carries a round.
    const installChecks = checkJourneys().map(
      (journey) =>
        `${jobs.windows?.name} / ${workflowString(windows.jobs.check?.name ?? "", {
          inputs: { trigger },
          matrix: { journey, round: 1 },
          needs: { build: { outputs: { round_count: "1" } } },
        })}`,
    );
    const channels = windows.jobs.update?.strategy.matrix.channel ?? [];
    const updateChecks = channels.map(
      (channel) =>
        `${jobs["windows-update"]?.name} / ${workflowString(windows.jobs.update?.name ?? "", {
          inputs: { trigger },
          matrix: { channel, round: 1 },
          strategy: { "job-total": channels.length },
        })}`,
    );
    expect(installChecks).toHaveLength(2);
    expect(updateChecks).toHaveLength(2);
    expect(FORK_RELEASE_FRESH_WINDOWS_JOBS.map((required) => required.job).sort()).toEqual(
      [...installChecks, ...updateChecks].sort(),
    );
    expect(FORK_RELEASE_REQUIRED_JOBS.map((required) => required.job)).toContain(
      String(jobs.assemble?.name),
    );
  });
});

const FORK_REPOSITORY = "doitdigital0495/infinitary-apps";
const FORK_VERSION = "0.8.19-alpha.9001";
const FORK_SOURCE = "45f8f37c243582e04279f32afe76087cef34ecd7";
const BUILD_RUN = { id: 50304474747, attempt: 1 };

const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

// GitHub's answers for the build that saved draft 487969788 (fork-release
// run 50304474747): every job passed, but the fresh Windows 11 checks were
// skipped (WINDOWS_CLEAN_RUNNER unset) and the update call never started.
const recordedBuild = JSON.parse(
  read("tests/fixtures/fork-release/build-run-50304474747.json"),
) as {
  run: RunAnswer;
  jobs: JobAnswer[];
};
// The recorded draft was published under the previous download names; its
// asset names move to the current ones so its ids and sizes stay real.
const recordedDraft = (() => {
  const recorded = JSON.parse(read("tests/fixtures/fork-release/draft-release-487969788.json")) as {
    release: ReleaseAnswer;
  };
  const before = previousAssetNames("0.8.19-alpha.9001");
  const now = brandAssetNames("0.8.19-alpha.9001");
  const renamed: Record<string, string> = {
    [before.windowsExe]: now.windowsExe,
    [before.windowsZip]: now.windowsZip,
    [before.linuxDeb]: now.linuxDeb,
  };
  return {
    release: {
      ...recorded.release,
      assets: recorded.release.assets.map((asset) => ({
        ...asset,
        name: renamed[asset.name] ?? asset.name,
      })),
    },
  };
})();
const realSums = read("tests/fixtures/fork-release/SHA256SUMS-0.8.19-alpha.9001");

// That build predates the Android app and the AppImage's place in a release. A build of today's workflow lists the
// app's jobs under the names the workflow and android.yml give them, and its draft holds both files, so each recorded
// answer gains exactly those.
const androidWorkflow = loadYamlFile(".github/workflows/android.yml") as {
  jobs: Record<string, { name?: string }>;
};
const forkWorkflow = loadYamlFile(".github/workflows/fork-release.yml") as {
  jobs: Record<string, { name?: string; with?: Record<string, unknown> }>;
};
const androidTrigger = String(forkWorkflow.jobs["android-checks"]?.with?.trigger);
const androidCall = String(forkWorkflow.jobs["android-checks"]?.name);
const androidCalled = (job: string, contexts: Record<string, unknown> = {}) =>
  `${androidCall} / ${workflowString(androidWorkflow.jobs[job]?.name ?? "", { inputs: { trigger: androidTrigger }, ...contexts })}`;
const androidJobs: JobAnswer[] = [
  String(forkWorkflow.jobs.android?.name),
  String(forkWorkflow.jobs["android-update"]?.name),
  androidCalled("checks"),
  androidCalled("request"),
  // The journeys' own names carry the chooser's count, which differs with every request.
  androidCalled("journeys", {
    matrix: { number: 1 },
    needs: { request: { outputs: { count: "9" } } },
  }),
].map((name) => ({ name, status: "completed", conclusion: "success" }));
const realBuild = { run: recordedBuild.run, jobs: [...recordedBuild.jobs, ...androidJobs] };
const realDraft = {
  release: {
    ...recordedDraft.release,
    assets: [
      ...recordedDraft.release.assets,
      {
        id: 901334300,
        name: expectedAssetNames("0.8.19-alpha.9001").androidApk,
        size: 1,
        state: "uploaded",
        digest: `sha256:${"0".repeat(64)}`,
      },
      {
        id: 901334301,
        name: expectedAssetNames("0.8.19-alpha.9001").appImage,
        size: 1,
        state: "uploaded",
        digest: `sha256:${"0".repeat(64)}`,
      },
    ],
  } satisfies ReleaseAnswer,
};

// The same draft as it was cut under the previous download names, with the files a build now attaches.
const previousDraft = (() => {
  const now = brandAssetNames("0.8.19-alpha.9001");
  const before = previousAssetNames("0.8.19-alpha.9001");
  const back: Record<string, string> = {
    [now.windowsExe]: before.windowsExe,
    [now.windowsZip]: before.windowsZip,
    [now.linuxDeb]: before.linuxDeb,
  };
  return {
    release: {
      ...realDraft.release,
      assets: realDraft.release.assets.map((asset) => ({
        ...asset,
        name: back[asset.name] ?? asset.name,
      })),
    },
  };
})();

describe("the publish gate on a build run's checks", () => {
  const forkRelease = loadYamlFile(".github/workflows/fork-release.yml") as {
    jobs: Record<string, { name?: string }>;
  };
  const ran = (name: string): JobAnswer => ({ name, status: "completed", conclusion: "success" });
  // The same build as GitHub lists it once WINDOWS_CLEAN_RUNNER names a
  // registered runner: the windows call's update job and the update call's
  // install jobs skip (still unexpanded), and the fresh Windows 11 jobs run
  // under the names windows.yml gives them.
  const cleanRunnerJobs = (): JobAnswer[] => {
    const windowsCall = String(forkRelease.jobs.windows?.name);
    const updateCall = String(forkRelease.jobs["windows-update"]?.name);
    const assembly = String(forkRelease.jobs.assemble?.name);
    const isSkippedInstall = (job: JobAnswer) =>
      job.conclusion === "skipped" && job.name.includes("matrix.journey");
    const skippedInstall = realBuild.jobs.find(isSkippedInstall);
    if (!skippedInstall) throw new Error("the real reading lists the skipped install job");
    return [
      ...realBuild.jobs.filter((job) => !isSkippedInstall(job) && job.name !== assembly),
      ...FORK_RELEASE_FRESH_WINDOWS_JOBS.map((fresh) => ran(fresh.job)),
      ran(`${updateCall} / Manual request · Build the Windows installer`),
      { ...skippedInstall, name: skippedInstall.name.replace(windowsCall, updateCall) },
      ran(assembly),
    ];
  };
  const check = (
    jobs: JobAnswer[],
    overrides: Partial<Parameters<typeof forkBuildChecksProblems>[0]> = {},
  ) =>
    forkBuildChecksProblems({
      run: realBuild.run,
      jobs,
      repository: FORK_REPOSITORY,
      buildRun: BUILD_RUN,
      windowsChecks: "hosted",
      defaultBranch: "main",
      draftSums: realSums,
      keptSums: realSums,
      ...overrides,
    });
  const withoutJob = (jobs: JobAnswer[], name: string) => jobs.filter((job) => job.name !== name);
  const skipped = (jobs: JobAnswer[], name: string) =>
    jobs.map((job) => (job.name === name ? { ...job, conclusion: "skipped" } : job));

  // A build made from this workflow also lists the publish job, skipped.
  const newBuildJobs = (): JobAnswer[] => [
    ...realBuild.jobs,
    ...FORK_RELEASE_NOT_STARTED_JOBS.map((name) => ({
      name,
      status: "completed",
      conclusion: "skipped",
    })),
  ];

  it("lists the jobs a hosted-only build never starts under the names the workflow gives them", () => {
    expect([...FORK_RELEASE_NOT_STARTED_JOBS].sort()).toEqual(
      [
        String(forkRelease.jobs.publish?.name),
        String(forkRelease.jobs["windows-update"]?.name),
      ].sort(),
    );
  });

  it("passes a new hosted-only build, whose publish job is skipped, and refuses it once a Linux test is missing or a fresh job is not listed", () => {
    expect(check(newBuildJobs())).toEqual([]);
    const leg = realBuild.jobs.find((job) =>
      job.name.includes("Install and run package (Ubuntu 24.04 host)"),
    );
    expect(check(newBuildJobs().filter((job) => job !== leg))).toEqual([
      `Build run 50304474747 attempt 1 never ran the Linux test Install and run package (Ubuntu 24.04 host) ("${leg?.name}").`,
    ]);
    const cut = newBuildJobs().filter((job) => !job.name.includes("(fresh Windows 11"));
    expect(check(cut)).toEqual([
      "Build run 50304474747 attempt 1 lists no skipped fresh Windows 11 job, so a hosted-only build cannot be told from an incomplete reading.",
    ]);
  });

  it("asks for exactly the jobs the real build ran, bar the fresh Windows 11 checks and their skipped twins and the Android journeys, which the run's own conclusion covers", () => {
    const real = realBuild.jobs
      .filter(
        (job) =>
          !job.name.includes("(fresh Windows 11") &&
          !job.name.includes("Android journeys (emulator"),
      )
      .map((job) => job.name)
      .sort();
    expect(FORK_RELEASE_REQUIRED_JOBS.map((required) => required.job).sort()).toEqual(real);
  });

  it("passes the recorded hosted-only build of 0.8.19-alpha.9001 with the Android jobs the workflow adds, whose fresh Windows 11 checks the fork's choice left skipped", () => {
    expect(check(realBuild.jobs)).toEqual([]);
  });

  it("passes a clean-runner build once all four fresh Windows 11 checks ran and passed", () => {
    expect(check(cleanRunnerJobs(), { windowsChecks: "fresh" })).toEqual([]);
  });

  it("refuses a clean-runner build that ran only some fresh Windows 11 checks", () => {
    const install = FORK_RELEASE_FRESH_WINDOWS_JOBS[0];
    const stable = FORK_RELEASE_FRESH_WINDOWS_JOBS[3];
    if (!install || !stable) throw new Error("the fresh Windows 11 list has four checks");
    const jobs = withoutJob(withoutJob(cleanRunnerJobs(), stable.job), install.job);
    expect(check(jobs, { windowsChecks: "fresh" })).toEqual([
      `Build run 50304474747 attempt 1 never ran ${install.check} ("${install.job}").`,
      `Build run 50304474747 attempt 1 never ran ${stable.check} ("${stable.job}").`,
    ]);
    const failedStable = cleanRunnerJobs().map((job) =>
      job.name === stable.job ? { ...job, conclusion: "failure" } : job,
    );
    expect(check(failedStable, { windowsChecks: "fresh" })).toEqual([
      `${stable.job} ended failure.`,
      `Build run 50304474747 attempt 1 did not pass ${stable.check} ("${stable.job}").`,
    ]);
  });

  it("refuses a build that skipped or never ran a package lane or the installer build", () => {
    for (const required of FORK_RELEASE_REQUIRED_JOBS) {
      expect(check(skipped(realBuild.jobs, required.job)), required.job).toEqual([
        `${required.job} was skipped, so its check never ran.`,
        `Build run 50304474747 attempt 1 did not pass ${required.check} ("${required.job}").`,
      ]);
      expect(check(withoutJob(realBuild.jobs, required.job)), required.job).toEqual([
        `Build run 50304474747 attempt 1 never ran ${required.check} ("${required.job}").`,
      ]);
    }
    const legs = realBuild.jobs.filter((job) =>
      job.name.includes("Install and run package (ARM64; Arch"),
    );
    expect(legs).toHaveLength(1);
    const leg = legs[0]?.name ?? "";
    expect(check(skipped(realBuild.jobs, leg))).toEqual([
      `${leg} was skipped, so its check never ran.`,
      `Build run 50304474747 attempt 1 did not pass the Linux test ${leg.replace("Manual request · Linux packages / Manual request · ", "")} ("${leg}").`,
    ]);
    expect(check(withoutJob(realBuild.jobs, leg))).toEqual([
      `Build run 50304474747 attempt 1 never ran the Linux test ${leg.replace("Manual request · Linux packages / Manual request · ", "")} ("${leg}").`,
    ]);
  });

  it("refuses a build whose manifest names another Windows path than its jobs show, a run that did not pass, another run, repository, branch or workflow, and other files", () => {
    // The manifest, not which jobs skipped, says which path the build took.
    expect(check(realBuild.jobs, { windowsChecks: "fresh" })).toEqual(
      FORK_RELEASE_FRESH_WINDOWS_JOBS.map(
        (fresh) => `Build run 50304474747 attempt 1 never ran ${fresh.check} ("${fresh.job}").`,
      ),
    );
    const ranUnderHosted = cleanRunnerJobs();
    expect(check(ranUnderHosted, { windowsChecks: "hosted" })).toEqual(
      FORK_RELEASE_FRESH_WINDOWS_JOBS.map(
        (fresh) => `${fresh.job} ran, but the build's manifest says it took the hosted-only path.`,
      ),
    );
    expect(check(realBuild.jobs, { run: { ...realBuild.run, conclusion: "failure" } })).toEqual([
      "Build run 50304474747 attempt 1 ended failure.",
    ]);
    expect(
      check(realBuild.jobs, { run: { ...realBuild.run, status: "in_progress", conclusion: null } }),
    ).toEqual(["Build run 50304474747 attempt 1 is still in_progress."]);
    expect(check(realBuild.jobs, { run: { ...realBuild.run, run_attempt: 2 } })).toEqual([
      "GitHub answered run 50304474747 attempt 2, not run 50304474747 attempt 1.",
    ]);
    expect(check(realBuild.jobs, { repository: "infinitary-labs/infinitary-apps" })).toEqual([
      "Build run 50304474747 attempt 1 belongs to doitdigital0495/infinitary-apps, not infinitary-labs/infinitary-apps.",
    ]);
    expect(
      check(realBuild.jobs, { run: { ...realBuild.run, path: ".github/workflows/release.yml" } }),
    ).toEqual([
      "Build run 50304474747 attempt 1 is a workflow_dispatch run of .github/workflows/release.yml, not a dispatched run of .github/workflows/fork-release.yml.",
    ]);
    expect(check(realBuild.jobs, { run: { ...realBuild.run, head_branch: "inf/other" } })).toEqual([
      "Build run 50304474747 attempt 1 ran the workflow from inf/other, not the default branch main.",
    ]);
    expect(check(realBuild.jobs, { keptSums: null })).toEqual([
      "Build run 50304474747 attempt 1 kept no SHA256SUMS (its fork-release-sums artifact is missing or expired), so the draft cannot be matched to it.",
    ]);
    const otherSums = realSums.replace(/^ed43d7b8/, "00000000");
    expect(check(realBuild.jobs, { keptSums: otherSums })).toEqual([
      "The draft's SHA256SUMS differs from the one build run 50304474747 attempt 1 kept, so its files are not the ones that run checked.",
    ]);
  });
});

describe("the publish gate on a draft's files", () => {
  // A bundle the real assembler makes, attached to a release shaped like the
  // real draft 487969788: GitHub's ids, with each file's digest as GitHub
  // reports it for these bytes.
  const assembled = () => {
    const work = scratchDir("fork-draft-");
    const inputs = join(work, "inputs");
    const out = join(work, "out");
    mkdirSync(inputs, { recursive: true });
    const names = expectedAssetNames(FORK_VERSION);
    writeFileSync(join(inputs, names.deb), "synthetic-deb-payload-for-checksum-test");
    writeFileSync(join(inputs, names.appImage), "synthetic-appimage-payload-for-checksum-test");
    writeFileSync(join(inputs, names.windowsExe), "synthetic-nsis-payload-for-checksum-test");
    writeFileSync(join(inputs, names.windowsZip), "synthetic-zip-payload-for-checksum-test");
    writeFileSync(join(inputs, names.androidApk), "synthetic-apk-payload-for-checksum-test");
    assembleForkBundle({
      version: FORK_VERSION,
      sourceCommit: FORK_SOURCE,
      rollbackVersion: "0.8.19-alpha.190",
      rollbackTag: "v0.8.19-alpha.190",
      rollbackCommit: "6fbe74cf75eea8a6983fefc5abea1c474293f5a7",
      debPath: join(inputs, names.deb),
      appImagePath: join(inputs, names.appImage),
      windowsExePath: join(inputs, names.windowsExe),
      windowsZipPath: join(inputs, names.windowsZip),
      androidApkPath: join(inputs, names.androidApk),
      outDir: out,
      buildRun: BUILD_RUN,
      windowsChecks: "hosted",
    });
    const release: ReleaseAnswer = {
      ...realDraft.release,
      assets: realDraft.release.assets.map((asset) => {
        const bytes = readFileSync(join(out, asset.name));
        return { ...asset, size: bytes.length, digest: `sha256:${sha256(bytes)}` };
      }),
    };
    return { out, names, release };
  };
  // Rewrites the manifest and its SHA256SUMS line as a build would have
  // written them, so only the manifest's own content differs.
  const rewriteManifest = (
    out: string,
    release: ReleaseAnswer,
    edit: (manifest: Record<string, unknown>) => void,
  ): ReleaseAnswer => {
    const names = expectedAssetNames(FORK_VERSION);
    const manifest = JSON.parse(readFileSync(join(out, names.manifest), "utf8"));
    edit(manifest);
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(join(out, names.manifest), text);
    const sums = readFileSync(join(out, names.sums), "utf8").replace(
      /^[0-9a-f]{64}(?= {2}fork-release-manifest\.json$)/m,
      sha256(text),
    );
    writeFileSync(join(out, names.sums), sums);
    const digests: Record<string, string> = {
      [names.manifest]: `sha256:${sha256(text)}`,
      [names.sums]: `sha256:${sha256(sums)}`,
    };
    return {
      ...release,
      assets: release.assets.map((asset) => ({
        ...asset,
        digest: digests[asset.name] ?? asset.digest,
      })),
    };
  };

  it("finds the one draft for the version and returns the build run its verified manifest names", () => {
    const { out, release } = assembled();
    const published: ReleaseAnswer = {
      ...realDraft.release,
      id: 1,
      tag_name: "v0.8.18",
      draft: false,
    };
    const draft = findForkDraft({ releases: [published, release], version: FORK_VERSION });
    expect(draft.id).toBe(487969788);
    expect(draft.sourceCommit).toBe(FORK_SOURCE);
    expect(
      verifyForkDraft({ dir: out, draft, repository: FORK_REPOSITORY, version: FORK_VERSION }),
    ).toEqual({
      sourceCommit: FORK_SOURCE,
      buildRun: BUILD_RUN,
      windowsChecks: "hosted",
    });
  });

  it("finds a draft cut under the previous download names, as it was recorded", () => {
    const recorded = previousDraft;
    const draft = findForkDraft({ releases: [recorded.release], version: FORK_VERSION });
    const names = draft.assets.map((asset) => asset.name).sort();
    expect(names).toEqual(Object.values(expectedAssetNames(FORK_VERSION, "previous")).sort());
    expect(names).toContain("infinitary-0.8.19-alpha.9001-linux-amd64.deb");
    const mixed = {
      ...recorded.release,
      assets: recorded.release.assets.map((asset) =>
        asset.name.endsWith("-setup.exe")
          ? { ...asset, name: asset.name.replace("Infinitary-", "Miko-Crew-") }
          : asset,
      ),
    };
    expect(() => findForkDraft({ releases: [mixed], version: FORK_VERSION })).toThrow(
      "does not hold exactly the files a build attaches",
    );
  });

  it("verifies a bundle and its draft under the previous download names", () => {
    const { out } = assembled();
    const now = expectedAssetNames(FORK_VERSION);
    const before = expectedAssetNames(FORK_VERSION, "previous");
    const unpack = scratchDir("fork-previous-");
    execFileSync("tar", ["-xzf", join(out, now.downloadsArchive), "-C", unpack]);
    const releaseDir = join(unpack, "releases", `v${FORK_VERSION}`);
    const rewrite = (text: string) =>
      text
        .replaceAll(now.windowsExe, before.windowsExe)
        .replaceAll(now.windowsZip, before.windowsZip);
    for (const [from, to] of [
      [now.windowsExe, before.windowsExe],
      [now.windowsZip, before.windowsZip],
    ] as const) {
      renameSync(join(out, from), join(out, to));
      renameSync(join(releaseDir, from), join(releaseDir, to));
      renameSync(join(releaseDir, `${from}.sha256`), join(releaseDir, `${to}.sha256`));
      writeFileSync(
        join(releaseDir, `${to}.sha256`),
        rewrite(readFileSync(join(releaseDir, `${to}.sha256`), "utf8")),
      );
    }
    for (const feed of [join(out, now.buildsFeed), join(unpack, "feeds", now.buildsFeed)]) {
      writeFileSync(feed, rewrite(readFileSync(feed, "utf8")));
    }
    writeFileSync(join(out, now.manifest), rewrite(readFileSync(join(out, now.manifest), "utf8")));
    execFileSync("tar", ["-czf", join(out, now.downloadsArchive), "-C", unpack, "."]);
    const sums = Object.values(before)
      .filter((name) => name !== before.sums)
      .map((name) => `${sha256(readFileSync(join(out, name)))}  ${name}\n`)
      .join("");
    writeFileSync(join(out, before.sums), sums);

    expect(
      verifyForkBundle({ dir: out, version: FORK_VERSION, sourceCommit: FORK_SOURCE }).version,
    ).toBe(FORK_VERSION);
    const recorded = previousDraft;
    const release: ReleaseAnswer = {
      ...recorded.release,
      assets: recorded.release.assets.map((asset) => {
        const bytes = readFileSync(join(out, asset.name));
        return { ...asset, size: bytes.length, digest: `sha256:${sha256(bytes)}` };
      }),
    };
    const draft = findForkDraft({ releases: [release], version: FORK_VERSION });
    expect(
      verifyForkDraft({ dir: out, draft, repository: FORK_REPOSITORY, version: FORK_VERSION })
        .sourceCommit,
    ).toBe(FORK_SOURCE);
  });

  it("refuses no draft, two releases for the tag, a published release, and files a build does not attach", () => {
    const release = realDraft.release;
    const find = (releases: ReleaseAnswer[]) => () =>
      findForkDraft({ releases, version: FORK_VERSION });
    expect(find([])).toThrow(
      "The fork has no release for v0.8.19-alpha.9001; cut 0.8.19-alpha.9001 with build first.",
    );
    expect(find([release, { ...release, id: 2 }])).toThrow(
      "The fork has 2 releases for v0.8.19-alpha.9001; keep only the build's draft.",
    );
    expect(find([{ ...release, draft: false }])).toThrow(
      "The release for v0.8.19-alpha.9001 is already published.",
    );
    const [manifest, ...rest] = release.assets;
    if (!manifest) throw new Error("the real draft lists its manifest first");
    expect(find([{ ...release, assets: rest }])).toThrow(
      "The draft for v0.8.19-alpha.9001 does not hold exactly the files a build attaches; missing fork-release-manifest.json.",
    );
    expect(
      find([
        { ...release, assets: [...release.assets, { ...manifest, id: 3, name: "notes.txt" }] },
      ]),
    ).toThrow(
      "The draft for v0.8.19-alpha.9001 does not hold exactly the files a build attaches; extra notes.txt.",
    );
    expect(
      find([{ ...release, assets: [{ ...manifest, state: "starter", digest: null }, ...rest] }]),
    ).toThrow(
      "The draft's fork-release-manifest.json is starter with digest null; every file must be uploaded with a SHA-256 digest.",
    );
  });

  it("refuses changed bytes, a digest GitHub lists for other bytes, another commit, and a manifest that names no build run", () => {
    const verify = (out: string, release: ReleaseAnswer, commit?: string) => () =>
      verifyForkDraft({
        dir: out,
        draft: findForkDraft({ releases: [release], version: FORK_VERSION }),
        repository: FORK_REPOSITORY,
        version: FORK_VERSION,
        commit,
      });

    const changed = assembled();
    writeFileSync(join(changed.out, changed.names.deb), "tampered-bytes");
    expect(verify(changed.out, changed.release)).toThrow(
      /^SHA-256 mismatch for infinitary-0\.8\.19-alpha\.9001-linux-amd64\.deb/,
    );

    const relisted = assembled();
    const otherDigest = `sha256:${sha256("another upload")}`;
    expect(
      verify(relisted.out, {
        ...relisted.release,
        assets: relisted.release.assets.map((asset) =>
          asset.name === relisted.names.windowsExe ? { ...asset, digest: otherDigest } : asset,
        ),
      }),
    ).toThrow(
      `GitHub lists Miko-Crew-0.8.19-alpha.9001-windows-x64-setup.exe as ${otherDigest}, but its verified bytes are sha256:${sha256("synthetic-nsis-payload-for-checksum-test")}.`,
    );

    const retargeted = assembled();
    const otherCommit = "6fbe74cf75eea8a6983fefc5abea1c474293f5a7";
    expect(
      verify(retargeted.out, { ...retargeted.release, target_commitish: otherCommit }),
    ).toThrow(
      `The draft's manifest names source commit ${FORK_SOURCE}, but the draft targets ${otherCommit}.`,
    );
    expect(verify(retargeted.out, retargeted.release, otherCommit)).toThrow(
      `The draft for v0.8.19-alpha.9001 targets ${FORK_SOURCE}, not the requested ${otherCommit}.`,
    );

    // The real draft's manifest, cut before the publish mode, has no buildRun.
    const unnamed = assembled();
    const withoutRun = rewriteManifest(unnamed.out, unnamed.release, (manifest) => {
      delete manifest.buildRun;
    });
    expect(verify(unnamed.out, withoutRun)).toThrow(
      "The draft for v0.8.19-alpha.9001 names no build run, so the checks its files passed cannot be read: a build saved it before the publish mode existed. Delete the draft and cut 0.8.19-alpha.9001 again with build.",
    );

    const otherSource = assembled();
    const relabelled = rewriteManifest(otherSource.out, otherSource.release, (manifest) => {
      manifest.sourceCommit = otherCommit;
    });
    expect(verify(otherSource.out, relabelled)).toThrow(
      `The draft's manifest names source commit ${otherCommit}, but the draft targets ${FORK_SOURCE}.`,
    );
  });

  it("reads the build run from only SHA256SUMS and the manifest, and refuses either when it is not what GitHub lists or the build checksummed", () => {
    const { out, names, release } = assembled();
    const draft = findForkDraft({ releases: [release], version: FORK_VERSION });
    const small = scratchDir("fork-draft-small-");
    for (const name of [names.sums, names.manifest])
      copyFileSync(join(out, name), join(small, name));
    const read =
      (dir: string, draftAnswer = draft) =>
      () =>
        readForkDraftProvenance({
          dir,
          draft: draftAnswer,
          repository: FORK_REPOSITORY,
          version: FORK_VERSION,
        });
    expect(read(small)()).toEqual({
      sourceCommit: FORK_SOURCE,
      buildRun: BUILD_RUN,
      windowsChecks: "hosted",
    });

    const sums = readFileSync(join(small, names.sums), "utf8");
    const extra = scratchDir("fork-draft-extra-");
    copyFileSync(join(small, names.manifest), join(extra, names.manifest));
    const extraSums = `${sums}${"0".repeat(64)}  notes.txt\n`;
    writeFileSync(join(extra, names.sums), extraSums);
    const extraDraft = {
      ...draft,
      assets: draft.assets.map((asset) =>
        asset.name === names.sums ? { ...asset, digest: `sha256:${sha256(extraSums)}` } : asset,
      ),
    };
    expect(read(extra, extraDraft)).toThrow(
      "SHA256SUMS must list exactly the files a build checksums; extra notes.txt.",
    );

    const swapped = scratchDir("fork-draft-swapped-");
    copyFileSync(join(small, names.sums), join(swapped, names.sums));
    writeFileSync(join(swapped, names.manifest), '{"buildRun":{"id":1,"attempt":1}}\n');
    expect(read(swapped)).toThrow(
      "fork-release-manifest.json does not match its SHA256SUMS line or the digest GitHub lists for it.",
    );
    writeFileSync(join(swapped, names.sums), `${sums}\n`);
    expect(read(swapped)).toThrow(
      /^GitHub lists SHA256SUMS as sha256:[0-9a-f]{64}, but its bytes are/,
    );
  });

  it("reads the build run before it opens the downloads archive", () => {
    const { out, names, release } = assembled();
    const forged = rewriteManifest(out, release, (manifest) => {
      delete manifest.buildRun;
    });
    writeFileSync(join(out, names.downloadsArchive), "not an archive");
    expect(() =>
      verifyForkDraft({
        dir: out,
        draft: findForkDraft({ releases: [forged], version: FORK_VERSION }),
        repository: FORK_REPOSITORY,
        version: FORK_VERSION,
      }),
    ).toThrow(/^The draft for v0\.8\.19-alpha\.9001 names no build run/);
  });

  // The publish job's own steps, run in bash exactly as the workflow writes
  // them, with a stand-in for `gh` that serves recorded answers from a folder
  // and logs each call, so a refusal is read from the calls it never made.
  describe("the publish job's own steps against a stand-in for GitHub", () => {
    type Step = { name?: string; run?: string };
    const publishSteps = (
      loadYamlFile(".github/workflows/fork-release.yml") as { jobs: { publish: { steps: Step[] } } }
    ).jobs.publish.steps
      .filter((step): step is Required<Step> => Boolean(step.run))
      // The summary step writes to a file only GitHub's runner provides.
      .filter((step) => step.name !== "Write run summary");

    const publishRun = (options: {
      branch?: string;
      singleWriter?: string;
      editedAfterVerifying?: boolean;
      noTagAfterPublish?: boolean;
      jobs?: JobAnswer[];
      tamper?: (out: string, names: ReturnType<typeof expectedAssetNames>) => void;
    }) => {
      const { out, names, release } = assembled();
      options.tamper?.(out, names);
      const stand = scratchDir("fork-stand-in-");
      const temp = scratchDir("fork-runner-temp-");
      mkdirSync(join(stand, "assets"), { recursive: true });
      mkdirSync(join(stand, "bin"), { recursive: true });
      for (const asset of release.assets)
        copyFileSync(join(out, asset.name), join(stand, "assets", String(asset.id)));
      copyFileSync(join(out, names.sums), join(stand, "kept-sums"));
      const published = { ...release, draft: false };
      const tagRef = [
        { ref: `refs/tags/v${FORK_VERSION}`, object: { sha: FORK_SOURCE, type: "commit" } },
      ];
      const files: Record<string, string> = {
        "releases.ndjson": `${JSON.stringify(release)}\n`,
        "release-before.json": JSON.stringify(
          options.editedAfterVerifying
            ? {
                ...release,
                assets: release.assets.map((asset, index) =>
                  index === 0 ? { ...asset, id: asset.id + 1 } : asset,
                ),
              }
            : release,
        ),
        "release-after.json": JSON.stringify(published),
        "refs-before.json": "[]",
        "refs-after.json": JSON.stringify(options.noTagAfterPublish ? [] : tagRef),
        "run.json": JSON.stringify(realBuild.run),
        "jobs.ndjson": (
          options.jobs ?? [
            ...realBuild.jobs,
            ...FORK_RELEASE_NOT_STARTED_JOBS.map((name) => ({
              name,
              status: "completed",
              conclusion: "skipped",
            })),
          ]
        )
          .map((job) => JSON.stringify(job))
          .join("\n"),
      };
      for (const [name, text] of Object.entries(files)) writeFileSync(join(stand, name), text);
      writeFileSync(
        join(stand, "bin", "gh"),
        `#!/usr/bin/env bash
set -euo pipefail
args="$*"
echo "$args" >> "$STAND_IN/calls.log"
state=before; [[ -e "$STAND_IN/published" ]] && state=after
case "$args" in
  *"-X PATCH"*) touch "$STAND_IN/published"; echo '{}' ;;
  *"releases?per_page=100"*) cat "$STAND_IN/releases.ndjson" ;;
  *"releases/assets/"*) cat "$STAND_IN/assets/\${args##*/}" ;;
  *"/jobs?per_page=100"*) cat "$STAND_IN/jobs.ndjson" ;;
  *"/actions/runs/"*) cat "$STAND_IN/run.json" ;;
  "run download"*) mkdir -p "\${args##* }"; cp "$STAND_IN/kept-sums" "\${args##* }/SHA256SUMS" ;;
  *"git/matching-refs"*) cat "$STAND_IN/refs-$state.json" ;;
  *"/releases/"[0-9]*) cat "$STAND_IN/release-$state.json" ;;
  *) echo "unexpected gh call: $args" >&2; exit 2 ;;
esac
`,
      );
      chmodSync(join(stand, "bin", "gh"), 0o755);
      const outputs = join(temp, "github-output");
      writeFileSync(outputs, "");
      const env: Record<string, string> = {
        PATH: `${join(stand, "bin")}:${process.env.PATH ?? ""}`,
        STAND_IN: stand,
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: outputs,
        GITHUB_REF: `refs/heads/${options.branch ?? "main"}`,
        DEFAULT_BRANCH: "main",
        SINGLE_WRITER: options.singleWriter ?? "enforced",
        REPOSITORY: FORK_REPOSITORY,
        VERSION: FORK_VERSION,
        TAG: `v${FORK_VERSION}`,
        INPUT_COMMIT: "",
        TOOL: join(process.cwd(), "scripts/fork-release.ts"),
        GH_TOKEN: "stand-in",
        HOME: temp,
      };
      let failedAt: string | null = null;
      let stderr = "";
      for (const step of publishSteps) {
        const outputText = readFileSync(outputs, "utf8");
        const fromOutputs = Object.fromEntries(
          outputText
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("=") as [string, string]),
        );
        try {
          execFileSync("bash", ["-c", step.run], {
            env: {
              ...env,
              BUILD_RUN_ID: fromOutputs.build_run_id ?? "",
              BUILD_RUN_ATTEMPT: fromOutputs.build_run_attempt ?? "",
              WINDOWS_CHECKS: fromOutputs.windows_checks ?? "",
              RELEASE_ID: fromOutputs.release_id ?? "",
            },
            stdio: "pipe",
            encoding: "utf8",
          });
        } catch (error) {
          failedAt = step.name;
          stderr = String((error as { stderr?: string }).stderr ?? error);
          break;
        }
      }
      const logPath = join(stand, "calls.log");
      const calls = existsSync(logPath)
        ? readFileSync(logPath, "utf8").split("\n").filter(Boolean)
        : [];
      return {
        failedAt,
        stderr,
        calls,
        patches: calls.filter((call) => call.includes("-X PATCH")),
      };
    };

    it("refuses at the last gate, with no release write, a draft edited after it was verified", () => {
      const run = publishRun({ editedAfterVerifying: true });
      expect(run.failedAt).toBe("Publish the draft and read it back");
      expect(run.stderr).toContain("The release's files changed since they were verified");
      expect(run.patches).toEqual([]);
    });

    it("fails the job when the readback finds no tag after the release went public", () => {
      const run = publishRun({ noTagAfterPublish: true });
      expect(run.failedAt).toBe("Publish the draft and read it back");
      expect(run.stderr).toContain("is missing, not the source commit");
      expect(run.patches).toHaveLength(1);
    });

    it("publishes a hosted-only build once when every gate passes", () => {
      const run = publishRun({});
      expect(run.failedAt).toBeNull();
      expect(run.patches).toEqual([
        `api -X PATCH repos/${FORK_REPOSITORY}/releases/487969788 -F draft=false`,
      ]);
    });

    it("refuses a run of the workflow from a branch before it calls GitHub", () => {
      const run = publishRun({ branch: "inf/publish-from-branch" });
      expect(run.failedAt).toBe("Require the default branch");
      expect(run.calls).toEqual([]);
    });

    it("holds publication, calling nothing, until FORK_RELEASE_SINGLE_WRITER is enforced", () => {
      const run = publishRun({ singleWriter: "" });
      expect(run.failedAt).toBe("Require the single release writer");
      expect(run.calls).toEqual([]);
    });

    it("refuses a draft whose manifest is not the build's before it reads the build run or downloads a large file", () => {
      const run = publishRun({
        tamper: (out, names) =>
          writeFileSync(join(out, names.manifest), '{"buildRun":{"id":1,"attempt":1}}\n'),
      });
      expect(run.failedAt).toBe("Find the draft and read its build provenance");
      expect(run.stderr).toContain(
        "does not match its SHA256SUMS line or the digest GitHub lists for it",
      );
      expect(run.calls.filter((call) => call.includes("/actions/runs/"))).toEqual([]);
      expect(run.calls.filter((call) => call.includes("releases/assets/"))).toHaveLength(2);
      expect(run.patches).toEqual([]);
    });

    it("refuses incomplete build evidence before it downloads a large file or publishes", () => {
      const leg = realBuild.jobs.find((job) =>
        job.name.includes("Install and run package (ARM64; Arch"),
      );
      const jobs = realBuild.jobs.map((job) =>
        job === leg ? { ...job, conclusion: "skipped" } : job,
      );
      const run = publishRun({ jobs });
      expect(run.failedAt).toBe("Check the build run passed every required check");
      expect(run.stderr).toContain("was skipped, so its check never ran");
      expect(run.calls.filter((call) => call.includes("releases/assets/"))).toHaveLength(2);
      expect(run.patches).toEqual([]);
    });

    it("refuses a changed file after downloading it and issues no release write", () => {
      const run = publishRun({
        tamper: (out, names) => writeFileSync(join(out, names.deb), "tampered-bytes"),
      });
      expect(run.failedAt).toBe("Download the draft's files and verify them");
      expect(run.stderr).toMatch(
        /SHA-256 mismatch for infinitary-0\.8\.19-alpha\.9001-linux-amd64\.deb/,
      );
      expect(run.patches).toEqual([]);
    });
  });
});

describe("the release just before and after publishing", () => {
  const draft: ForkDraft = findForkDraft({ releases: [realDraft.release], version: FORK_VERSION });
  const tagAt = (sha: string, type = "commit") => [
    { ref: "refs/tags/v0.8.19-alpha.9001", object: { sha, type } },
  ];
  // matching-refs matches by prefix, as it answered v0.8.19-alpha.190 for v0.8.19-alpha.19.
  const longerTag = [
    { ref: "refs/tags/v0.8.19-alpha.90010", object: { sha: "a".repeat(40), type: "commit" } },
  ];
  const state = (release: ReleaseAnswer, refs: typeof longerTag, published: boolean) =>
    forkReleaseStateProblems({ draft, release, refs, published });

  it("accepts the unchanged draft with no tag yet, then the published release with GitHub's tag at the source commit", () => {
    expect(state(realDraft.release, [], false)).toEqual([]);
    expect(state(realDraft.release, longerTag, false)).toEqual([]);
    expect(state({ ...realDraft.release, draft: false }, tagAt(FORK_SOURCE), true)).toEqual([]);
  });

  it("refuses a tag that already exists, a file uploaded again, and a publish that left no tag at the commit", () => {
    expect(
      state(realDraft.release, tagAt("6fbe74cf75eea8a6983fefc5abea1c474293f5a7"), false),
    ).toEqual([
      "Tag v0.8.19-alpha.9001 already exists at 6fbe74cf75eea8a6983fefc5abea1c474293f5a7; publishing would attach the release to it.",
    ]);
    const reuploaded = {
      ...realDraft.release,
      assets: realDraft.release.assets.map((asset) =>
        asset.name === "SHA256SUMS" ? { ...asset, id: 901334999 } : asset,
      ),
    };
    expect(state(reuploaded, [], false)).toHaveLength(1);
    expect(state(reuploaded, [], false)[0]).toMatch(
      /^The release's files changed since they were verified: /,
    );
    expect(state({ ...realDraft.release, draft: false }, [], false)).toEqual([
      "The release for v0.8.19-alpha.9001 is already published.",
    ]);
    expect(state(realDraft.release, tagAt(FORK_SOURCE), true)).toEqual([
      "The release for v0.8.19-alpha.9001 is still a draft.",
    ]);
    expect(state({ ...realDraft.release, draft: false }, [], true)).toEqual([
      `Tag v0.8.19-alpha.9001 is missing, not the source commit ${FORK_SOURCE}.`,
    ]);
    expect(
      state({ ...realDraft.release, draft: false }, tagAt("b".repeat(40), "tag"), true),
    ).toEqual([
      `Tag v0.8.19-alpha.9001 is a tag at ${"b".repeat(40)}, not the source commit ${FORK_SOURCE}.`,
    ]);
  });
});

// The Android app in a fork release (docs/android.md, "Fork releases"; INA-233's approved part android-in-releases).
describe("the Android release app in a fork release", () => {
  type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> };
  type Job = {
    needs?: string[];
    "runs-on"?: string;
    uses?: string;
    with?: Record<string, unknown>;
    steps?: Step[];
  };
  const jobs = (loadYamlFile(".github/workflows/fork-release.yml") as { jobs: Record<string, Job> })
    .jobs;
  const steps = jobs.android?.steps ?? [];
  const runs = (needle: string) => steps.filter((step) => step.run?.includes(needle));

  it("builds the release app on hosted Ubuntu from the resolved commit, and the bundle waits for it and its checks", () => {
    expect(jobs.android?.["runs-on"]).toBe("ubuntu-24.04");
    expect(jobs.android?.needs).toEqual(["resolve"]);
    expect(steps[0]?.with?.ref).toBe(`\${{ needs.resolve.outputs.source_commit }}`);
    expect(jobs.assemble?.needs).toEqual(
      expect.arrayContaining(["android", "android-update", "android-checks"]),
    );
    expect(jobs["android-checks"]?.uses).toBe("./.github/workflows/android.yml");
    expect(jobs["android-checks"]?.with).toMatchObject({
      ref: `\${{ needs.resolve.outputs.source_commit }}`,
      journeys: true,
    });
  });

  it("builds the release type, signed with the public debug key, named for the release and numbered by the workflow's own tooling", () => {
    const build = runs("assembleRelease");
    expect(build).toHaveLength(1);
    expect(build[0]?.run).toContain('"-Pinfinitary.versionName=$VERSION"');
    expect(build[0]?.run).toContain('"-Pinfinitary.versionCode=$VERSION_CODE"');
    expect(build[0]?.run).toContain("-Pinfinitary.signWith=debug");
    expect(build[0]?.run).not.toMatch(/assembleDebug|bundleRelease/);
    const code = steps.find((step) => step.run?.includes("android-version-code"));
    expect(code?.run).toContain(".release-tooling/scripts/fork-release.ts");
  });

  it("checks the built file with the workflow's own tooling before it is kept", () => {
    const check = runs("check-android");
    expect(check).toHaveLength(1);
    expect(check[0]?.run).toContain(".release-tooling/scripts/fork-release.ts check-android");
    expect(check[0]?.run).toContain(".release-tooling/android/app/debug.keystore");
    expect(check[0]?.run).toContain(".release-tooling/scripts/android-alignment.ts");
    const names = steps.map((step) => step.name);
    expect(names.indexOf("Check the built file")).toBeLessThan(
      names.indexOf("Name the file for the release"),
    );
    expect(names.indexOf("Name the file for the release")).toBeLessThan(
      names.indexOf("Upload the Android release app"),
    );
  });

  it("updates the first file with the very release file the build job kept, on an emulator, before the bundle assembles", () => {
    const update = jobs["android-update"];
    expect(update?.needs).toEqual(["resolve", "android"]);
    const updateSteps = update?.steps ?? [];
    const fetched = updateSteps.find((step) => step.with?.name === "android-release-app");
    expect(fetched?.uses).toMatch(/^actions\/download-artifact@/);
    const emulator = updateSteps.find((step) =>
      step.uses?.startsWith("reactivecircus/android-emulator-runner@"),
    );
    expect(emulator?.with?.script).toContain("node scripts/android-update-check.ts");
    expect(emulator?.with?.script).toContain(
      '--release "$RUNNER_TEMP/fork-android/infinitary-$VERSION-android.apk"',
    );
    const names = updateSteps.map((step) => step.name ?? step.uses ?? "");
    expect(names.findIndex((name) => name.startsWith("Build the first file"))).toBeLessThan(
      names.indexOf("Join with the first file, then update to the release app"),
    );
  });

  it("passes the assembler the file it downloaded after checking its SHA-256, and attaches it to the draft", () => {
    const assembleSteps = jobs.assemble?.steps ?? [];
    const names = assembleSteps.map((step) => step.name);
    expect(names.indexOf("Fetch the Android release app")).toBeLessThan(
      names.indexOf("Verify downloaded Android app against the build job's SHA-256"),
    );
    const assemble = assembleSteps.find((step) => step.run?.includes("fork-release.ts assemble"));
    expect(assemble?.run).toContain(
      `--android-apk "$RUNNER_TEMP/fork-android/infinitary-\${VERSION}-android.apk"`,
    );
    const draft = assembleSteps.find((step) => step.run?.includes("gh release create"));
    expect(draft?.run).toContain(`"$OUT/infinitary-\${VERSION}-android.apk"`);
  });

  it("numbers each release above the one before and above the first file's 1", () => {
    expect(androidVersionCode("0.8.19-alpha.9001")).toBe(8_019_001);
    const releases = [
      "0.8.19-alpha.9001",
      "0.8.19-alpha.9002",
      "0.8.19-alpha.9999",
      "0.8.20-alpha.9001",
      "0.9.0-alpha.9001",
      "1.0.0-alpha.9001",
    ];
    const codes = releases.map(androidVersionCode);
    expect(codes).toEqual([...codes].sort((a, b) => a - b));
    expect(new Set(codes).size).toBe(codes.length);
    expect(Math.min(...codes)).toBeGreaterThan(1);
    // Google Play's ceiling for a version code is 2,100,000,000; the widest version the fields hold fits under it.
    expect(androidVersionCode("20.99.999-alpha.9999")).toBe(2_099_999_999);
    expect(() => androidVersionCode("21.0.0-alpha.9001")).toThrow(
      /beyond what an Android version code holds/,
    );
    expect(() => androidVersionCode("0.8.19-alpha.10000")).toThrow(
      /beyond what an Android version code holds/,
    );
    expect(() => androidVersionCode("0.8.19-alpha.190")).toThrow(/below the fork range/);
    expect(() => androidVersionCode("0.8.19")).toThrow(/Invalid fork release version/);
  });

  describe("what the built file must be", () => {
    const version = "0.8.19-alpha.9001";
    const certificate = "ab".repeat(32);
    const good = {
      version,
      badging: `package: name='${ANDROID_PACKAGE}' versionCode='8019001' versionName='${version}' platformBuildVersionName='16'\nsdkVersion:'29'\n`,
      apksigner: `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nSigner #1 certificate DN: C=US, O=Android, CN=Android Debug\nSigner #1 certificate SHA-256 digest: ${certificate}\n`,
      keystoreCertificate: certificate,
      mapping: { size: 12 },
    };

    it("passes the release app", () => {
      expect(androidApkProblems(good)).toEqual([]);
    });

    it("reads the certificate from the per-scheme lines build-tools 36 prints, with a scheme listed twice counting once", () => {
      // Real apksigner output of the release build in a hosted run (0.8.19-alpha.9001), shortened to its signer lines.
      const real = `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): false\nNumber of signers: 1\nV2 Signer: certificate DN: CN=Android Debug, O=Android, C=US\nV2 Signer: certificate SHA-256 digest: ${certificate}\nV2 Signer: key algorithm: RSA\n`;
      expect(androidApkProblems({ ...good, apksigner: real })).toEqual([]);
      expect(
        androidApkProblems({
          ...good,
          apksigner: `${real}V3 Signer: certificate SHA-256 digest: ${certificate}\n`,
        }),
      ).toEqual([]);
    });

    it("refuses another version, a version code that does not rise, a debuggable file and another package", () => {
      expect(
        androidApkProblems({
          ...good,
          badging: good.badging
            .replace("versionCode='8019001'", "versionCode='1'")
            .replace(`versionName='${version}'`, "versionName='0.0.0'")
            .replace(ANDROID_PACKAGE, "com.example.other")
            .concat("application-debuggable\n"),
        }),
      ).toEqual([
        `The file is package com.example.other, not ${ANDROID_PACKAGE}.`,
        "The file's version code is 1, not 8019001.",
        `The file's version name is 0.0.0, not ${version}.`,
        "The file is debuggable.",
      ]);
    });

    it("refuses a file apksigner rejects, signed by another certificate or by two, and a build with no R8 mapping", () => {
      expect(
        androidApkProblems({
          ...good,
          apksigner: good.apksigner.replace("Verifies", "DOES NOT VERIFY"),
        }),
      ).toEqual(["apksigner does not verify the file's signature."]);
      expect(androidApkProblems({ ...good, keystoreCertificate: "cd".repeat(32) })).toEqual([
        `The file is signed with certificate ${certificate}, not android/app/debug.keystore's ${"cd".repeat(32)}.`,
      ]);
      expect(
        androidApkProblems({
          ...good,
          apksigner: `${good.apksigner.replace("signers: 1", "signers: 2")}Signer #2 certificate SHA-256 digest: ${"cd".repeat(32)}\n`,
        }),
      ).toEqual([
        "The file has 2 signers, not one.",
        `The file is signed with certificate ${certificate}, ${"cd".repeat(32)}, not android/app/debug.keystore's ${certificate}.`,
      ]);
      expect(androidApkProblems({ ...good, mapping: null })).toEqual([
        "The build kept no R8 mapping, so R8 did not shrink the file.",
      ]);
      expect(androidApkProblems({ ...good, mapping: { size: 0 } })).toEqual([
        "The build kept no R8 mapping, so R8 did not shrink the file.",
      ]);
    });
  });

  it("refuses a bundle or draft that lacks the Android file", () => {
    const names = expectedAssetNames(FORK_VERSION);
    const without = realDraft.release.assets.filter((asset) => asset.name !== names.androidApk);
    expect(() =>
      findForkDraft({
        releases: [{ ...realDraft.release, assets: without }],
        version: FORK_VERSION,
      }),
    ).toThrow(`missing ${names.androidApk}`);
  });
});

// A paired Linux computer that keeps an AppImage gets its update from the release's own (docs/alpha.md, "Fork
// releases"), so a release without it leaves that computer behind.
describe("the Linux AppImage in a fork release", () => {
  const workflow = loadYamlFile(".github/workflows/fork-release.yml") as {
    jobs: Record<string, { steps?: { name?: string; run?: string; with?: { path?: string } }[] }>;
  };
  const step = (name: string) => {
    const found = workflow.jobs.assemble?.steps?.find((each) => each.name === name);
    if (!found) throw new Error(`assemble has no step ${name}`);
    return found;
  };

  it("passes the assembler the AppImage from the checked Linux packages and attaches it to the draft", () => {
    const folder = String(step("Fetch and verify Linux x64 packages").with?.path).replace(
      "${{ runner.temp }}",
      "$RUNNER_TEMP",
    );
    const name = expectedAssetNames("${VERSION}").appImage;
    expect(step("Assemble downloads tree, feed, manifest, and SHA256SUMS").run).toContain(
      `--appimage "${folder}/${name}"`,
    );
    expect(step("Create draft GitHub release (build mode only)").run).toContain(`"$OUT/${name}"`);
  });

  it("refuses a draft that lacks the AppImage", () => {
    const names = expectedAssetNames(FORK_VERSION);
    const without = realDraft.release.assets.filter((asset) => asset.name !== names.appImage);
    expect(() =>
      findForkDraft({
        releases: [{ ...realDraft.release, assets: without }],
        version: FORK_VERSION,
      }),
    ).toThrow(`missing ${names.appImage}`);
  });
});

// Each job that runs scripts/fork-release.ts from a sparse checkout of the workflow's own tooling must also
// check out the files that script imports, or the job stops on a missing module.
describe("the release tooling checkouts", () => {
  const workflow = loadYamlFile(".github/workflows/fork-release.yml") as {
    jobs: Record<string, { steps?: { with?: Record<string, unknown> }[] }>;
  };
  const imports = (file: string) =>
    [...read(file).matchAll(/from "\.\.?\/([^"]+\.ts)"/g)].map((m) => m[1]);
  it("lists every local file scripts/fork-release.ts imports wherever it lists the script", () => {
    const wanted = imports("scripts/fork-release.ts");
    expect(wanted).toContain("src/shared/brand.ts");
    let seen = 0;
    for (const [name, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps ?? []) {
        const sparse = String(step.with?.["sparse-checkout"] ?? "")
          .split("\n")
          .map((l) => l.trim());
        if (!sparse.includes("scripts/fork-release.ts")) continue;
        seen += 1;
        for (const file of [...wanted, "packaging/brand.json"]) {
          expect(sparse, `${name} checks out ${file}`).toContain(file);
        }
      }
    }
    expect(seen).toBeGreaterThan(2);
  });
});
