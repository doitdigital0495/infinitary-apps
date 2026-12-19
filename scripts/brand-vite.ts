import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Plugin } from "vite";
import { BARE_SHOWN, type Mode, swapBrand } from "./brand-words.ts";

/** The fork's name setting, read where the build runs (packaging/brand.json). */
export function readBrand(root: string): { name: string; repository: string } {
  const brand = JSON.parse(readFileSync(join(root, "packaging/brand.json"), "utf8")) as {
    name?: unknown;
    repository?: unknown;
  };
  if (typeof brand.name !== "string" || !brand.name.trim()) {
    throw new Error("packaging/brand.json must name the product in `name`.");
  }
  if (typeof brand.repository !== "string") {
    throw new Error("packaging/brand.json must name the repository in `repository`.");
  }
  return { name: brand.name.trim(), repository: brand.repository };
}

/**
 * Whether this build shows the fork's name. Only a fork release build sets
 * `INFINITARY_BRAND=apply`; every other run, tests and journeys included,
 * keeps upstream's words, so upstream's tests read the source's own text
 * (docs/fork-brand.md).
 */
export function brandApplies(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.INFINITARY_BRAND === "apply";
}

/**
 * Modules whose text is pinned by a typed SHA-256 that the CSP checks
 * (`FRAME_BRIDGE_SHA256`): a swap, even inside a comment, changes the bytes
 * and the frame realm's bridge script then refuses to run. They show no word.
 */
export const HASH_PINNED: readonly string[] = ["src/shared/plugins/frameScript.ts"];

/**
 * Swaps the shown word in the app's own source as each module is built:
 * the catalogs' compiled modules as whole words, any other module only where
 * the word sits in a sentence (scripts/brand-words.ts). It runs after the
 * other transforms, so it reads the strings the bundle will carry.
 */
export function brandPlugin(root: string, options: { chunks?: boolean } = {}): Plugin {
  const { name } = readBrand(root);
  return {
    name: "fork-brand",
    enforce: "post",
    transform(code, id) {
      if (!brandApplies()) return null;
      const path = id.split("?")[0] ?? id;
      const inside = relative(root, path).split(sep).join("/");
      if (inside.startsWith("..") || inside.includes("node_modules") || /\.test\.[jt]sx?$/.test(inside)) {
        return null;
      }
      if (!inside.startsWith("src/") || HASH_PINNED.includes(inside)) return null;
      const mode: Mode = /\.generated\.[jt]s$/.test(inside) ? "catalog" : "code";
      const swapped = swapBrand(code, name, mode, { bare: BARE_SHOWN.includes(inside) });
      return swapped === code ? null : { code: swapped, map: null };
    },
    // The frame realm's lib builds apart from the app and inlines its few
    // messages from a virtual module, so its chunks are swapped whole.
    renderChunk(code) {
      if (!options.chunks || !brandApplies()) return null;
      const swapped = swapBrand(code, name, "code");
      return swapped === code ? null : { code: swapped, map: null };
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (!brandApplies()) return html;
        return swapBrand(html, name, "code", { bare: true });
      },
    },
  };
}
