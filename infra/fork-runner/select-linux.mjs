import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { basename, resolve } from "node:path";

const base = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("A full comparison commit is required");
const load = (path) => import(pathToFileURL(resolve(path)).href);
const { selectLocalUnits, selectLinuxReach } = await load("scripts/unit-repeats.ts");
const { affected, requested, JOURNEY_SELECTION_CAP } = await load("scripts/affected-journeys.ts");
const { prRuns } = await load("scripts/pr-paths.ts");
const { needsMac } = await load("tests/lint/e2eMacTag.ts");
const { phoneDecision } = await load("scripts/affected-phone.ts");
const { batchRunsAndroid } = await load("scripts/affected-android.ts");
const diff = (...args) => execFileSync("git", ["diff", "-z", ...args, base, "HEAD"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const changed = diff("--name-only", "--no-renames").split("\0").filter(Boolean);
const status = diff("--name-status", "--find-renames").split("\0");
let hasRename = false;
for (let i = 0; i < status.length && status[i];) {
  const kind = status[i++];
  if (/^[RC]/.test(kind)) { hasRename = true; i += 2; }
  else i += 1;
}
const reach = selectLinuxReach(changed);
const local = selectLocalUnits(changed);
const journeys = [...requested(affected(base, "HEAD")).keys()].sort();
const macJourneys = [];
for (const file of journeys) {
  if (!/^tests\/e2e\/[^/]+\.spec\.ts$/.test(file)) throw new Error("Unexpected journey path");
  if (needsMac(await readFile(file, "utf8"), file)) macJourneys.push(file);
}
const otherPaths = changed.filter((path) => /^(?:ios|android|docs-site|packaging|\.github)\//.test(path));
const probes = reach.elsewhere.filter((item) => item.where.startsWith("a probe:")).map((item) => item.file);
const outside = reach.elsewhere.filter((item) => !item.where.startsWith("a browser test:") && !item.where.startsWith("a probe:"));
const exact = new Set(changed);
const any = (patterns) => changed.some((path) => patterns.some((pattern) => pattern.endsWith("/") ? path.startsWith(pattern) : path === pattern));
const docsSite = ["docs-site/", ".claude/skills/infinitary-design/tokens/colors.css", ".claude/skills/infinitary-design/tokens/fonts.css", ".claude/skills/infinitary-design/tokens/typography.css", ".claude/skills/infinitary-design/assets/fonts/", ".claude/skills/infinitary-design/assets/app-icon.svg", "scripts/docs-site-whats-new.ts", "src/shared/i18n/languages.ts", "release-notes/archive.json", "release-notes/releases/"];
const packages = ["electron-builder.yml", "electron-builder.linux.yml", "packaging/linux/", "packaging/build/linux-icons/", "scripts/check-linux-package.sh", "scripts/linux-store-case.sh", "scripts/apt-next-mirror.sh", "scripts/package-check-attempts.sh", "scripts/release-source-stand-in.mjs", "scripts/linux-package-sums.ts", "scripts/linux-recipes.ts", "src/main/linuxStartup.ts", "tests/installed/", "playwright.installed.config.ts"];
const replayDocs = await readFile("docs/replay-harness.md", "utf8");
const gate = replayDocs.split("## The gate\n")[1]?.split("On a computer in CI mode")[0];
if (!gate) throw new Error("Cannot read the replay gate trigger list");
const replayNames = [...gate.matchAll(/`([^`]+)`/g)].map((match) => match[1]).filter((name) => name.endsWith(".ts"));
const replay = changed.some((path) => path === "docs/replay-harness.md" || replayNames.some((name) => name.includes("/") ? path === name : basename(path) === name) || /^(?:src\/core\/(?:prompts|routing|program)\/|src\/renderer\/src\/cards\/|tests\/fixtures\/replay\/|tests\/replay|scripts\/replay|scripts\/interaction-metrics\.ts)/.test(path));
const missing = [
  ...(hasRename ? ["Renamed paths require separately verified selector coverage"] : []),
  ...(phoneDecision(changed).run ? ["The native phone gate is required"] : []),
  ...(batchRunsAndroid(changed) ? ["The Android gate is required"] : []),
  ...(changed.some((path) => /^tests\/e2e\/.*\.spec\.ts$/.test(path)) ? ["Edited journeys require a Mac round"] : []),
  ...(any(docsSite) ? ["The docs-site check is required"] : []),
  ...(replay ? ["The replay gate is required"] : []),
  ...(any(["src/main/host/chrome/"]) ? ["The installed-browser-policy check is required"] : []),
  ...(any(["src/core/claude/claudeOrganizationHooks.ts", "src/core/claude/claudePermissionMode.ts", "package.json", "pnpm-lock.yaml"]) ? ["The managed-tier check requires separate proof"] : []),
  ...(any(packages) ? ["The Linux package check is required"] : []),
  ...(exact.has("src/main/appImageRestart.ts") ? ["The AppImage restart check is required"] : []),
  ...otherPaths.map((file) => `${file}: requires separate platform or workflow proof`),
  ...outside.map((item) => `${item.file}: ${item.where}`),
  ...local.onMac.map((file) => `${file}: requires a Mac`),
  ...macJourneys.map((file) => `${file}: includes Mac-only journeys`),
  ...(journeys.length > JOURNEY_SELECTION_CAP ? ["Journey selection requires a separate sweep"] : []),
];
console.log(JSON.stringify({ base, changed, paths: prRuns(changed), journeys, probes, missing }, null, 2));
