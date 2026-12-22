import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assembleForkBundle, expectedAssetNames } from "../scripts/fork-release.ts";
import { hostEnv } from "../src/core/hostEnv";
import { scratchDir } from "./helpers/scratchDirs";

// infra/home-feed/sync.sh and check.sh against a local stand-in for GitHub's
// releases API, serving bundles that scripts/fork-release.ts assembles (the
// release run's own code path). INA-8's home-feed part: mirror published
// releases, check each against its SHA256SUMS, keep the newest three, and
// never serve a half-written or tampered tree.
vi.setConfig({ testTimeout: 30_000 });

const run = promisify(execFile);
const SCRIPTS = join(process.cwd(), "infra/home-feed");
const REPO = "fork-owner/infinitary-apps";
const SOURCE_COMMIT = "da97bf089ff8bb442ff793005fba25d3667cb1ee";
const ROLLBACK_COMMIT = "6fbe74cf75eea8a6983fefc5abea1c474293f5a7";

type Bundle = Map<string, Buffer>;

function sha(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildBundle(version: string): Bundle {
  const names = expectedAssetNames(version);
  const root = scratchDir("inf-home-feed-bundle-");
  const inputs = join(root, "in");
  const out = join(root, "out");
  mkdirSync(inputs);
  writeFileSync(join(inputs, names.deb), `deb payload ${version}`.repeat(500));
  writeFileSync(join(inputs, names.appImage), `appimage payload ${version}`.repeat(500));
  writeFileSync(join(inputs, names.windowsExe), `exe payload ${version}`.repeat(500));
  writeFileSync(join(inputs, names.windowsZip), `zip payload ${version}`.repeat(500));
  writeFileSync(join(inputs, names.androidApk), `apk payload ${version}`.repeat(500));
  assembleForkBundle({
    version,
    sourceCommit: SOURCE_COMMIT,
    rollbackVersion: "0.8.19-alpha.190",
    rollbackTag: "v0.8.19-alpha.190",
    rollbackCommit: ROLLBACK_COMMIT,
    debPath: join(inputs, names.deb),
    appImagePath: join(inputs, names.appImage),
    windowsExePath: join(inputs, names.windowsExe),
    windowsZipPath: join(inputs, names.windowsZip),
    androidApkPath: join(inputs, names.androidApk),
    outDir: out,
    buildRun: { id: 50304474747, attempt: 1 },
    windowsChecks: "hosted",
  });
  return new Map(readdirSync(out).map((name) => [name, readFileSync(join(out, name))]));
}

// Rewrites SHA256SUMS and the manifest so they agree with the bundle's files,
// leaving only what the caller changed on purpose to disagree.
function resign(bundle: Bundle, skip: string[] = []) {
  const manifestName = "fork-release-manifest.json";
  const manifest = JSON.parse(String(bundle.get(manifestName)));
  for (const file of manifest.files) {
    if (!skip.includes(file.name)) file.sha256 = sha(bundle.get(file.name) as Buffer);
  }
  bundle.set(manifestName, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  signSums(bundle);
}

function signSums(bundle: Bundle) {
  const lines = [...bundle.keys()]
    .filter((name) => name !== "SHA256SUMS")
    .sort()
    .map((name) => `${sha(bundle.get(name) as Buffer)}  ${name}`);
  bundle.set("SHA256SUMS", Buffer.from(`${lines.join("\n")}\n`));
}

// Unpacks a bundle's downloads archive, lets the caller change the tree, packs
// it again and re-signs everything except the files named in skip.
async function repack(
  bundle: Bundle,
  version: string,
  change: (tree: string) => void,
  skip: string[] = [],
) {
  const archiveName = `infinitary-${version}-downloads.tar.gz`;
  const work = scratchDir("inf-home-feed-repack-");
  writeFileSync(join(work, "a.tgz"), bundle.get(archiveName) as Buffer);
  await run("tar", ["-xzf", join(work, "a.tgz"), "-C", work]);
  change(work);
  await run("tar", ["-czf", join(work, "b.tgz"), "-C", work, "feeds", "releases"]);
  bundle.set(archiveName, readFileSync(join(work, "b.tgz")));
  resign(bundle, skip);
}

function treeDigest(root: string): string {
  const lines: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        lines.push(`d ${relative(root, full)}`);
        walk(full);
      } else lines.push(`f ${relative(root, full)} ${sha(readFileSync(full))}`);
    }
  };
  walk(root);
  return lines.join("\n");
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

