/**
 * The fork's name, applied outside the Vite bundles and checked on the packed
 * app (docs/fork-brand.md). Run by the fork release's build jobs.
 *
 *   node scripts/brand.ts pack [--root <folder>]           swaps the shown word in the text a bundle never holds
 *   node scripts/brand.ts builder-args win|linux           the electron-builder options that name the packages
 *   node scripts/brand.ts check --app <resources folder>   exits 1 naming each shown "Infinitary" left in a packed app
 *   node scripts/brand.ts check --text <file>...           the same for loose text files
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { posix, win32, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { leftovers, ownNotice, swapBrand } from "./brand-words.ts";
import { readBrand } from "./brand-vite.ts";

const TEXT_FILE = /\.(js|cjs|mjs|html|json|css|md|txt|xml|yml)$/;

function walk(dir: string, keep: (path: string) => boolean = () => true): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path, keep));
    else if (entry.isFile() && keep(path)) files.push(path);
  }
  return files;
}

/** A shell command's own comment lines are never shown; only its messages are. */
function swapLines(text: string, name: string, skipComments: boolean): string {
  return text
    .split("\n")
    .map((line) => (skipComments && /^\s*#/.test(line) ? line : swapBrand(line, name, "catalog")))
    .join("\n");
}

/** The files of a checkout that hold shown words outside the bundles. */
export function packTargets(root: string): { path: string; shell: boolean }[] {
  const targets: { path: string; shell: boolean }[] = [];
  for (const path of walk(join(root, "resources/runbooks"), (p) => /\.(md|json)$/.test(p))) {
    targets.push({ path, shell: false });
  }
  for (const path of walk(join(root, "resources/axi-bin"))) {
    targets.push({ path, shell: true });
  }
  for (const path of [
    join(root, "resources/git-askpass"),
    join(root, "packaging/alpha-notice.txt"),
    join(root, "packaging/linux/launcher/infinitary"),
    join(root, "packaging/linux/polkit/app.infinitary.secrets.approve.policy"),
    join(root, "packaging/generated/release-notes.json"),
    join(root, "android/app/src/main/AndroidManifest.xml"),
  ]) {
    if (existsSync(path)) targets.push({ path, shell: path.endsWith("git-askpass") || path.endsWith("launcher/infinitary") });
  }
  for (const path of walk(join(root, "android/app/src/main/res"), (p) => p.endsWith("strings.xml"))) {
    targets.push({ path, shell: false });
  }
  return targets;
}

/**
 * Swaps the shown word in each target, in place. Run it only on the disposable
 * checkout a fork release builds from: a working copy's files must keep
 * upstream's word.
 */
export function pack(root: string, name: string, repository: string): string[] {
  const changed: string[] = [];
  for (const { path, shell } of packTargets(root)) {
    const text = readFileSync(path, "utf8");
    const swapped = path.endsWith("AndroidManifest.xml")
      ? text.replace(/android:label="Infinitary"/, `android:label="${name}"`)
      : swapLines(path.endsWith("alpha-notice.txt") ? ownNotice(text, repository) : text, name, shell);
    if (swapped !== text) {
      writeFileSync(path, swapped);
      changed.push(relative(root, path));
    }
  }
  return changed;
}

type AsarNode = { files?: Record<string, AsarNode>; size?: number; offset?: string; unpacked?: boolean };

/** Reads the text files of an asar archive (the Pickle header, then the files' bytes). */
export function readAsarText(archive: string): { path: string; text: string }[] {
  const bytes = readFileSync(archive);
  const headerSize = bytes.readUInt32LE(4);
  const jsonLength = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + jsonLength).toString("utf8")) as AsarNode;
  const base = 8 + headerSize;
  const out: { path: string; text: string }[] = [];
  const visit = (node: AsarNode, path: string) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const here = path ? `${path}/${name}` : name;
      if (child.files) visit(child, here);
      else if (!child.unpacked && TEXT_FILE.test(name) && child.offset !== undefined) {
        const start = base + Number(child.offset);
        out.push({ path: here, text: bytes.subarray(start, start + (child.size ?? 0)).toString("utf8") });
      }
    }
  };
  visit(header, "");
  return out;
}

