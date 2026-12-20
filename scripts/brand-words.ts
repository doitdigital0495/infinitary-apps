/**
 * The fork's word swap (docs/fork-brand.md). The source keeps upstream's word
 * "Infinitary", so an upstream sync never conflicts on a name; a build swaps
 * the word a person reads for the name in packaging/brand.json, and a check
 * on the packed app fails when a shown one the swap skipped is left.
 *
 * Plain Node TypeScript with no third-party imports: the build, the pack
 * step and the check all run it.
 *
 * Two kinds of text are swapped:
 * - `catalog`: text that is words from start to end (the catalogs' compiled
 *   modules, the runbooks, the notice, Android strings). Every occurrence is
 *   a shown word unless `isIdentity` says it names a file, a folder or a
 *   company.
 * - `code`: a bundled module of the app's source, where the word is also an
 *   identity (a folder, a service name, a keychain label, a user agent). Only
 *   an occurrence inside a sentence is swapped: a lowercase word beside it, an
 *   apostrophe s, or the sentence's own punctuation after it. A bare
 *   "Infinitary" or one before a capitalized word names a thing, so it stays.
 *   A file that shows a bare name (the window's title, the tray's tooltip) is
 *   listed in `BARE_SHOWN`.
 */

/**
 * The word, with what makes it a German compound ("Infinitary-Fenster") or
 * plural ("Infinitarys") in catalog text. The two header and trailer names the
 * app sends and reads are identities, never compounds.
 */
const WORD = /\bInfinitary(s\b|-(?=[A-ZÄÖÜ][a-zäöüß])(?!Active\b|Outside-Pull-Request\b)|\b)/g;

/**
 * English words that send a report to the product's maker: in a fork the
 * reports go to the fork's own project, so they name it (docs/fork-brand.md,
 * "Links"). The other languages keep their word for the creator, which the
 * name then reads as the fork's own.
 */
