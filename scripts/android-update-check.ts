/**
 * Proves on an emulator that a phone which joined with the first Android file keeps its join when the fork release's
 * app installs over it (docs/android.md, "Fork releases"). fork-release.yml's `android-update` job runs it:
 *
 *   node scripts/android-update-check.ts --first <debug.apk> --tests <androidTest.apk> --release <release.apk> --version <v>
 *
 * It starts a disposable test home, installs the first file (the debug app, version code 1) and joins the home through
 * the join-read journey, then installs the release file over it with `adb install -r`, which Android accepts only when
 * the certificate is the same and the version code is higher, and opens the updated app. The journeys run inside the
 * app's own process and call its classes by name, which R8 renames in the release file, so they cannot run against
 * it; this reads the release app from outside through `uiautomator dump`, as a person would see it.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { adb, portsOf, startHome, stopHome } from "./android-journeys.ts";
import { BRAND_NAME } from "../src/shared/brand.ts";
import { androidVersionCode } from "./fork-release.ts";

const PACKAGE = "com.getinfinitary.app";
const JOIN_JOURNEY = "com.getinfinitary.app.journeys.JoinAndReadJourney";

/** The centre of the element a `uiautomator dump` names by resource id, or null when it shows none. */
export function centreOf(dump: string, resourceId: string): { x: number; y: number } | null {
  for (const node of dump.match(/<node [^>]*>/g) ?? []) {
    if (!new RegExp(`resource-id="(?:[^"]*:id/)?${resourceId}"`).test(node)) continue;
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (!bounds) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number) as [number, number, number, number];
    return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
  }
  return null;
}

export function showsText(dump: string, text: string): boolean {
  return (dump.match(/<node [^>]*>/g) ?? []).some((node) => node.includes(`text="${text}"`));
}

/** The first screen that asks to join, under the source's name or the fork's, since a release may carry either. */
export function showsJoinScreen(dump: string): boolean {
  return [...new Set(["Infinitary", BRAND_NAME])].some((name) =>
    showsText(dump, `Welcome aboard ${name}`),
  );
}

/**
 * What a phone that is still joined shows on opening: the tab bar and the computer's cards, never the first screen
 * that asks to join.
 */
export function joinedScreenProblems(dump: string): string[] {
  const problems: string[] = [];
  if (showsJoinScreen(dump)) problems.push("The app asks to join again.");
  if (!centreOf(dump, "tab-home")) problems.push("The app shows no Home tab.");
  return problems;
}

function dumpScreen(): string {
  adb("shell", "uiautomator", "dump", "/sdcard/screen.xml");
  return adb("exec-out", "cat", "/sdcard/screen.xml");
}

async function waitForScreen(accept: (dump: string) => boolean, seconds: number, pictures: string, name: string): Promise<string> {
  let last = "";
  for (let waited = 0; waited < seconds; waited += 3) {
    last = dumpScreen();
    // An app that has not been asked about card alerts yet asks on first open, in a dialog over the tab bar.
    const notNow = centreOf(last, "push-not-now");
    if (notNow) {
      tap(notNow);
      await sleep(1_000);
      continue;
    }
    if (accept(last)) return last;
    await sleep(3_000);
  }
  // The error text is clipped in the log, so the whole dump and a picture stay with the run's pictures.
  picture(pictures, `${name}-failed`);
  writeFileSync(join(pictures, `${name}-failed.xml`), last);
  throw new Error(`The screen never showed what was expected within ${seconds} s. It showed:\n${last.slice(0, 4000)}`);
}

function tap(point: { x: number; y: number }) {
  adb("shell", "input", "tap", String(point.x), String(point.y));
}

function picture(folder: string, name: string) {
  const shot = spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
  if (shot.status === 0) writeFileSync(join(folder, `${name}.png`), shot.stdout);
}

function installedVersion(): { code: number; name: string } {
  const text = adb("shell", "dumpsys", "package", PACKAGE);
  const code = /versionCode=(\d+)/.exec(text)?.[1];
  const name = /versionName=(\S+)/.exec(text)?.[1];
  if (!code || !name) throw new Error(`The emulator lists no ${PACKAGE}.`);
  return { code: Number(code), name };
}

