import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assembleForkBundle,
  expectedAssetNames,
  verifyForkBundle,
} from "../scripts/fork-release.ts";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { buildsFileSchema, channelBuildsProblem } from "../src/core/update/releaseBuilds";
import { PUBLIC_RELEASE_NAMES, releaseSource } from "../src/core/update/releaseSource";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// What a fork release's bundle holds, and who reads it (docs/alpha.md, "Fork releases").

const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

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
      /^\$\{\{ runner\.temp \}\}/,
      "$RUNNER_TEMP",
    );
    const name = expectedAssetNames(["$", "{VERSION}"].join("")).appImage;
    expect(step("Assemble downloads tree, feed, manifest, and SHA256SUMS").run).toContain(
      `--appimage "${folder}/${name}"`,
    );
    expect(step("Create draft GitHub release (build mode only)").run).toContain(`"$OUT/${name}"`);
  });
});
