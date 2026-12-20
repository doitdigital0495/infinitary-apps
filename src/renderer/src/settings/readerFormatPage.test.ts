import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readerFormatPage } from "./AllowanceReaderSheet";

/**
 * The allowance reader sheet links the repository's own docs section on the JSON a reader prints (the fork's
 * captain asked for the one docs link to land on a page in the repository, INA-256): the section must exist
 * there and show the JSON.
 */
describe("the reader sheet's docs link", () => {
  it("lands on the repository's docs/quota.md section that shows the JSON", () => {
    const address = new URL(readerFormatPage());
    expect(address.pathname).toMatch(/\/blob\/main\/docs\/quota\.md$/);
    const page = readFileSync(new URL("../../../../docs/quota.md", import.meta.url), "utf8");
    const id = address.hash.slice(1);
    const heading = page.split("\n").find(
      (line) =>
        /^#{1,3} /.test(line) &&
        line
          .replace(/^#+\s*/, "")
          .toLowerCase()
          .replace(/\s+/g, "-") === id,
    );
    expect(heading).toBeDefined();
    const section = page.slice(page.indexOf(heading as string));
    const next = section.slice(1).search(/\n#{1,3} /);
    expect(section.slice(0, next).includes('"left_percent"')).toBe(true);
  });
});
