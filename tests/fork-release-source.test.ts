import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { channelBuildsProblem } from "../src/core/update/releaseBuilds";
import {
  PUBLIC_RELEASE_NAMES,
  publicBuildsUrl,
  releaseSource,
} from "../src/core/update/releaseSource";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { scratchDir } from "./helpers/scratchDirs";

// INA-8: the fork must never offer upstream releases when its feed is missing.
describe("fork release source", () => {
  it("points builds to the fork and its tailnet feed", () => {
    expect(releaseSource.repository).toBe("doitdigital0495/infinitary-apps");
    expect(releaseSource.releasesUrl).toBe(
      "https://github.com/doitdigital0495/infinitary-apps/releases",
    );
    expect(publicBuildsUrl).toBe(
      "https://infinitary-vm.tail1dbb2d.ts.net/feeds/infinitary-builds.json",
    );
  });

  it("offers and resolves a published fork build", async () => {
    const version = "0.8.19-alpha.9002";
    const download = {
      url: `${releaseSource.downloadBase}releases/v${version}/infinitary-${version}-linux-amd64.deb`,
      sha256: "a".repeat(64),
    };
    const feed = {
      schemaVersion: 1,
      channels: {
        alpha: {
          version,
          releaseUrl: releaseSource.releasesUrl,
          sourceCommit: "6fbe74cf75eea8a6983fefc5abea1c474293f5a7",
          systems: { linux: { x64: { deb: download } } },
        },
      },
    };
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(String(input));
      return Response.json(feed);
    };
    const checker = createUpdateChecker({
      currentVersion: "0.8.19-alpha.9001",
      channel: () => "alpha",
      linux: { chip: "x64", package: "deb" },
      fetchImpl,
      openExternal: () => {},
    });
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("fork-release-source-"), "builds"),
      fetchImpl,
    });
    expect(await checker.checkNow()).toMatchObject({
      latestVersion: version,
      updateAvailable: true,
    });
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" })).toEqual(
      download,
    );
    expect(requests).toEqual([publicBuildsUrl, publicBuildsUrl]);
  });

  it("keeps a checked build available while the fork feed is offline", async () => {
    const version = "0.8.19-alpha.9001";
    const dir = scratchDir("fork-offline-build-");
    const folder = join(dir, version, "windows-x64");
    const file = join(folder, "Infinitary.zip");
    const bytes = Buffer.from("previously checked fork build");
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(`${file}.sha256`, `${sha256}\n`);
    const published = new PublishedBuilds({
      version,
      dir,
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
    });
    expect(await published.get({ system: "windows", chip: "x64", kind: "zip" })).toEqual({
      path: file,
      sha256,
    });
  });

  it("opens the fork releases page when its feed is offline", async () => {
    const opened: string[] = [];
    const checker = createUpdateChecker({
      currentVersion: "0.8.19-alpha.9001",
      channel: () => "alpha",
      linux: { chip: "x64", package: "deb" },
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
      openExternal: (url) => {
        opened.push(url);
      },
    });
    await checker.checkNow();
    await checker.openReleasePage();
    expect(opened).toEqual([releaseSource.releasesUrl]);
  });

  for (const failure of ["offline", "missing"] as const) {
    it(`does not ask upstream for an update when the fork feed is ${failure}`, async () => {
      const requests: string[] = [];
      const checker = createUpdateChecker({
        currentVersion: "0.8.19-alpha.9001",
        channel: () => "alpha",
        linux: { chip: "x64", package: "deb" },
        fetchImpl: async (input) => {
          requests.push(String(input));
          if (failure === "offline") throw new TypeError("offline");
          return new Response("missing", { status: 404 });
        },
        openExternal: () => {},
      });
      const status = await checker.checkNow();
      expect(status.updateAvailable).not.toBe(true);
      expect(requests).toEqual([publicBuildsUrl]);
    });

    it(`does not ask upstream for an exact build when the fork feed is ${failure}`, async () => {
      const requests: string[] = [];
      const published = new PublishedBuilds({
        version: "0.8.19-alpha.9001",
        dir: join(scratchDir("fork-release-source-"), "builds"),
        fetchImpl: async (input) => {
          requests.push(String(input));
          if (failure === "offline") throw new TypeError("offline");
          return new Response("missing", { status: 404 });
        },
      });
      const lookup = published.downloadFor({ system: "linux", chip: "x64", kind: "deb" });
      if (failure === "offline") {
        await expect(lookup).rejects.toThrow("could not be reached");
        expect(requests).toEqual([publicBuildsUrl]);
      } else {
        await expect(lookup).resolves.toBeNull();
        expect(requests).toEqual([
          publicBuildsUrl,
          `${releaseSource.downloadBase}releases/v0.8.19-alpha.9001/infinitary-0.8.19-alpha.9001-linux-amd64.deb.sha256`,
        ]);
      }
    });
  }
});

// The fork's name moved to a new repository; a build that knows both release pages still reads a feed that names either.
describe("the release page a feed names", () => {
  const version = "0.8.19-alpha.9001";
  const base = `${releaseSource.downloadBase}releases/v${version}/`;
  const sha256 = "a".repeat(64);
  const feedFor = (releaseUrl: string) => ({
    version,
    releaseUrl,
    sourceCommit: "da97bf089ff8bb442ff793005fba25d3667cb1ee",
    systems: {
      linux: {
        x64: { deb: { url: `${base}infinitary-${version}-linux-amd64.deb`, sha256 } },
      },
    },
  });
  const problem = (releaseUrl: string) =>
    channelBuildsProblem("alpha", feedFor(releaseUrl) as never, PUBLIC_RELEASE_NAMES);

  it("accepts the former fork release page and the new one, and refuses another repository's", () => {
    expect(problem("https://github.com/doitdigital0495/infinitary-apps/releases")).toBeNull();
    expect(problem("https://github.com/doitdigital0495/miko-crew/releases")).toBeNull();
    expect(problem("https://github.com/someone-else/infinitary-apps/releases")).toMatch(
      /release page is not the tap's/,
    );
  });
});
