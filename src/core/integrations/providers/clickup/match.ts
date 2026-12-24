/**
 * Finding a task or a Space by the words a person remembers: whole words,
 * parts of words and small spelling slips. ClickUp's API has no search of
 * its own.
 */

const plain = (value: string): string =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const termsOf = (query: string): string[] =>
  plain(query)
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean);

/** Whether two words differ by at most `most` letters added, dropped or changed. */
function within(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          (row[j] as number) + 1,
          (next[j - 1] as number) + 1,
          (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    if (Math.min(...next) > most) return false;
    row = next;
  }
  return (row[b.length] as number) <= most;
}

function termScore(term: string, value: string, valueTerms: readonly string[]): number {
  if (value === term) return 1;
  if (valueTerms.includes(term)) return 0.9;
  if (term.length >= 2 && value.includes(term)) return 0.6;
  const slips = term.length >= 8 ? 2 : term.length >= 4 ? 1 : 0;
  return slips > 0 && valueTerms.some((word) => within(term, word, slips)) ? 0.4 : 0;
}

/**
 * How well `fields` answer the search, 0 for not at all. Every term that is
 * found adds to it, so an entry with all of them comes before one with some;
 * a field's weight says how much a match there counts.
 */
export function score(
  terms: readonly string[],
  fields: readonly { text: string; weight: number }[],
): number {
  const read = fields
    .filter((field) => field.text)
    .map((field) => ({ ...field, text: plain(field.text), terms: termsOf(field.text) }));
  return terms.reduce(
    (total, term) =>
      total +
      Math.max(0, ...read.map((field) => field.weight * termScore(term, field.text, field.terms))),
    0,
  );
}
