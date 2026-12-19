/**
 * The fork's word swap (docs/fork-brand.md). The source keeps upstream's word
 * "Infinitary", so an upstream sync never conflicts on a name; a build swaps
 * the word a person reads for the name in packaging/brand.json, and a check
 * on the packed app fails when a read one is left.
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

const WORD = /\bInfinitary\b/g;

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

/** The grammar a name that is not "Infinitary" changes: English articles, French elisions, German compounds and plurals. */
function grammar(text: string, name: string): string {
  let out = text;
  const spaced = name.replace(/\s+/g, " ");
  if (!/^[aeiou]/i.test(name)) {
    // "an Infinitary" -> "a Miko Crew"
    out = out.replace(/\b([Aa])n (Infinitary\b)/g, (_all, a: string, word: string) => `${a} ${word}`);
  }
  if (!startsWithVowel(name)) {
    // French: l'Infinitary, d'Infinitary, qu'Infinitary. A name beginning with a consonant takes no elision.
    out = out.replace(
      /(\bde |à )?\b(jusqu|lorsqu|puisqu|qu|d|l|j|n|s|c|m|t)\\?['’](Infinitary\b)/gi,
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
  // German: Infinitary-Fenster -> Miko-Crew-Fenster, Infinitarys -> Miko Crews.
  out = out.replace(/\bInfinitary-(?=[A-ZÄÖÜ][a-zäöüß])/g, `${spaced.replace(/ /g, "-")}-`);
  out = out.replace(/\bInfinitarys\b/g, `${spaced}s`);
  return out;
}

/** The text with every shown "Infinitary" swapped for `name`. */
export function swapBrand(
  text: string,
  name: string,
  mode: Mode,
  options: { bare?: boolean } = {},
): string {
  if (!text.includes("Infinitary")) return text;
  const prepared = grammar(text, name);
  return prepared.replace(WORD, (match, offset: number, whole: string) => {
    const end = offset + match.length;
    if (isIdentity(whole, offset, end)) return match;
    if (mode === "code" && !inSentence(whole, offset, end)) {
      if (!(options.bare && isBare(whole, offset, end)) && !isPhrase(whole, offset)) return match;
    }
    return name;
  });
}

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
    const end = start + match[0].length;
    if (isIdentity(text, start, end)) continue;
    if (mode === "code" && !inSentence(text, start, end)) {
      if (!(options.bare && isBare(text, start, end)) && !isPhrase(text, start)) continue;
    }
    found.push({
      index: start,
      context: text.slice(Math.max(0, start - 40), end + 40).replace(/\s+/g, " "),
    });
  }
  return found;
}
