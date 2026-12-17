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
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// INA-8 / INA-20: fork release workflow and helper contracts on GitHub-hosted runners.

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

function initFixtureRepo(options?: { upstreamReleaseSource?: boolean; addMigration?: boolean }) {
  const dir = scratchDir("fork-release-repo-");
  git(dir, ["init", "-b", "main"]);
  mkdirSync(join(dir, "packaging"), { recursive: true });
  mkdirSync(join(dir, "src/core/storage"), { recursive: true });
  writeFileSync(
    join(dir, "packaging/release-source.json"),
    JSON.stringify({
      repository: "infinitary-labs/infinitary-apps",
      downloadBase: "https://downloads.getinfinitary.com/",
      releasePage: "https://getinfinitary.com/alpha-downloads/",
    }),
  );
  writeFileSync(join(dir, "src/core/storage/migrations.ts"), "export const MIGRATIONS = [1];\n");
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
  writeFileSync(join(dir, "src/core/storage/taskEventStore.ts"), "export const v = 2;\n");
  if (options?.addMigration) {
    writeFileSync(
      join(dir, "src/core/storage/migrations.ts"),
      "export const MIGRATIONS = [1, 2];\n",
    );
  }
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "fix(updates): point fork at its own release source"]);
  const head = git(dir, ["rev-parse", "HEAD"]);
  return { dir, head };
}

describe("fork-release.yml workflow contract", () => {
  const workflow = loadYamlFile(".github/workflows/fork-release.yml") as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, { "runs-on"?: string; permissions?: Record<string, string> }>;
  };

  it("is dispatch-only and runs exclusively on GitHub-hosted ubuntu-24.04 and windows-2025 runners", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const runners = Object.fromEntries(
      Object.entries(workflow.jobs).map(([id, job]) => [id, job["runs-on"]]),
    );
    expect(runners).toEqual({
      resolve: "ubuntu-24.04",
      notes: "ubuntu-24.04",
      "linux-build": "ubuntu-24.04",
      "linux-check": "ubuntu-24.04",
      "windows-build": "windows-2025",
      assemble: "ubuntu-24.04",
    });
    expect(workflow.jobs.assemble?.permissions).toEqual({ contents: "write" });
  });
});

describe("fork release guards and rollback resolution", () => {
  it("accepts only fork alpha versions at or above alpha.9001", () => {
    expect(() => validateForkVersion("0.8.19-alpha.9001")).not.toThrow();
    expect(() => validateForkVersion("0.9.0-alpha.10000")).not.toThrow();
    expect(() => validateForkVersion("0.8.19-alpha.190")).toThrow(/alpha\.9001/);
    expect(() => validateForkVersion("0.8.19")).toThrow(/expected X\.Y\.Z-alpha\.N/);
    expect(() => validateForkVersion("v0.8.19-alpha.9001")).toThrow(/expected X\.Y\.Z-alpha\.N/);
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

  it("identifies saved-data schema and migration files without flagging non-migration stores or tests", () => {
    expect(isSavedDataSchemaPath("src/core/storage/migrations.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/db.ts")).toBe(true);
    expect(isSavedDataSchemaPath("src/core/storage/knowledgeStore.ts")).toBe(true);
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

  it("refuses fork-only saved-data migrations since the upstream rollback target", () => {
    const { dir, head } = initFixtureRepo({ addMigration: true });
    expect(() =>
      resolveForkRelease({
        repo: dir,
        version: "0.8.19-alpha.9001",
        commit: head,
      }),
    ).toThrow(/saved-data schema or migration files changed.*src\/core\/storage\/migrations\.ts/);
  });

  it("refuses commits not on main, existing tags, and upstream release-source", () => {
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
