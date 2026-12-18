import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  writeFileSync(join(inputs, names.windowsExe), `exe payload ${version}`.repeat(500));
  writeFileSync(join(inputs, names.windowsZip), `zip payload ${version}`.repeat(500));
  assembleForkBundle({
    version,
    sourceCommit: SOURCE_COMMIT,
    rollbackVersion: "0.8.19-alpha.190",
    rollbackTag: "v0.8.19-alpha.190",
    rollbackCommit: ROLLBACK_COMMIT,
    debPath: join(inputs, names.deb),
    windowsExePath: join(inputs, names.windowsExe),
    windowsZipPath: join(inputs, names.windowsZip),
    outDir: out,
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
  const lines = [...bundle.keys()]
    .filter((name) => name !== "SHA256SUMS")
    .sort()
    .map((name) => `${sha(bundle.get(name) as Buffer)}  ${name}`);
  bundle.set("SHA256SUMS", Buffer.from(`${lines.join("\n")}\n`));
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
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.startsWith(`/repos/${REPO}/releases`)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(releases));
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

describe("home feed sync", () => {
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
      [names.deb, names.windowsExe, names.windowsZip]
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
    expect(check.code).toBe(0);
  });

  it("keeps the newest three versions and points the feed at the newest", async () => {
    const home = await standIn();
    for (const n of [9001, 9002, 9003, 9004]) home.publish(`0.8.19-alpha.${n}`);
    // an older version released after a newer one is ordered by version, not by date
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
    // Re-pack the archive with a different .deb, then re-sign every entry
    // except the deb's own: the archive hash now agrees, the deb does not.
    const work = scratchDir("inf-home-feed-repack-");
    const archiveName = `infinitary-${version}-downloads.tar.gz`;
    writeFileSync(join(work, "a.tgz"), bundle.get(archiveName) as Buffer);
    await run("tar", ["-xzf", join(work, "a.tgz"), "-C", work]);
    writeFileSync(
      join(work, `releases/v${version}/${expectedAssetNames(version).deb}`),
      "a different package",
    );
    await run("tar", ["-czf", join(work, "b.tgz"), "-C", work, "feeds", "releases"]);
    bundle.set(archiveName, readFileSync(join(work, "b.tgz")));
    resign(bundle, [expectedAssetNames(version).deb]);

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
    const archiveName = `infinitary-${version}-downloads.tar.gz`;
    const work = scratchDir("inf-home-feed-extra-");
    writeFileSync(join(work, "a.tgz"), bundle.get(archiveName) as Buffer);
    await run("tar", ["-xzf", join(work, "a.tgz"), "-C", work]);
    writeFileSync(join(work, "feeds/extra.json"), "{}");
    await run("tar", ["-czf", join(work, "b.tgz"), "-C", work, "feeds", "releases"]);
    bundle.set(archiveName, readFileSync(join(work, "b.tgz")));
    resign(bundle);

    const synced = await home.sh("sync.sh");
    expect(synced.code).toBe(1);
    expect(synced.out).toContain("other paths");
    expect(existsSync(join(home.root, "releases/v0.8.19-alpha.9001"))).toBe(false);
    expect(readdirSync(join(home.root, "feeds"))).toEqual([]);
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
    const env = {
      ...home.env,
      HOME_FEED_BASE: join(process.env.HOME ?? "", ".config/infinitary/feed"),
    };
    const code = await run("bash", [join(SCRIPTS, "sync.sh")], { env }).then(
      () => 0,
      (error: { code: number }) => error.code,
    );
    expect(code).toBe(2);
    expect(existsSync(join(env.HOME_FEED_BASE, "downloads"))).toBe(false);
  });
});