/** Unicode escapes written out as the letters they stand for, so a name beside an escaped apostrophe reads whole. */
export function unescapeText(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_all, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/** Each shown "Infinitary" left in a packed app's resources folder. */
export function checkPackedApp(resources: string): { file: string; context: string }[] {
  const found: { file: string; context: string }[] = [];
  const archive = join(resources, "app.asar");
  if (!existsSync(archive)) throw new Error(`${archive} does not exist; pass the packed app's resources folder.`);
  for (const { path, text } of readAsarText(archive)) {
    if (!path.startsWith("out/")) continue;
    // A stylesheet's comments are the source's notes, never shown.
    const shown = path.endsWith(".css") ? text.replace(/\/\*[\s\S]*?\*\//g, "") : text;
    for (const hit of leftovers(unescapeText(shown), "code")) {
      found.push({ file: `app.asar/${path}`, context: hit.context });
    }
  }
  for (const folder of ["runbooks", "axi-bin"]) {
    for (const path of walk(join(resources, folder))) {
      const text = readFileSync(path, "utf8");
      const shell = folder === "axi-bin";
      const lines = text.split("\n").filter((line) => !(shell && /^\s*#/.test(line)));
      for (const hit of leftovers(lines.join("\n"), "catalog")) {
        found.push({ file: relative(resources, path), context: hit.context });
      }
    }
  }
  return found;
}

/** The electron-builder options that give a package the name, one per line of output. */
export function builderArgs(system: "win" | "linux", name: string): string[] {
  if (system === "win") {
    return [`-c.productName=${name}`, `-c.nsis.shortcutName=${name}`];
  }
  return [`-c.linux.desktop.entry.Name=${name}`];
}

/**
 * Whether the script was started as the program. A Windows path (`D:\\a\\x.ts`)
 * and the module's URL path (`/D:/a/x.ts`) only agree once the URL is read as a file path.
 */
export function isMainModule(
  argv1: string,
  moduleUrl: string,
  windows = process.platform === "win32",
): boolean {
  return (windows ? win32 : posix).resolve(argv1) === fileURLToPath(moduleUrl, { windows });
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      app: { type: "string" },
      text: { type: "boolean" },
    },
  });
  const root = resolve(values.root ?? process.cwd());
  const { name, repository } = readBrand(root);
  if (command === "pack") {
    const changed = pack(root, name, repository);
    console.log(`Swapped the shown name to ${name} in ${changed.length} files.`);
    return;
  }
  if (command === "builder-args") {
    const system = positionals[0];
    if (system !== "win" && system !== "linux") throw new Error("builder-args takes win or linux.");
    console.log(builderArgs(system, name).join("\n"));
    return;
  }
  if (command === "check") {
    let found: { file: string; context: string }[] = [];
    if (values.text) {
      for (const file of positionals) {
        for (const hit of leftovers(readFileSync(file, "utf8"), "catalog")) {
          found.push({ file, context: hit.context });
        }
      }
    } else if (values.app) {
      found = checkPackedApp(resolve(values.app));
    } else {
      throw new Error("check takes --app <resources folder> or --text <file>...");
    }
    if (found.length > 0) {
      for (const hit of found.slice(0, 40)) console.error(`${hit.file}: ...${hit.context}...`);
      console.error(
        `::error title=A shown "Infinitary" is left in the packed app::${found.length} places still show the old name; ${name} is the fork's name (docs/fork-brand.md).`,
      );
      process.exit(1);
    }
    console.log("No shown Infinitary is left in the packed app.");
    return;
  }
  throw new Error(`Unknown command "${command ?? ""}". Expected pack, builder-args or check.`);
}

if (process.argv[1] && isMainModule(process.argv[1], import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