async function standIn() {
  const releases: { tag_name: string; draft: boolean }[] = [];
  const bundles = new Map<string, Bundle>();
  const archiveRequests: string[] = [];
  const hold = { archive: false };
  const served = { root: "" };
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.startsWith(`/repos/${REPO}/releases`)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(releases));
      return;
    }
    if (url === "/other/feeds/infinitary-builds.json") {
      res.end("{}"); // a feed that is not the folder's
      return;
    }
    if (url.startsWith("/served/") && existsSync(join(served.root, url.slice(8)))) {
      res.end(readFileSync(join(served.root, url.slice(8))));
      return;
    }
    const m = /^\/dl\/(v[^/]+)\/([^/]+)$/.exec(url);
    const body = m && bundles.get(m[1] as string)?.get(m[2] as string);
    if (!body) {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (m[2]?.endsWith(".tar.gz")) {
      archiveRequests.push(m[1] as string);
      if (hold.archive) {
        res.write(body.subarray(0, 10));
        return; // never ends: the sync is killed meanwhile
      }
    }
    res.end(body);
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = join(scratchDir("inf-home-feed-base-"), "infinitary-fork");
  served.root = join(base, "downloads");
  const env = {
    ...hostEnv(),
    HOME_FEED_REPO: REPO,
    HOME_FEED_BASE: base,
    HOME_FEED_API: origin,
    HOME_FEED_DOWNLOAD_PREFIX: `${origin}/dl/`,
    HOME_FEED_PROTO: "=http",
    HOME_FEED_NO_SYSTEMD: "1",
  };
  const publish = (version: string, draft = false) => {
    releases.unshift({ tag_name: `v${version}`, draft });
    bundles.set(`v${version}`, buildBundle(version));
  };
  const sh = async (script: string, args: string[] = []) => {
    try {
      const { stdout, stderr } = await run("bash", [join(SCRIPTS, script), ...args], { env });
      return { code: 0, out: stdout + stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, out: failed.stdout + failed.stderr };
    }
  };
  return {
    origin,
    releases,
    bundles,
    base,
    root: join(base, "downloads"),
    publish,
    sh,
    hold,
    archiveRequests,
    env,
  };
}

