import { statSync } from "node:fs";
import { resolve } from "node:path";
import { mayAskLine, takeHeavyRunPlace, thisRun, vitestRunNeeds } from "./heavy-run-place.ts";

/** Vitest options that take the next argument as their value, so it names no test file. */
const VALUE_OPTIONS = new Set([
  "-t",
  "--testNamePattern",
  "-c",
  "--config",
  "-r",
  "--root",
  "--dir",
  "--project",
  "--reporter",
  "--outputFile",
  "--exclude",
  "--shard",
  "--maxWorkers",
  "--max-workers",
  "--environment",
  "--pool",
  "--retry",
  "--bail",
  "--testTimeout",
  "--test-timeout",
  "--mode",
]);

/**
 * The size of the run before Vitest reads its config: the test files its
 * arguments name, when every filter is a file in `cwd`, and otherwise none
 * known, which sizes it at most; and the worker limit it gives.
 */
export function vitestArgsSize(args: string[], cwd: string): { files: number; maxWorkers?: number } {
  let files = 0;
  let unknown = false;
  let maxWorkers: number | undefined;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string;
    const [option, inline] = arg.startsWith("-") ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    if (option === "--maxWorkers" || option === "--max-workers") {
      const value = Number(inline ?? args[at + 1]);
      maxWorkers = Number.isInteger(value) && value > 0 ? value : undefined;
    }
    if (arg.startsWith("-")) {
      if (inline === undefined && VALUE_OPTIONS.has(option as string)) at++;
      continue;
    }
    try {
      if (statSync(resolve(cwd, arg)).isFile()) {
        files++;
        continue;
      }
    } catch {}
    // A directory or a name filter can match any number of files.
    unknown = true;
  }
  return { files: unknown || files === 0 ? Number.POSITIVE_INFINITY : files, maxWorkers };
}

/** Vitest subcommands that run no test once: they ask nothing before Vitest loads. */
const OTHER_COMMANDS = new Set(["bench", "complete", "dev", "init", "list", "watch"]);

/**
 * The arguments that size a `vitest` command line's one-shot test run, or
 * nothing when it is not one. Without `run` or `--run`, Vitest watches in a
 * terminal and runs once anywhere else.
 */
export function oneShotRunArgs(args: string[], interactive: boolean): string[] | undefined {
  let command: number | undefined;
  let once = false;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string;
    if (/^(-h|--help|-v|--version|-w|--watch|--watch=true)$/.test(arg)) return undefined;
    if (arg === "--run" || arg === "--no-watch" || arg === "--watch=false") once = true;
    else if (VALUE_OPTIONS.has(arg)) at++;
    else if (!arg.startsWith("-")) command ??= at;
  }
  const name = command === undefined ? undefined : (args[command] as string);
  if (name === "run") return args.filter((_, at) => at !== command);
  if (name !== undefined && OTHER_COMMANDS.has(name)) return undefined;
  // `related` names source files, not test files: left in, its name sizes the run at most.
  return once || !interactive ? args : undefined;
}

/**
 * Asks the line for a `vitest` command line's run, `pnpm test` included, before
 * Vitest is loaded: the patched `vitest` command calls this first
 * (patches/vitest@4.1.12.patch), so a run waiting in line holds only a bare Node
 * process, no Vitest runner or transform service. Where the line answers, the
 * command starts itself again as the hold's own program, whose memory the line
 * measures (docs/heavy-runs.md), and this never returns; elsewhere it returns
 * and Vitest goes on, its global setup taking any place still owed.
 */
export async function askBeforeVitest(): Promise<void> {
  const run = oneShotRunArgs(process.argv.slice(2), Boolean(process.stdin.isTTY));
  if (!run || !mayAskLine()) return;
  const size = vitestArgsSize(run, process.cwd());
  const { needs } = vitestRunNeeds(size.files, size.maxWorkers);
  await takeHeavyRunPlace("vitest", { needs, rerun: thisRun() });
}