const OWN_PROJECT = /Infinitary\\?['\u2019]s maker\b/g;

// Private-use marks for an occurrence the swap changes, so the grammar below
// touches only those and never an article before a name that stays.
const MARK = "\uE000";
const MARK_HYPHEN = "\uE001";

/** Files of the app's source whose bare "Infinitary" is a word a person reads. */
export const BARE_SHOWN: readonly string[] = [
  "src/main/trayIcon.ts",
  "src/main/app.ts",
  "src/main/personWord.ts",
  "src/main/savedDataRefusal.ts",
  "src/main/reset/couldNotStart.ts",
  "src/main/reset/screen.ts",
  "src/main/reset/held.ts",
  "src/main/host/windowsFreshAuthentication.ts",
  "src/core/integrations/loopback.ts",
  "src/main/view/viewBackend.ts",
  "src/core/placed/fseventsdCards.ts",
  "src/core/placed/fseventsdOffCards.ts",
  "src/core/update/windowsInstall.ts",
  "src/renderer/index.html",
];

/**
 * Phrases a person reads in a build's own words that stand alone, so the
 * sentence rule would leave them: swapped in any bundled module.
 */
export const SHOWN_PHRASES: readonly string[] = [
  "Infinitary Inbox",
  "--app-name=Infinitary",
  "Name=Infinitary",
];

export type Mode = "catalog" | "code";

const FILE_ENDINGS = /^\.(exe|app|zip|dmg|AppImage|desktop|lnk|plist|json|txt|sh|cmd|deb|rpm|pkg|msi)\b/;

/**
 * Whether the occurrence at `[start, end)` names a file, a folder, a company
 * or a command's own output rather than a word a person reads.
 */
export function isIdentity(text: string, start: number, end: number): boolean {
  const tail = text.slice(end, end + 16);
  const before = text.slice(Math.max(0, start - 3), start);
  if (/^ Labs\b/.test(tail)) return true;
  if (FILE_ENDINGS.test(tail)) return true;
  // Infinitary-<version>-windows-x64.zip, Infinitary_...
  if (/^[-_][A-Za-z0-9${%]/.test(tail)) return true;
  // The line `work version` prints, which a command line and a check read back.
  if (/^ \$\{[^}]*\} · /.test(tail + text.slice(end + 16, end + 40))) return true;
  // A path: .../Infinitary/..., %APPDATA%\Infinitary, ~/Infinitary
  if (/^[\\/]/.test(tail) || /[\\/%]$/.test(before)) return true;
  return false;
}

/** Whether the occurrence sits in a sentence rather than standing as a name. */
function inSentence(text: string, start: number, end: number): boolean {
  const tail = text.slice(end, end + 3);
  const before = text.slice(Math.max(0, start - 2), start);
  if (/^( [a-z]|['’]s\b|\\['’]s\b|[.,:;!?…)]| \$\{)/.test(tail)) return true;
  return /[a-z] $/.test(before);
}

/** A name standing alone between quotes or tags: "Infinitary", <title>Infinitary</title>. */
function isBare(text: string, start: number, end: number): boolean {
  return /^["'`>]$/.test(text[start - 1] ?? "") && /^["'`<]$/.test(text[end] ?? "");
}

function isPhrase(text: string, start: number): boolean {
  return SHOWN_PHRASES.some((phrase) => {
    const at = phrase.indexOf("Infinitary");
    return text.startsWith(phrase, start - at);
  });
}

function startsWithVowel(name: string): boolean {
  return /^[aeiouh]/i.test(name);
}

const FRENCH_ELISIONS: Record<string, string> = {
  d: "de",
  qu: "que",
  j: "je",
  n: "ne",
  s: "se",
  c: "ce",
  m: "me",
  t: "te",
  jusqu: "jusque",
  lorsqu: "lorsque",
  puisqu: "puisque",
};

/** The grammar a name that is not "Infinitary" changes, applied around the marked occurrences: English articles and French elisions. */
function grammar(text: string, name: string): string {
  let out = text;
  if (!/^[aeiou]/i.test(name)) {
    // "an Infinitary" -> "a Miko Crew"
    out = out.replace(/\b([Aa])n (\uE000)/g, (_all, a: string, word: string) => `${a} ${word}`);
  }
  if (!startsWithVowel(name)) {
    // French: l'Infinitary, d'Infinitary, qu'Infinitary. A name beginning with a consonant takes no elision.
    out = out.replace(
      /(\bde |à )?\b(jusqu|lorsqu|puisqu|qu|d|l|j|n|s|c|m|t)\\?['’](\uE000)/gi,
      (_all, preposition: string | undefined, elided: string, word: string) => {
        const key = elided.toLowerCase();
        if (key === "l") {
          if (preposition?.toLowerCase() === "de ") return `du ${word}`;
          if (preposition?.toLowerCase() === "à ") return `au ${word}`;
          return `${preposition ?? ""}le ${word}`;
        }
        const full = FRENCH_ELISIONS[key];
        return `${preposition ?? ""}${full ?? elided} ${word}`;
      },
    );
  }
  return out;
}

/** What the swap does with the occurrence at `offset`: nothing, or what it writes for the matched word. */
function decide(
  text: string,
  match: string,
  suffix: string,
  offset: number,
  mode: Mode,
  options: { bare?: boolean },
): "keep" | "word" | "plural" | "compound" {
  if (suffix === "s") return mode === "catalog" ? "plural" : "keep";
  if (suffix === "-") return mode === "catalog" ? "compound" : "keep";
  const end = offset + match.length;
  if (isIdentity(text, offset, end)) return "keep";
  if (mode === "code" && !inSentence(text, offset, end)) {
    if (!(options.bare && isBare(text, offset, end)) && !isPhrase(text, offset)) return "keep";
  }
  return "word";
}

/** The text with every shown "Infinitary" swapped for `name`. */
export function swapBrand(
  text: string,
  name: string,
  mode: Mode,
  options: { bare?: boolean } = {},
): string {
  if (!text.includes("Infinitary")) return text;
  const marked = text.replace(OWN_PROJECT, () => `the ${name} project`).replace(WORD, (match, suffix: string, offset: number, whole: string) => {
    const word = match.slice(0, "Infinitary".length);
    const kind = decide(whole, word, suffix, offset, mode, options);
    if (kind === "keep") return match;
    if (kind === "plural") return `${MARK}s`;
    if (kind === "compound") return `${MARK_HYPHEN}-`;
    return MARK;
  });
  return grammar(marked, name)
    .replaceAll(MARK_HYPHEN, name.replace(/\s+/g, "-"))
    .replaceAll(MARK, name);
}

/**
 * The comments inside the frame bridge script, whose bytes a CSP hash pins
 * (scripts/brand-vite.ts, HASH_PINNED): they reach the bundles unswapped and
 * no one reads them.
 */
const PINNED_SCRIPT_COMMENT = /before the Infinitary rename/;

/** Each shown "Infinitary" the swap would still change, with its surroundings. */
export function leftovers(
  text: string,
  mode: Mode,
  options: { bare?: boolean } = {},
): { index: number; context: string }[] {
  const found: { index: number; context: string }[] = [];
  if (!text.includes("Infinitary")) return found;
  for (const match of text.matchAll(WORD)) {
    const start = match.index ?? 0;
    if (decide(text, "Infinitary", match[1] ?? "", start, mode, options) === "keep") continue;
    if (PINNED_SCRIPT_COMMENT.test(text.slice(Math.max(0, start - 11), start + 24))) continue;
    found.push({
      index: start,
      context: text.slice(Math.max(0, start - 40), start + match[0].length + 40).replace(/\s+/g, " "),
    });
  }
  return found;
}

/**
 * The install notice's own links: the fork's repository for the source, the
 * releases and the privacy statement, no Discord server of the project it was
 * made from, and the update check's mark going to the server the copy reads
 * (docs/fork-brand.md, "Links"). Applied before the name swap.
 */
export function ownNotice(text: string, repository: string): string {
  const page = `https://github.com/${repository}`;
  return text
    .replace("https://github.com/infinitary-labs/infinitary-apps", () => page)
    .replace("https://getinfinitary.com/privacy", () => `${page}/blob/main/PRIVACY.md`)
    .replace(/ Feedback is welcome on Discord: https:\/\/discord\.gg\/\S+/, () => ` Feedback goes to ${page}/issues.`)
    .replace("It sends back two things.", "It can send back two things.")
    .replace(
      "so Infinitary Labs, Inc. can see how many people use the alpha and where setup gets stuck",
      "so whoever runs the destination can see how many people use the alpha and where setup gets stuck, but only when the running app has a destination for them, one set when the build was made or in its environment at launch, and with none, nothing is sent; a site ID set without a host sends them to Infinitary Labs, Inc.'s diagnostics host, not to this project",
    )
    .replace(
      "The second goes whatever Diagnostics says: a copy that checks Infinitary\u2019s download server for updates also tells Infinitary Labs, Inc. on that check",
      "The second goes whatever Diagnostics says: an installed Mac or Linux copy that checks for updates also tells the server it reads on that check",
    )
    .replace(
      "so it can count the computers using Infinitary.",
      "so it can count the computers using it; a Windows copy, and a copy run from source or installed with Homebrew, sends no such mark.",
    );
}
