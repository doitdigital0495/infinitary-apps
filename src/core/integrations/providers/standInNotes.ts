import { z } from "zod";
import type { IntegrationActionSpec, IntegrationSplit } from "../binding";

/**
 * The stand-in's notes: a kind's actions before and after it split its broad
 * ones into named groups (docs/integrations.md, "Splitting an action"), so a
 * run can choose for a group and carry a choice over without a real account.
 * The stand-in offers them when its folder's `notes.txt` says `broad` or
 * `split`.
 */
export type StandInNotes = "broad" | "split";

const note = z.string().min(1);
// i18n-exempt: a stand-in's words, which only a test run shows
const DOES = {
  read: "Read the stand-in's notes: all of them, one by `note`, or those a `search` finds.",
  change: "Change the stand-in's notes: `do` says create, rename, move, label or delete.",
  share: "Share the stand-in's notes: a note to someone, or with `say` a comment on it.",
};

const readInput = z.strictObject({ note: note.optional(), search: z.string().optional() });
const changeInput = z.strictObject({
  do: z.enum(["create", "rename", "move", "label", "delete"]),
  note,
  to: z.string().optional(),
});
const shareInput = z.strictObject({ note, to: note.optional(), say: note.optional() });

// i18n-exempt: a stand-in's words, which only a test run shows
const BROAD: IntegrationActionSpec[] = [
  {
    name: "read_notes",
    label: "Read notes",
    effect: "reads",
    description: DOES.read,
    input: readInput,
  },
  {
    name: "change_notes",
    label: "Change notes",
    effect: "changes",
    description: DOES.change,
    input: changeInput,
  },
  {
    name: "share_notes",
    label: "Share notes",
    effect: "sends",
    description: DOES.share,
    input: shareInput,
  },
];

// i18n-exempt: a stand-in's words, which only a test run shows
const GROUPS = {
  read: { id: "read_notes", label: "Read notes" },
  change: { id: "change_notes", label: "Change notes" },
  share: { id: "share_notes", label: "Share notes" },
};
const one = z.strictObject({ note });
const oneTo = z.strictObject({ note, to: z.string().min(1) });

// i18n-exempt: a stand-in's words, which only a test run shows
const SPLIT: IntegrationActionSpec[] = [
  {
    name: "list_notes",
    label: "List notes",
    group: GROUPS.read,
    effect: "reads",
    description: "Every note's name.",
    input: z.strictObject({}),
  },
  {
    name: "read_note",
    label: "Read a note",
    group: GROUPS.read,
    effect: "reads",
    description: "One note whole.",
    input: one,
  },
  {
    name: "search_notes",
    label: "Search notes",
    group: GROUPS.read,
    effect: "reads",
    description: "The notes that hold these words.",
    input: z.strictObject({ search: z.string().min(1) }),
  },
  {
    name: "create_note",
    label: "Create a note",
    group: GROUPS.change,
    effect: "changes",
    description: "A new note with this name.",
    input: one,
  },
  {
    name: "rename_note",
    label: "Rename a note",
    group: GROUPS.change,
    effect: "changes",
    description: "Give a note another name.",
    input: oneTo,
  },
  {
    name: "move_note",
    label: "Move a note",
    group: GROUPS.change,
    effect: "changes",
    description: "Put a note in another folder.",
    input: oneTo,
  },
  {
    name: "label_note",
    label: "Label a note",
    group: GROUPS.change,
    effect: "changes",
    description: "Put a label on a note.",
    input: oneTo,
  },
  {
    name: "delete_note",
    label: "Delete a note",
    group: GROUPS.change,
    effect: "changes",
    startsOff: true,
    description: "Delete a note for good.",
    input: one,
  },
  {
    name: "share_note",
    label: "Share a note",
    group: GROUPS.share,
    effect: "sends",
    description: "Send a note to someone.",
    input: oneTo,
  },
  {
    name: "comment_note",
    label: "Comment on a note",
    group: GROUPS.share,
    effect: "sends",
    description: "Leave a comment everyone with the note reads.",
    input: z.strictObject({ note, say: note }),
  },
];

export const STAND_IN_SPLITS: IntegrationSplit[] = [
  {
    name: "read_notes",
    was: { descriptions: [DOES.read], effect: "reads" },
    covers: ["list_notes", "read_note", "search_notes"],
    resolve: (input) => {
      const old = readInput.safeParse(input);
      // i18n-exempt: a stand-in's words, which only a test run shows
      if (!old.success) return { refused: "Give at most a note or a search." };
      const { note: named, search } = old.data;
      if (named !== undefined) return { action: "read_note", input: { note: named } };
      return search
        ? { action: "search_notes", input: { search } }
        : { action: "list_notes", input: {} };
    },
  },
  {
    name: "change_notes",
    was: { descriptions: [DOES.change], effect: "changes" },
    covers: ["create_note", "rename_note", "move_note", "label_note", "delete_note"],
    resolve: (input) => {
      const old = changeInput.safeParse(input);
      // i18n-exempt: a stand-in's words, which only a test run shows
      if (!old.success) return { refused: "Say in do what to change, and name the note." };
      const { do: change, ...rest } = old.data;
      return { action: `${change}_note`, input: rest };
    },
  },
  {
    name: "share_notes",
    was: { descriptions: [DOES.share], effect: "sends" },
    covers: ["share_note", "comment_note"],
    resolve: (input) => {
      const old = shareInput.safeParse(input);
      // i18n-exempt: a stand-in's words, which only a test run shows
      if (!old.success) return { refused: "Name the note, and who gets it or what to say." };
      return { action: old.data.say === undefined ? "share_note" : "comment_note", input };
    },
  },
];

export const standInNotes = (notes: StandInNotes): IntegrationActionSpec[] =>
  notes === "broad" ? BROAD : SPLIT;
