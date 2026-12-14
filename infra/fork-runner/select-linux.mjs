import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const base = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("A full comparison commit is required");
const load = (path) => import(pathToFileURL(resolve(path)).href);
const { selectLocalUnits, selectLinuxReach } = await load("scripts/unit-repeats.ts");
const { affected, requested, JOURNEY_SELECTION_CAP } = await load("scripts/affected-journeys.ts");
const { prRuns } = await load("scripts/pr-paths.ts");
const { needsMac } = await load("tests/lint/e2eMacTag.ts");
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
const outside = reach.elsewhere.filter((item) => !item.where.startsWith("a browser test:"));
const missing = [
  ...(hasRename ? ["Renamed paths require separately verified selector coverage"] : []),
  ...otherPaths.map((file) => `${file}: requires separate platform or workflow proof`),
  ...outside.map((item) => `${item.file}: ${item.where}`),
  ...local.onMac.map((file) => `${file}: requires a Mac`),
  ...macJourneys.map((file) => `${file}: includes Mac-only journeys`),
  ...(journeys.length > JOURNEY_SELECTION_CAP ? ["Journey selection requires a separate sweep"] : []),
];
console.log(JSON.stringify({ base, changed, paths: prRuns(changed), journeys, missing }, null, 2));
