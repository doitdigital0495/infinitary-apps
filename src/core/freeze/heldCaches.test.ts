import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { sessionRecordStores } from "../storage/sessionRecordStore";
import { heldBytes } from "./heldBytes";
import { heldTranscriptCopies } from "./heldCaches";

// INA-450 (INA-417's plan): the memory reading sizes the first mate's and the
// crew's transcript copies apart, loads no new lines and never holds the main
// thread for a whole cache.

const SESSION = "8c300001-235a-429d-a3ec-f812f73b4e00";
const TRANSCRIPT = readFileSync(
  resolve(
    __dirname,
    `../../../tests/fixtures/replay/handoff-approval/crewmates/8c300001/sessions/${SESSION}.jsonl`,
  ),
  "utf8",
);

function record(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${SESSION}.jsonl`), TRANSCRIPT);
}

describe("the memory reading's held caches", () => {
  it("counts the first mate's transcript copy apart from the crew's", () => {
    const root = scratchDir("infinitary-held-copies-");
    const firstmate = join(root, "firstmate", "claude");
    const crew = join(root, "crewmates", "8c300001", "sessions");
    record(firstmate);
    record(crew);
    const stores = sessionRecordStores();
    const held = () => heldTranscriptCopies(stores.all(), firstmate);
    stores.of(crew);
    expect(held()).toEqual({ firstmateTranscripts: [], crewTranscripts: [] });
    const { entries } = stores.of(crew).index(SESSION);
    expect(held()).toEqual({ firstmateTranscripts: [], crewTranscripts: [entries] });
    stores.of(firstmate).index(SESSION);
    expect(held().firstmateTranscripts).toHaveLength(1);
  });

  it("reads no line the copy gained since it was parsed", () => {
    const dir = join(scratchDir("infinitary-held-unread-"), "sessions");
    record(dir);
    const stores = sessionRecordStores();
    const lines = stores.of(dir).index(SESSION).entries.length;
    writeFileSync(join(dir, `${SESSION}.jsonl`), TRANSCRIPT + TRANSCRIPT);
    expect(stores.of(dir).heldEntries()[0]).toHaveLength(lines);
  });

  it("gives the main thread back between slices of a count", async () => {
    const entries = TRANSCRIPT.trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    // A slice of no length: the walk pauses at its first look at the clock.
    await heldBytes([entries], 0);
    expect(ran).toBe(true);
  });
});
