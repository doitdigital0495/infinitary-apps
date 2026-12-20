import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REGISTRY_LOOKUP_SCRIPT } from "./pluginSource";

// The lookup script run by real node against a stand-in npm root. The stand-in npm's own settings name the
// person's registry; the stand-in pacote records the options its manifest call got, so the test reads which
// registry the lookup asked, not what the script's arguments said.
const PERSON = "https://registry.person.example/";
const ADMIN = "https://registry.admin.example/";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function lookup(spec: string, policyRegistry: string, policyScope: string) {
  const dir = mkdtempSync(join(tmpdir(), "registry-lookup-"));
  dirs.push(dir);
  const root = join(dir, "npm");
  mkdirSync(join(root, "lib"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pacote"), { recursive: true });
  mkdirSync(join(root, "node_modules", "npm-package-arg"), { recursive: true });
  writeFileSync(
    join(root, "lib", "npm.js"),
    `class Npm { constructor() { this.flatOptions = { registry: ${JSON.stringify(PERSON)}, "@acme:registry": ${JSON.stringify(PERSON)} }; } async load() {} }\nmodule.exports = Npm;\n`,
  );
  writeFileSync(
    join(root, "node_modules", "pacote", "index.js"),
    [
      "const fs = require('fs');",
      "module.exports = {",
      "  manifest: async (spec, opts) => {",
      "    fs.writeFileSync(process.env.RECORD, JSON.stringify({ spec, registry: opts.registry, scoped: opts['@acme:registry'] }));",
      "    return { name: 'a', version: '1.0.0' };",
      "  },",
      "  tarball: { file: async () => {} },",
      "};",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "node_modules", "npm-package-arg", "index.js"),
    "module.exports = () => ({ type: 'remote' });\n",
  );
  const script = join(dir, "fetch-registry.cjs");
  writeFileSync(script, REGISTRY_LOOKUP_SCRIPT);
  const record = join(dir, "record.json");
  const out = execFileSync(
    process.execPath,
    [script, root, spec, join(dir, "packed"), join(dir, "cache"), policyRegistry, policyScope],
    { env: { ...process.env, RECORD: record }, encoding: "utf8" },
  );
  return {
    answer: JSON.parse(out) as { refused?: string },
    seen: JSON.parse(readFileSync(record, "utf8")) as {
      spec: string;
      registry: string;
      scoped: string;
    },
  };
}

describe("the older-npm registry lookup script", () => {
  it("asks a policy's registry for an unscoped package, not the person's npm registry", () => {
    const { seen } = lookup("a", ADMIN, "");
    expect(seen.registry).toBe(ADMIN);
  });

  it("asks a policy's registry for a scoped package too, under the scope's own setting", () => {
    const { seen } = lookup("@acme/a", ADMIN, "@acme");
    expect(seen.registry).toBe(ADMIN);
    expect(seen.scoped).toBe(ADMIN);
  });

  it("keeps npm's own registry when no policy names one", () => {
    const { seen } = lookup("a", "", "");
    expect(seen.registry).toBe(PERSON);
  });
});
