import { join, resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/**
 * The source check's worker entry (src/core/selfSource/selfSourceWorker.ts)
 * built as the app builds it, its imports inlined, so a test runs the real
 * thread: Node's type stripping does not resolve the source's own imports.
 */
export async function bundleSelfSourceWorker(): Promise<string> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-self-source-worker-");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: { alias: { "@shared": resolve(root, "src/shared") } },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: resolve(root, "src/core/selfSource/selfSourceWorker.ts"),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: { output: { format: "es", entryFileNames: "selfSourceWorker.js" } },
    },
  });
  return join(outDir, "selfSourceWorker.js");
}