// The scripts use setsid, flock and GNU realpath and sha256sum: Linux only.
describe.runIf(process.platform === "linux")("home feed sync", () => {
  it("unpacks a published release, skips a draft, and the check passes", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    home.publish("0.8.19-alpha.9002", true);
    // an upstream-shaped alpha, which the release workflow never builds as a fork version
    home.releases.unshift({ tag_name: "v0.8.19-alpha.190", draft: false });

    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(0);

    expect(readdirSync(join(home.root, "releases"))).toEqual(["v0.8.19-alpha.9001"]);
    const names = expectedAssetNames("0.8.19-alpha.9001");
    expect(readdirSync(join(home.root, "releases/v0.8.19-alpha.9001")).sort()).toEqual(
      [names.deb, names.appImage, names.windowsExe, names.windowsZip]
        .flatMap((name) => [name, `${name}.sha256`])
        .sort(),
    );
    const bundle = home.bundles.get("v0.8.19-alpha.9001") as Bundle;
    expect(readFileSync(join(home.root, "feeds/infinitary-builds.json"))).toEqual(
      bundle.get("infinitary-builds.json"),
    );
    expect(home.archiveRequests).toEqual(["v0.8.19-alpha.9001"]);

    const check = await home.sh("check.sh");
    expect(check.out).toContain("ok:   feed names 0.8.19-alpha.9001");
    expect(check.out).toContain(
      "ok:   the Android file is v0.8.19-alpha.9001's, as its SHA256SUMS lists it",
    );
    expect(check.code).toBe(0);
  });

  it("mirrors a release made before the rename under its Infinitary names, and one made after under the name setting's", async () => {
    const home = await standIn();
    const version = "0.8.19-alpha.9001";
    const now = expectedAssetNames(version);
    const before = expectedAssetNames(version, "previous");
    expect(now.windowsExe).toBe(`Miko-Crew-${version}-windows-x64-setup.exe`);
    expect(now.deb).toBe(`infinitary-${version}-linux-amd64.deb`);
    home.releases.unshift({ tag_name: `v${version}`, draft: false });
    const bundle = buildBundle(version);
    const renamed: [string, string][] = [
      [now.windowsExe, before.windowsExe],
      [now.windowsZip, before.windowsZip],
    ];
    const rename = (text: string) =>
      renamed.reduce((out, [from, to]) => out.replaceAll(from, to), text);
    await repack(bundle, version, (tree) => {
      const folder = join(tree, "releases", `v${version}`);
      for (const [from, to] of renamed) {
        writeFileSync(join(folder, to), readFileSync(join(folder, from)));
        writeFileSync(
          join(folder, `${to}.sha256`),
          rename(String(readFileSync(join(folder, `${from}.sha256`)))),
        );
        rmSync(join(folder, from));
        rmSync(join(folder, `${from}.sha256`));
      }
      const feed = join(tree, "feeds/infinitary-builds.json");
      writeFileSync(feed, rename(String(readFileSync(feed))));
      bundle.set("infinitary-builds.json", readFileSync(feed));
    });
    for (const [from, to] of renamed) {
      bundle.set(to, bundle.get(from) as Buffer);
      bundle.delete(from);
    }
    const manifest = JSON.parse(rename(String(bundle.get("fork-release-manifest.json"))));
    bundle.set("fork-release-manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
    resign(bundle);
    home.bundles.set(`v${version}`, bundle);

    const synced = await home.sh("sync.sh");
    expect(synced.out).toContain(`Installed v${version}`);
    expect(synced.code).toBe(0);
    expect(readdirSync(join(home.root, "releases", `v${version}`)).sort()).toEqual(
      [before.deb, before.appImage, before.windowsExe, before.windowsZip]
        .flatMap((name) => [name, `${name}.sha256`])
        .sort(),
    );

    // The same release with a package under one generation's name and the rest under the other's is refused.
    const mixed = buildBundle("0.8.19-alpha.9002");
    const mixedNames = expectedAssetNames("0.8.19-alpha.9002", "previous");
    mixed.set(
      mixedNames.windowsZip,
      mixed.get(expectedAssetNames("0.8.19-alpha.9002").windowsZip) as Buffer,
    );
    mixed.delete(expectedAssetNames("0.8.19-alpha.9002").windowsZip);
    mixed.set(
      "fork-release-manifest.json",
      Buffer.from(
        String(mixed.get("fork-release-manifest.json")).replaceAll(
          expectedAssetNames("0.8.19-alpha.9002").windowsZip,
          mixedNames.windowsZip,
        ),
      ),
    );
    resign(mixed);
    home.releases.unshift({ tag_name: "v0.8.19-alpha.9002", draft: false });
    home.bundles.set("v0.8.19-alpha.9002", mixed);
    const refused = await home.sh("sync.sh");
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("Refused v0.8.19-alpha.9002");
    expect(readdirSync(join(home.root, "releases"))).toEqual([`v${version}`]);
  });

  // A paired Linux computer that keeps an AppImage updates from it (docs/alpha.md, "Fork releases").
  describe("the Linux AppImage", () => {
    const earlier = "0.8.19-alpha.9001";
    const later = "0.8.19-alpha.9002";
    const appImage = (version: string) => expectedAssetNames(version).appImage;
    const dropFromTree = (version: string) => (tree: string) => {
      rmSync(join(tree, `releases/v${version}`, appImage(version)));
      rmSync(join(tree, `releases/v${version}`, `${appImage(version)}.sha256`));
    };
    const dropFromFeed = (bundle: Bundle) => (tree: string) => {
      const path = join(tree, "feeds/infinitary-builds.json");
      const feed = JSON.parse(readFileSync(path, "utf8"));
      delete feed.channels.alpha.systems.linux.x64.appimage;
      writeFileSync(path, `${JSON.stringify(feed, null, 2)}\n`);
      bundle.set("infinitary-builds.json", readFileSync(path));
    };
    const unlist = (bundle: Bundle, version: string) => {
      const manifest = JSON.parse(String(bundle.get("fork-release-manifest.json")));
      manifest.files = manifest.files.filter(
        (file: { name: string }) => file.name !== appImage(version),
      );
      bundle.set("fork-release-manifest.json", Buffer.from(JSON.stringify(manifest)));
      bundle.delete(appImage(version));
    };
    // A release as the workflow built it before the AppImage joined.
    const withoutAppImage = async (bundle: Bundle, version: string) => {
      unlist(bundle, version);
      await repack(bundle, version, (tree) => {
        dropFromTree(version)(tree);
        dropFromFeed(bundle)(tree);
      });
    };

    it("serves the release's AppImage and .sha256 beside a release built before it joined", async () => {
      const home = await standIn();
      home.publish(earlier);
      await withoutAppImage(home.bundles.get(`v${earlier}`) as Bundle, earlier);
      const first = await home.sh("sync.sh");
      expect(first.out).toContain(`Installed v${earlier}`);
      expect(first.code).toBe(0);
      expect(readdirSync(join(home.root, `releases/v${earlier}`))).toHaveLength(6);
      expect((await home.sh("check.sh")).out).toContain(`ok:   v${earlier} holds 3 checked files`);

      home.publish(later);
      expect((await home.sh("sync.sh")).code).toBe(0);
      const folder = join(home.root, `releases/v${later}`);
      const bytes = (home.bundles.get(`v${later}`) as Bundle).get(appImage(later)) as Buffer;
      expect(readFileSync(join(folder, appImage(later)))).toEqual(bytes);
      expect(readFileSync(join(folder, `${appImage(later)}.sha256`), "utf8")).toBe(
        `${sha(bytes)}  ${appImage(later)}\n`,
      );
      const check = await home.sh("check.sh");
      expect(check.out).toContain(`ok:   v${earlier} holds 3 checked files`);
      expect(check.out).toContain(`ok:   v${later} holds 4 checked files`);
      expect(check.code).toBe(0);

      rmSync(join(folder, appImage(later)));
      rmSync(join(folder, `${appImage(later)}.sha256`));
      const missing = await home.sh("check.sh");
      expect(missing.out).toContain(`FAIL: v${later} has 3 sidecars, expected 4`);
      expect(missing.code).toBe(1);
    });

    it.each<[string, (bundle: Bundle) => Promise<void> | void, string]>([
      [
        "whose AppImage differs from SHA256SUMS",
        (bundle) =>
          repack(bundle, later, (tree) =>
            writeFileSync(join(tree, `releases/v${later}`, appImage(later)), "changed"),
          ),
        `${appImage(later)} does not match SHA256SUMS`,
      ],
      [
        "whose archive lacks the AppImage SHA256SUMS lists",
        (bundle) => repack(bundle, later, dropFromTree(later)),
        "the archive holds other paths",
      ],
      [
        "whose archive holds an AppImage SHA256SUMS does not list",
        (bundle) => {
          unlist(bundle, later);
          resign(bundle);
        },
        "the archive holds other paths",
      ],
      [
        "whose feed leaves out the AppImage SHA256SUMS lists",
        (bundle) => repack(bundle, later, dropFromFeed(bundle)),
        "the feed does not match this release",
      ],
      [
        "whose feed names an AppImage SHA256SUMS does not list",
        async (bundle) => {
          unlist(bundle, later);
          await repack(bundle, later, dropFromTree(later));
        },
        "the feed does not match this release",
      ],
      [
        "whose manifest leaves out the AppImage SHA256SUMS lists",
        (bundle) => {
          const bytes = bundle.get(appImage(later)) as Buffer;
          unlist(bundle, later);
          bundle.set(appImage(later), bytes);
          resign(bundle);
        },
        "the manifest does not list the archive and packages",
      ],
    ])(
      "refuses a release %s and leaves everything served as it was",
      async (_what, change, why) => {
        const home = await standIn();
        home.publish(earlier);
        expect((await home.sh("sync.sh")).code).toBe(0);
        const before = treeDigest(home.root);
        home.publish(later);
        await change(home.bundles.get(`v${later}`) as Bundle);
        const refused = await home.sh("sync.sh");
        expect(refused.out).toContain(`Refused v${later}: ${why}`);
        expect(refused.code).toBe(1);
        expect(treeDigest(home.root)).toBe(before);
      },
    );
  });

  // docs/android.md, "Fork releases": the home serves the phone app's file at android/infinitary.apk.
  describe("the Android file", () => {
    const first = "0.8.19-alpha.9001";
    const second = "0.8.19-alpha.9002";
    const apkOf = (home: Awaited<ReturnType<typeof standIn>>, version: string) =>
      (home.bundles.get(`v${version}`) as Bundle).get(
        expectedAssetNames(version).androidApk,
      ) as Buffer;
    const served = (home: Awaited<ReturnType<typeof standIn>>) =>
      join(home.root, "android/infinitary.apk");
    const handPlace = (home: Awaited<ReturnType<typeof standIn>>) => {
      mkdirSync(join(home.root, "android"), { recursive: true });
      writeFileSync(served(home), "the first file, placed by hand");
      writeFileSync(
        `${served(home)}.sha256`,
        `${sha("the first file, placed by hand")}  infinitary.apk\n`,
      );
    };
    // A release built before the app joined the releases: its SHA256SUMS and manifest list no Android file.
    const withoutAndroid = (home: Awaited<ReturnType<typeof standIn>>, version: string) => {
      const bundle = home.bundles.get(`v${version}`) as Bundle;
      const name = expectedAssetNames(version).androidApk;
      bundle.delete(name);
      const manifest = JSON.parse(String(bundle.get("fork-release-manifest.json")));
      manifest.files = manifest.files.filter((file: { name: string }) => file.name !== name);
      bundle.set(
        "fork-release-manifest.json",
        Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
      );
      signSums(bundle);
    };

    it("replaces the hand-placed file by rename with the release's, checked against SHA256SUMS", async () => {
      const home = await standIn();
      handPlace(home);
      const before = statSync(served(home)).ino;
      home.publish(first);
      expect((await home.sh("sync.sh")).code).toBe(0);
      expect(readFileSync(served(home))).toEqual(apkOf(home, first));
      expect(readFileSync(`${served(home)}.sha256`, "utf8")).toBe(
        `${sha(apkOf(home, first))}  infinitary.apk\n`,
      );
      expect(statSync(served(home)).ino).not.toBe(before);
      expect(
        readdirSync(join(home.root, "releases", `v${first}`)).some((name) => name.endsWith(".apk")),
      ).toBe(false);
      expect(readdirSync(join(home.base, "staging"))).toEqual([]);
      const check = await home.sh("check.sh", ["--url", `${home.origin}/served/`]);
      expect(check.out).toContain("ok:   served Android file equals the folder's");
      expect(check.code).toBe(0);
    });

    it("serves the newest release's file and never an older one retried later", async () => {
      const home = await standIn();
      home.publish(second);
      expect((await home.sh("sync.sh")).code).toBe(0);
      home.publish(first);
      expect((await home.sh("sync.sh")).code).toBe(0);
      expect(readdirSync(join(home.root, "releases")).sort()).toEqual([`v${first}`, `v${second}`]);
      expect(readFileSync(served(home))).toEqual(apkOf(home, second));
    });

    it("refuses a release whose Android file differs from SHA256SUMS and leaves everything served as it was", async () => {
      const home = await standIn();
      handPlace(home);
      home.publish(first);
      (home.bundles.get(`v${first}`) as Bundle).set(
        expectedAssetNames(first).androidApk,
        Buffer.from("a fake app"),
      );
      const synced = await home.sh("sync.sh");
      expect(synced.code).toBe(1);
      expect(synced.out).toContain(`infinitary-${first}-android.apk does not match SHA256SUMS`);
      expect(readFileSync(served(home), "utf8")).toBe("the first file, placed by hand");
      expect(existsSync(join(home.root, "releases", `v${first}`))).toBe(false);
      expect(readdirSync(join(home.root, "feeds"))).toEqual([]);
      expect(readdirSync(join(home.base, "staging"))).toEqual([]);
    });

    it("refuses a release whose SHA256SUMS lists an Android file its manifest does not", async () => {
      const home = await standIn();
      home.publish(first);
      const bundle = home.bundles.get(`v${first}`) as Bundle;
      const manifest = JSON.parse(String(bundle.get("fork-release-manifest.json")));
      manifest.files = manifest.files.filter(
        (file: { name: string }) => !file.name.endsWith(".apk"),
      );
      bundle.set("fork-release-manifest.json", Buffer.from(JSON.stringify(manifest)));
      signSums(bundle);
      const synced = await home.sh("sync.sh");
      expect(synced.code).toBe(1);
      expect(synced.out).toContain(
        "the manifest does not list infinitary-0.8.19-alpha.9001-android.apk",
      );
      expect(existsSync(join(home.root, "releases", `v${first}`))).toBe(false);
      expect(existsSync(served(home))).toBe(false);
    });

    it("leaves the served file alone for a release built before the app joined the releases", async () => {
      const home = await standIn();
      handPlace(home);
      home.publish(first);
      withoutAndroid(home, first);
      expect((await home.sh("sync.sh")).code).toBe(0);
      expect(readFileSync(served(home), "utf8")).toBe("the first file, placed by hand");
      const check = await home.sh("check.sh");
      expect(check.out).toContain("ok:   the Android file was placed by hand, not by a sync");
      expect(check.code).toBe(0);
    });

    it("fails the check on a missing file, a file its sidecar does not name, and bytes SHA256SUMS does not list", async () => {
      const home = await standIn();
      home.publish(first);
      expect((await home.sh("sync.sh")).code).toBe(0);

      writeFileSync(served(home), "changed after the sync");
      const changed = await home.sh("check.sh");
      expect(changed.code).toBe(1);
      expect(changed.out).toContain("FAIL: the Android file does not match its sidecar");

      writeFileSync(served(home), "a consistent fake");
      writeFileSync(`${served(home)}.sha256`, `${sha("a consistent fake")}  infinitary.apk\n`);
      const fake = await home.sh("check.sh");
      expect(fake.code).toBe(1);
      expect(fake.out).toContain(
        `FAIL: the Android file is not the one v${first}'s SHA256SUMS lists`,
      );

      rmSync(served(home));
      const missing = await home.sh("check.sh");
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("FAIL: no Android file at");
    });
  });

  it("keeps the newest three versions and points the feed at the newest", async () => {
    const home = await standIn();
    // Published out of order: the newest three are chosen by version, not by release date.
    for (const n of [9003, 9001, 9004, 9002]) home.publish(`0.8.19-alpha.${n}`);
    expect((await home.sh("sync.sh")).code).toBe(0);
    expect(readdirSync(join(home.root, "releases")).sort()).toEqual([
      "v0.8.19-alpha.9002",
      "v0.8.19-alpha.9003",
      "v0.8.19-alpha.9004",
    ]);
    const feed = JSON.parse(readFileSync(join(home.root, "feeds/infinitary-builds.json"), "utf8"));
    expect(feed.channels.alpha.version).toBe("0.8.19-alpha.9004");

    home.publish("0.8.19-alpha.9005");
    expect((await home.sh("sync.sh")).code).toBe(0);
    expect(readdirSync(join(home.root, "releases")).sort()).toEqual([
      "v0.8.19-alpha.9003",
      "v0.8.19-alpha.9004",
      "v0.8.19-alpha.9005",
    ]);
    expect((await home.sh("check.sh")).code).toBe(0);
    const before = home.archiveRequests.length;
    expect((await home.sh("sync.sh")).code).toBe(0);
    expect(home.archiveRequests.length).toBe(before);
  });

  it("refuses an archive that differs from SHA256SUMS and leaves the folder as it was", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);
    const before = treeDigest(home.root);

    home.publish("0.8.19-alpha.9002");
    const bundle = home.bundles.get("v0.8.19-alpha.9002") as Bundle;
    const archive = bundle.get("infinitary-0.8.19-alpha.9002-downloads.tar.gz") as Buffer;
    archive[archive.length - 20] = (archive[archive.length - 20] as number) ^ 0xff;

    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("does not match SHA256SUMS");
    expect(treeDigest(home.root)).toBe(before);
    expect(readdirSync(join(home.base, "staging"))).toEqual([]);
  });

  it("refuses a release whose inner file differs from SHA256SUMS even when the archive is re-signed", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);
    const before = treeDigest(home.root);

    home.publish("0.8.19-alpha.9002");
    const bundle = home.bundles.get("v0.8.19-alpha.9002") as Bundle;
    const version = "0.8.19-alpha.9002";
    // Re-pack with a different .deb and re-sign everything except the deb's own
    // manifest entry: the archive hash now agrees, the deb does not.
    await repack(
      bundle,
      version,
      (tree) =>
        writeFileSync(
          join(tree, `releases/v${version}/${expectedAssetNames(version).deb}`),
          "a different package",
        ),
      [expectedAssetNames(version).deb],
    );

    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("does not match SHA256SUMS");
    expect(treeDigest(home.root)).toBe(before);
  });

  it("refuses an archive that carries a path outside feeds/ and releases/v<version>/", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    const bundle = home.bundles.get("v0.8.19-alpha.9001") as Bundle;
    const version = "0.8.19-alpha.9001";
    await repack(bundle, version, (tree) => writeFileSync(join(tree, "feeds/extra.json"), "{}"));

    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("other paths");
    expect(existsSync(join(home.root, "releases/v0.8.19-alpha.9001"))).toBe(false);
    expect(readdirSync(join(home.root, "feeds"))).toEqual([]);
  });

  it("refuses an archive holding a hidden folder, even re-signed", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    await repack(home.bundles.get("v0.8.19-alpha.9001") as Bundle, "0.8.19-alpha.9001", (tree) =>
      mkdirSync(join(tree, "releases/v0.8.19-alpha.9001/.hidden")),
    );
    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("other folders");
    expect(existsSync(join(home.root, "releases/v0.8.19-alpha.9001"))).toBe(false);
  });

  it("refuses an unpacked feed that differs from SHA256SUMS and a sidecar with extra newlines", async () => {
    const version = "0.8.19-alpha.9001";
    const home = await standIn();
    home.publish(version);
    await repack(home.bundles.get(`v${version}`) as Bundle, version, (tree) => {
      const feed = join(tree, "feeds/infinitary-builds.json");
      writeFileSync(feed, `${readFileSync(feed, "utf8")}\n`);
    });
    const feedRefused = await home.sh("sync.sh");
    expect(feedRefused.code).toBe(1);
    expect(feedRefused.out).toContain("the feed does not match SHA256SUMS");

    const other = await standIn();
    other.publish(version);
    await repack(other.bundles.get(`v${version}`) as Bundle, version, (tree) => {
      const sidecar = join(tree, `releases/v${version}/${expectedAssetNames(version).deb}.sha256`);
      writeFileSync(sidecar, `${readFileSync(sidecar, "utf8")}\n`);
    });
    const sidecarRefused = await other.sh("sync.sh");
    expect(sidecarRefused.code).toBe(1);
    expect(sidecarRefused.out).toContain(".sha256 does not match SHA256SUMS");
    expect(existsSync(join(other.root, "releases", `v${version}`))).toBe(false);
  });

  it("refuses a manifest with no files, a short digest, or a disagreeing digest", async () => {
    const version = "0.8.19-alpha.9001";
    const edits: [string, (manifest: { files: { sha256: string }[] }) => void][] = [
      [
        "does not list",
        (m) => {
          m.files = [];
        },
      ],
      [
        "does not list",
        (m) => {
          (m.files[0] as { sha256: string }).sha256 = "abc";
        },
      ],
      [
        "disagree on",
        (m) => {
          (m.files[0] as { sha256: string }).sha256 = "0".repeat(64);
        },
      ],
    ];
    for (const [message, edit] of edits) {
      const home = await standIn();
      home.publish(version);
      const bundle = home.bundles.get(`v${version}`) as Bundle;
      const manifest = JSON.parse(String(bundle.get("fork-release-manifest.json")));
      edit(manifest);
      bundle.set("fork-release-manifest.json", Buffer.from(JSON.stringify(manifest)));
      signSums(bundle);
      const synced = await home.sh("sync.sh");
      expect(synced.code, message).toBe(1);
      expect(synced.out, message).toContain(message);
      expect(existsSync(join(home.root, "releases", `v${version}`)), message).toBe(false);
    }
  });

  it("skips a tag with a leading zero and checks a final SHA256SUMS line with no newline", async () => {
    const home = await standIn();
    home.releases.unshift({ tag_name: "v0.8.19-alpha.09002", draft: false });
    home.publish("0.8.19-alpha.9001");
    const bundle = home.bundles.get("v0.8.19-alpha.9001") as Bundle;
    const sums = String(bundle.get("SHA256SUMS")).trimEnd().split("\n");
    sums[sums.length - 1] = `not-a-digest  ${sums[sums.length - 1]?.slice(66)}`;
    bundle.set("SHA256SUMS", Buffer.from(sums.join("\n")));
    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("malformed SHA256SUMS line");
    expect(home.archiveRequests).toEqual(["v0.8.19-alpha.9001"]);
  });

  it("still installs a good release when a sibling release is refused", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    home.publish("0.8.19-alpha.9002");
    const bad = home.bundles.get("v0.8.19-alpha.9002") as Bundle;
    bad.set("SHA256SUMS", Buffer.from("not a sums file\n"));
    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(readdirSync(join(home.root, "releases"))).toEqual(["v0.8.19-alpha.9001"]);
    expect(
      JSON.parse(readFileSync(join(home.root, "feeds/infinitary-builds.json"), "utf8")).channels
        .alpha.version,
    ).toBe("0.8.19-alpha.9001");
    const check = await home.sh("check.sh");
    expect(check.code).toBe(1);
    expect(check.out).toContain("FAIL: last sync refused: 0.8.19-alpha.9002");
  });

  it("leaves the served folder as it was when a sync is killed mid-download", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);
    const before = treeDigest(home.root);

    home.publish("0.8.19-alpha.9002");
    home.hold.archive = true;
    // setsid gives a process group that stands in for the service's cgroup, which systemd kills whole.
    const child = execFile("setsid", ["bash", join(SCRIPTS, "sync.sh")], { env: home.env });
    await vi.waitFor(() => expect(home.archiveRequests).toContain("v0.8.19-alpha.9002"));
    process.kill(-(child.pid as number), "SIGKILL");
    await vi.waitFor(() => expect(child.exitCode ?? child.signalCode).not.toBeNull());
    expect(treeDigest(home.root)).toBe(before);

    home.hold.archive = false;
    expect((await home.sh("sync.sh")).code).toBe(0);
    expect(readdirSync(join(home.root, "releases")).sort()).toEqual([
      "v0.8.19-alpha.9001",
      "v0.8.19-alpha.9002",
    ]);
  });

  it("changes nothing and fails when GitHub cannot be read", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);
    const before = treeDigest(home.root);
    const dead = { ...home.env, HOME_FEED_API: "http://127.0.0.1:9" };
    const result = await run("bash", [join(SCRIPTS, "sync.sh")], { env: dead }).then(
      () => 0,
      (error: { code: number }) => error.code,
    );
    expect(result).toBe(1);
    expect(treeDigest(home.root)).toBe(before);
  });

  it("refuses a base folder inside the app's data folder", async () => {
    const home = await standIn();
    const scratchHome = scratchDir("inf-home-feed-home-");
    const base = join(scratchHome, ".config/infinitary/feed");
    const env = {
      ...home.env,
      HOME: scratchHome,
      XDG_CONFIG_HOME: join(scratchHome, ".config"),
      HOME_FEED_BASE: base,
    };
    const code = await run("bash", [join(SCRIPTS, "sync.sh")], { env }).then(
      () => 0,
      (error: { code: number }) => error.code,
    );
    expect(code).toBe(2);
    expect(existsSync(join(base, "downloads"))).toBe(false);
  });
});

