import brand from "../../packaging/brand.json" with { type: "json" };

/**
 * The fork's one name setting (packaging/brand.json). The source keeps
 * upstream's words, so an upstream sync never conflicts on a name; a build
 * swaps the shown word and a pack step swaps the text outside the bundles
 * (scripts/brand-words.ts, docs/fork-brand.md). This module holds only what
 * the app's own code must agree on with the files a release publishes.
 */
export const BRAND_NAME: string = brand.name;

/** `owner/name` of the repository the fork moves to. */
export const BRAND_REPOSITORY: string = brand.repository;

/** The release page of the repository the fork moves to, which a feed may already name. */
export const BRAND_RELEASE_PAGE = `https://github.com/${BRAND_REPOSITORY}/releases`;

/** The release page of the repository the fork was made in, which a feed names until the move. */
export const FORMER_RELEASE_PAGE = "https://github.com/doitdigital0495/infinitary-apps/releases";

/** The fork's repository page, where its issues, releases and privacy statement live. */
export const BRAND_REPOSITORY_PAGE = `https://github.com/${BRAND_REPOSITORY}`;

/**
 * Whether this build stands apart from the project it was made from: it asks
 * for no star on it, names none of its social accounts and says which
 * copies read the home's own update feed and send its mark (docs/fork-brand.md, "Links").
 */
export const BRAND_DETACHED = true;

/** The name as a file name stem: `Miko-Crew`. */
export const BRAND_FILE_STEM = BRAND_NAME.trim().replace(/\s+/g, "-");

/** The download names a fork release carries (`Miko-Crew-<v>-windows-x64-setup.exe`, ...); the Linux package keeps its name, which every installed copy's updater builds itself. */
export function brandAssetNames(version: string): {
  windowsExe: string;
  windowsZip: string;
  linuxDeb: string;
} {
  return {
    windowsExe: `${BRAND_FILE_STEM}-${version}-windows-x64-setup.exe`,
    windowsZip: `${BRAND_FILE_STEM}-${version}-windows-x64.zip`,
    linuxDeb: `infinitary-${version}-linux-amd64.deb`,
  };
}

/** The names fork releases carried before the rename, which an old release still names. */
export function previousAssetNames(version: string): {
  windowsExe: string;
  windowsZip: string;
  linuxDeb: string;
} {
  return {
    windowsExe: `Infinitary-${version}-windows-x64-setup.exe`,
    windowsZip: `Infinitary-${version}-windows-x64.zip`,
    linuxDeb: `infinitary-${version}-linux-amd64.deb`,
  };
}
