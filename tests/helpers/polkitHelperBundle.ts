import { join, resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/**
 * The process that reads polkit (src/main/host/linuxPolkitProcess.ts), and the
 * same process over a test's stand-ins, built the way the app builds it, so a
 * test forks the real thing with plain Node, as `bundleSqlProcess` does.
 */
export async function bundlePolkitHelper(): Promise<{ system: string; standIns: string }> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-polkit-helper-");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: {
      alias: {
        "@core": resolve(root, "src/core"),
        "@shared": resolve(root, "src/shared"),
      },
    },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: {
        input: {
          system: resolve(root, "src/main/host/linuxPolkitProcess.ts"),
          standIns: resolve(root, "tests/fixtures/polkit-helper/entry.ts"),
        },
        output: { format: "es", entryFileNames: "[name].mjs" },
      },
    },
  });
  return { system: join(outDir, "system.mjs"), standIns: join(outDir, "standIns.mjs") };
}