describe.runIf(process.platform === "linux")("home feed check", () => {
  it("reads the feed through a served address and fails on a missing or different one", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);

    const good = await home.sh("check.sh", ["--url", `${home.origin}/served/`]);
    expect(good.out).toContain("ok:   served feed equals the folder's");
    expect(good.code).toBe(0);

    const missing = await home.sh("check.sh", ["--url", `${home.origin}/nowhere/`]);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("FAIL: the feed at");

    const differs = await home.sh("check.sh", ["--url", `${home.origin}/other/`]);
    expect(differs.code).toBe(1);
  });

  it("fails a release folder whose package differs from its sidecar, with no ok line for it", async () => {
    const home = await standIn();
    home.publish("0.8.19-alpha.9001");
    expect((await home.sh("sync.sh")).code).toBe(0);
    const names = expectedAssetNames("0.8.19-alpha.9001");
    writeFileSync(join(home.root, `releases/v0.8.19-alpha.9001/${names.deb}`), "changed");
    const check = await home.sh("check.sh");
    expect(check.code).toBe(1);
    expect(check.out).toContain("does not match its sidecar");
    expect(check.out).not.toMatch(/holds \d+ checked files/);
  });

  it("fails without a served folder", async () => {
    const home = await standIn();
    expect((await home.sh("check.sh")).code).toBe(1);
  });
});
