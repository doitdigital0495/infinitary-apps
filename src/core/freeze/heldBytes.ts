/**
 * The heap bytes a cache's parsed values hold, counted by walking them, so the
 * memory reading can size each cache without a heap snapshot
 * (docs/freeze-recorder.md, "The caches"). The sizes are V8's with pointer
 * compression, as Electron builds it: 4 bytes a tagged field, a string 12 bytes
 * of header and one or two a character, rounded to 4. `JSON.parse` keeps one
 * copy of each string up to `V8_INTERNED_STRING_LENGTH` long, so such a string counts
 * once; a longer string or an object two values share is counted at each, and a `Map` or class instance counts only
 * its own enumerable fields: a transcript copy's entry counts its ids, never where its line stands in the file.
 */

/** How long one slice of the walk holds the main thread before it lets other work run. */
export const HELD_SLICE_MS = 4;
/** The clock is read once in this many values: reading it costs more than sizing one. */
const VALUES_PER_CLOCK_READ = 64;
const TWO_BYTE = /[\u0100-\uffff]/;
/** V8's `kMaxInternalizedStringValueLength`: values this long or shorter are interned by `JSON.parse`. */
const V8_INTERNED_STRING_LENGTH = 10;

function ownBytes(value: unknown, stack: unknown[], shared: Set<string>): number {
  if (typeof value === "string") {
    if (value.length <= V8_INTERNED_STRING_LENGTH) {
      if (shared.has(value)) return 0;
      shared.add(value);
    }
    const width = TWO_BYTE.test(value) ? 2 : 1;
    return 12 + ((value.length * width + 3) & ~3);
  }
  // A small integer lives in the field itself; any other number is its own object.
  if (typeof value === "number") {
    return Number.isInteger(value) && Math.abs(value) < 2 ** 30 ? 0 : 12;
  }
  if (value === null || typeof value !== "object") return 0;
  if (Array.isArray(value)) {
    for (const item of value) stack.push(item);
    return 24 + 4 * value.length;
  }
  let fields = 0;
  for (const key in value) {
    fields += 1;
    stack.push((value as Record<string, unknown>)[key]);
  }
  return 12 + 4 * fields;
}

/**
 * The bytes `roots` hold, giving the main thread back after every `sliceMs` of
 * walking. The values must hold no cycle: parsed JSON holds none.
 */
export async function heldBytes(
  roots: readonly unknown[],
  sliceMs = HELD_SLICE_MS,
): Promise<number> {
  const stack: unknown[] = [];
  const shared = new Set<string>();
  let bytes = 0;
  let values = 0;
  let sliceStart = performance.now();
  for (const root of roots) {
    stack.push(root);
    while (stack.length > 0) {
      bytes += ownBytes(stack.pop(), stack, shared);
      values += 1;
      if (values % VALUES_PER_CLOCK_READ === 0 && performance.now() - sliceStart >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        sliceStart = performance.now();
      }
    }
  }
  return bytes;
}
