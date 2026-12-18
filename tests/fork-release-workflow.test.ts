import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assembleForkBundle,
  expectedAssetNames,
  isSavedDataSchemaPath,
  resolveForkRelease,
  validateForkReleaseSource,
  validateForkVersion,
  verifyForkBundle,
} from "../scripts/fork-release.ts";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { buildsFileSchema, channelBuildsProblem } from "../src/core/update/releaseBuilds";
import { PUBLIC_RELEASE_NAMES, releaseSource } from "../src/core/update/releaseSource";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { loadYamlFile, workflowString, workflowValue } from "./helpers/releaseWorkflows";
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
    const passed = { resolve: "success", linux: "success", windows: "success" };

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
    writeFileSync(exePath, "synthetic-nsis-payload-for-checksum-test");
    writeFileSync(zipPath, "synthetic-zip-payload-for-checksum-test");

    const manifest = assembleForkBundle({
      version,
      sourceCommit,
      rollbackVersion: "0.8.19-alpha.190",
      rollbackTag: "v0.8.19-alpha.190",
      rollbackCommit,
      debPath,
      windowsExePath: exePath,
      windowsZipPath: zipPath,
      outDir: out,
      forkCommits: [`${sourceCommit} fix(updates): keep fork builds on their release source`],
    });
    expect(manifest.version).toBe(version);
    expect(manifest.rollbackTarget.version).toBe("0.8.19-alpha.190");

    const verified = verifyForkBundle({ dir: out, version, sourceCommit });
    expect(verified).toEqual({ verifiedFiles: 6, version });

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
  });
});
