import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type {
  IntegrationActionSpec,
  IntegrationBinding,
  IntegrationEventItem,
  IntegrationEventSpec,
} from "../binding";
import { STAND_IN_SPLITS, type StandInNotes, standInNotes } from "./standInNotes";

/**
 * A stand-in integration for a development or end-to-end run
 * (docs/automation.md, "Events"): one connection that tells an event each
 * time a line is added to `items.jsonl` in its folder, each line one item
 * as `{"id": ..., "summary": ...}`. Its cursor is how many lines it has
 * read; a cursor past the file's end - the file was cut short - is lost,
 * and the look starts again from now. Its one action, `count_items`,
 * reads how many items the file holds, so a run can ask for and approve a
 * call (docs/integrations.md, "Panels"). Its folder's `notes.txt` adds the
 * notes' actions (`standInNotes.ts`), and each of those that runs is a line
 * in `ran.jsonl`. It has no sign-in.
 * The composition root connects it only in an unpackaged run that names
 * the folder in `INFINITARY_STAND_IN_INTEGRATION`.
 */

const STAND_IN_ID = "stand-in";

export const STAND_IN_EVENT: IntegrationEventSpec = {
  name: "item_arrived",
  label: "An item arrives",
  description:
    "Each line added to the stand-in's items file; the summary is the line's own summary.",
  every: 1,
};
const ITEMS_FILE = "items.jsonl";
const NOTES_FILE = "notes.txt";
const RAN_FILE = "ran.jsonl";

export const STAND_IN_COUNT: IntegrationActionSpec = {
  name: "count_items",
  label: "Count the stand-in's items",
  effect: "reads",
  description: "How many items the stand-in's items file holds, as a sentence.",
  input: z.strictObject({}),
};

export type StandInIntegrationOptions = {
  /** The folder whose `items.jsonl` it reads. */
  dir: string;
};

export function standInIntegration(options: StandInIntegrationOptions): IntegrationBinding {
  const read = (): IntegrationEventItem[] => {
    let text: string;
    try {
      text = readFileSync(join(options.dir, ITEMS_FILE), "utf8");
    } catch {
      return [];
    }
    return text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as IntegrationEventItem);
  };
  const notes = (): StandInNotes | undefined => {
    let text: string;
    try {
      text = readFileSync(join(options.dir, NOTES_FILE), "utf8").trim();
    } catch {
      return undefined;
    }
    return text === "broad" || text === "split" ? text : undefined;
  };
  const noteActions = () => {
    const offered = notes();
    return offered ? standInNotes(offered) : [];
  };
  return {
    kind: "stand-in",
    connections: () => [
      {
        id: STAND_IN_ID,
        account: "stand-in",
        health: "ok",
        actions: [STAND_IN_COUNT, ...noteActions()],
        ...(notes() === "split" ? { splits: STAND_IN_SPLITS } : {}),
        events: [STAND_IN_EVENT],
      },
    ],
    look: async (_id, _event, cursor) => {
      const items = read();
      if (cursor === null) return { cursor: String(items.length), items: [] };
      const from = Number(cursor);
      if (!Number.isInteger(from) || from > items.length)
        return { cursor: String(items.length), items: [], resynced: true };
      return { cursor: String(items.length), items: items.slice(from) };
    },
    check: async () => {},
    remove: () => {},
    call: async (_id, action, input) => {
      if (noteActions().some((spec) => spec.name === action)) {
        appendFileSync(join(options.dir, RAN_FILE), `${JSON.stringify({ action, input })}\n`);
        return { text: `The stand-in ran ${action}.` };
      }
      if (action !== STAND_IN_COUNT.name)
        return { text: `The stand-in has no action "${action}".`, refused: "invalid" };
      const count = read().length;
      return { text: `The stand-in holds ${count} ${count === 1 ? "item" : "items"}.` };
    },
  };
}
