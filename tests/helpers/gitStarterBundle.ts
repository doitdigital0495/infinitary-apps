import { join, resolve } from "node:path";
import { build } from "vite";
import { compileGitGate } from "../../scripts/build-load-supervisor";
import { scratchDir } from "./scratchDirs";

/**
 * The process that starts git (src/core/workspace/gitStarterProcess.ts) built
 * the way the app builds it, so a test forks the real thing with plain Node,
 * as `sqlProcessBundle` does for the query process.
 */
export async function bundleGitStarter(): Promise<string> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-git-starter-");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: { alias: { "@shared": resolve(root, "src/shared") } },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: resolve(root, "src/core/workspace/gitStarterProcess.ts"),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: { output: { format: "es", entryFileNames: "gitStarterProcess.mjs" } },
    },
  });
  return join(outDir, "gitStarterProcess.mjs");
}

/** The program that holds each git back (scripts/git-gate.c), built for this computer. */
export function buildTestGitGate(): string {
  const out = join(scratchDir("infinitary-git-gate-"), "infinitary-git-gate");
  // Windows holds a git back with a job, never this program.
  if (process.platform !== "win32") compileGitGate(out);
  return out;
}
