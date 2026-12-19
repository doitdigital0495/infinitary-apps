/**
 * The fork's committed `.infinitary/rules/upstream-sync` files must be a
 * weekly rule the app accepts, so the app never holds it back as a fault.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProjectFolder } from "@shared/projectFiles";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const read = (path: string) => ({ text: readFileSync(join(ROOT, path), "utf8") });

describe("the fork's upstream-sync rule", () => {
  it("reads as a weekly rule with a prompt and no faults", () => {
    const paths = [".infinitary/rules/upstream-sync.json", ".infinitary/rules/upstream-sync.md"];
    const parsed = parseProjectFolder(new Map(paths.map((p) => [p, read(p)])), {
      zone: "America/New_York",
    });
    expect(parsed.faults).toEqual([]);
    const rule = parsed.rules.get("upstream-sync");
    expect(rule).toBeDefined();
    if (!rule || !("rule" in rule)) throw new Error("the rule has faults");
    expect(rule.rule.key).toBe("upstream-sync");
    expect(rule.rule.spec.kind).toBe("weekly");
    expect(rule.rule.prompt.length).toBeGreaterThan(0);
  });
});
