import { join, resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/**
 * Bundles `src/core/integrations/providers/mcp/outlookMcpProcess.ts` the way
 * the packaged app builds it (one self-contained ESM file with `@shared/*`
 * inlined) so integration tests fork the real child with plain Node.
 */
export async function bundleOutlookMcpProcess(): Promise<string> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-outlook-mcp-");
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
          outlookMcpProcess: resolve(
            root,
            "src/core/integrations/providers/mcp/outlookMcpProcess.ts",
          ),
        },
        output: {
          format: "es",
          entryFileNames: "[name].mjs",
        },
      },
    },
  });
  return join(outDir, "outlookMcpProcess.mjs");
}
