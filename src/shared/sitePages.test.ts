import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import brand from "../../packaging/brand.json" with { type: "json" };
import { BRAND_REPOSITORY } from "./brand";
import { DOWNLOADS_PAGE, PRIVACY_POLICY_PAGE, repositoryDocsPage } from "./sitePages";

/**
 * The captain's ask for the fork (INA-256, part own-links): the privacy page is a short PRIVACY.md in the
 * repository, the downloads page is the fork's releases, and the one docs link is a page of the repository, all
 * read from packaging/brand.json.
 */
describe("the pages the app opens", () => {
  it("reads the repository from the name setting", () => {
    expect(BRAND_REPOSITORY).toBe(brand.repository);
  });

  it("opens PRIVACY.md and the releases of the fork's own repository", () => {
    expect(PRIVACY_POLICY_PAGE).toBe(`https://github.com/${brand.repository}/blob/main/PRIVACY.md`);
    expect(DOWNLOADS_PAGE).toBe(`https://github.com/${brand.repository}/releases`);
    expect(existsSync(new URL("../../PRIVACY.md", import.meta.url))).toBe(true);
  });

  it("opens a docs page and section the repository holds", () => {
    const address = new URL(repositoryDocsPage("quota", "an-allowance-reader"));
    expect(address.pathname).toBe(`/${brand.repository}/blob/main/docs/quota.md`);
    const page = readFileSync(new URL("../../docs/quota.md", import.meta.url), "utf8");
    expect(page.split("\n")).toContain("## An allowance reader");
    expect(address.hash).toBe("#an-allowance-reader");
  });
});