async function main() {
  const { values } = parseArgs({
    options: {
      first: { type: "string" },
      tests: { type: "string" },
      release: { type: "string" },
      version: { type: "string" },
      pictures: { type: "string" },
    },
  });
  if (!values.first || !values.tests || !values.release || !values.version) {
    throw new Error("usage: node scripts/android-update-check.ts --first <apk> --tests <apk> --release <apk> --version <v>");
  }
  const pictures = resolve(values.pictures ?? join(tmpdir(), "android-update-pictures"));
  mkdirSync(pictures, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "android-update-"));
  const { child, control } = await startHome(scratch);
  try {
    const { link } = (await (await fetch(`${control}/link`, { method: "POST" })).json()) as { link: string };
    const { relay } = (await (await fetch(`${control}/push-state`)).json()) as { relay: string };
    for (const port of new Set([...portsOf(link, control), Number(new URL(relay).port)])) {
      adb("reverse", `tcp:${port}`, `tcp:${port}`);
    }
    // A fresh emulator has no app, and adb then exits non-zero.
    spawnSync("adb", ["uninstall", PACKAGE], { encoding: "utf8" });

    // 1. The first file joins the test home.
    adb("install", "-r", resolve(values.first));
    adb("install", "-r", "-t", resolve(values.tests));
    const first = installedVersion();
    if (first.code !== 1) throw new Error(`The first file has version code ${first.code}, not 1.`);
    // adb joins its arguments with spaces and the device shell splits them again, so the link's & signs need quotes.
    const instrument = `am instrument -w -e class ${JOIN_JOURNEY} -e joinLink '${link}' -e control '${control}' ${PACKAGE}.test/androidx.test.runner.AndroidJUnitRunner`;
    const joined = spawnSync("adb", ["shell", instrument], { encoding: "utf8" });
    if (joined.status !== 0 || !/^OK \(1 test\)/m.test(joined.stdout)) {
      throw new Error(`The first file did not join the test home:\n${joined.stdout}${joined.stderr}`);
    }
    const before = (await (await fetch(`${control}/state`)).json()) as { devices: unknown[] };
    if (before.devices.length !== 1) throw new Error(`The test home lists ${before.devices.length} phones after the join, not 1.`);
    console.log(`The first file (version code ${first.code}) joined the test home.`);

    // 2. The release file installs over it: same certificate, higher version code.
    adb("uninstall", `${PACKAGE}.test`);
    const update = spawnSync("adb", ["install", "-r", resolve(values.release)], { encoding: "utf8" });
    if (update.status !== 0 || !/Success/.test(update.stdout)) {
      throw new Error(`The release file did not install over the first file:\n${update.stdout}${update.stderr}`);
    }
    const updated = installedVersion();
    const wantCode = androidVersionCode(values.version);
    if (updated.code !== wantCode || updated.name !== values.version) {
      throw new Error(`The updated app is ${updated.name} (${updated.code}), not ${values.version} (${wantCode}).`);
    }
    console.log(`The release file updated it to ${updated.name} (version code ${updated.code}).`);

    // 3. The updated app opens joined, reads the home's cards and lists its tasks.
    adb("shell", "monkey", "-p", PACKAGE, "-c", "android.intent.category.LAUNCHER", "1");
    const home = await waitForScreen((dump) => centreOf(dump, "tab-home") !== null || showsJoinScreen(dump), 90, pictures, "release-home");
    picture(pictures, "release-home");
    const problems = joinedScreenProblems(home);
    if (problems.length > 0) throw new Error(`The updated app lost its join: ${problems.join(" ")}`);
    await waitForScreen((dump) => showsText(dump, "Your phone is reading your Mac"), 90, pictures, "release-card");
    console.log("The updated app opened joined and shows the home's first card.");
    const tasks = centreOf(home, "tab-tasks");
    if (!tasks) throw new Error("The updated app shows no Tasks tab.");
    tap(tasks);
    await waitForScreen((dump) => centreOf(dump, "tasks-list") !== null, 30, pictures, "release-tasks");
    picture(pictures, "release-tasks");
    console.log("The updated app lists the home's tasks.");
    const after = (await (await fetch(`${control}/state`)).json()) as { devices: unknown[] };
    if (after.devices.length !== 1) {
      throw new Error(`The test home lists ${after.devices.length} phones after the update, not the 1 that joined.`);
    }
    console.log("The test home still lists the one phone that joined: the update joined nothing new.");
  } finally {
    await stopHome(child);
    spawnSync("adb", ["reverse", "--remove-all"], { encoding: "utf8" });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
