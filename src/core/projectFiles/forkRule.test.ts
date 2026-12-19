/**
 * The fork's own weekly sync rule (INA-26, the approved plan's upstream-sync
 * part): the committed `.infinitary/rules/upstream-sync` files must be a rule
 * the app accepts, on Mondays, so the app never holds the rule back as a fault.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProjectFolder } from "@shared/projectFiles";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const read = (path: string) => ({ text: readFileSync(join(ROOT, path), "utf8") });

describe("the fork's upstream-sync rule", () => {
  it("reads as a rule that runs every Monday at 06:00 UTC with a prompt", () => {
    const paths = [".infinitary/rules/upstream-sync.json", ".infinitary/rules/upstream-sync.md"];
    const parsed = parseProjectFolder(new Map(paths.map((p) => [p, read(p)])), {
      zone: "America/New_York",
    });
    expect(parsed.faults).toEqual([]);
    const rule = parsed.rules.get("upstream-sync");
    expect(rule).toMatchObject({
      rule: {
        key: "upstream-sync",
        spec: { kind: "weekly", days: [1], hour: 6, minute: 0, timeZone: "UTC" },
      },
    });
  });
});
