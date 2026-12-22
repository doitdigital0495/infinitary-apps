import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { RunbookSkillFiles } from "../../shared/runbooks";
import { appToolWordsServed, renderAppToolMentions } from "../axi/appToolWords";
import { skillFolders } from "../session/projectResources";

/**
 * The skills a crew session is served, with the fingerprint of its text and
 * skills, each read and hashed once until `clear`: a person's added skills
 * can run to megabytes, and reading them on every session open held the main
 * thread. The files are the served object itself, shared by every session, so
 * no reader changes them.
 */
export class CrewSkills {
  private readonly folders = new Map<string, { name: string; dir: string }[]>();
  private readonly files = new Map<string, RunbookSkillFiles["files"]>();
  private readonly shas = new Map<string, string>();

  serve(text: string, roots: string[]): { skills: RunbookSkillFiles[]; sha: string } {
    // A skill's text names the app's tools in the words of the session that opens.
    const words = appToolWordsServed();
    const from = roots.join("\0");
    const skills = once(this.folders, from, () => skillFolders(roots)).map(({ name, dir }) => ({
      name,
      files: once(this.files, `${words}\0${dir}`, () => textFiles(dir)),
    }));
    const served = createHash("sha256").update(`${words}\0${from}\0\0${text}`).digest("hex");
    const sha = once(this.shas, served, () =>
      createHash("sha256").update(JSON.stringify({ text, skills })).digest("hex"),
    );
    return { skills, sha };
  }

  clear(): void {
    this.folders.clear();
    this.files.clear();
    this.shas.clear();
  }
}

function once<T>(kept: Map<string, T>, key: string, read: () => T): T {
  const found = kept.get(key);
  if (found !== undefined) return found;
  const value = read();
  kept.set(key, value);
  return value;
}

function textFiles(root: string, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const file = join(prefix, name);
    const stat = lstatSync(join(root, file));
    if (stat.isSymbolicLink()) throw new Error("A runbook cannot link outside its folder.");
    if (stat.isDirectory()) Object.assign(files, textFiles(root, file));
    else if (stat.isFile()) {
      const full = join(root, file);
      if (extname(name).toLowerCase() === ".md") {
        const rendered = renderAppToolMentions(readFileSync(full, "utf8"));
        files[file] = Buffer.from(rendered, "utf8").toString("base64");
      } else {
        files[file] = readFileSync(full).toString("base64");
      }
    }
  }
  return files;
}
