import { servedNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationActionSpec, IntegrationAnswer } from "../../binding";
import { copyTabScope, googleFileScope, newGoogleFileScope } from "../../scopes";
import { answer, DRIVE_READ_CHARS, fileIdSchema } from "./drive";
import { GOOGLE_GROUPS } from "./groups";
import { GoogleAsksToConfirm, type GoogleTool, GoogleToolRefused } from "./mcp";

/**
 * Sheets on the Google row (docs/integrations.md, "Google"). A new
 * spreadsheet is made by Drive's MCP server; everything else goes through
 * Sheets' MCP server. Emptying cells starts off, and no action deletes a
 * tab, a row or a column.
 */

/** The most rows one change writes, and cells in a row: a few thousand rows of a working tracker. */
const MOST_ROWS = 5_000;
const MOST_CELLS_A_ROW = 200;
/** The most tabs a new spreadsheet is made with. */
const MOST_TABS = 20;
/** The most rows or columns one insert adds, and ranges one clear empties. */
const MOST_INSERTED = 1_000;
const MOST_RANGES = 20;

// i18n-exempt: served to the crew, which stays English
const oneLine = (most: number) =>
  z
    .string()
    .min(1)
    .max(most)
    .regex(/^[^\r\n]*$/, "one line, with no line breaks");
/** A range in A1 notation, a tab's name in it when it is not the first tab: `Budget!A1:C20`. */
const rangeSchema = oneLine(256);
const tabSchema = oneLine(100);
const cell = z.union([z.string().max(50_000), z.number().finite(), z.boolean(), z.null()]);
const rowsSchema = z.array(z.array(cell).max(MOST_CELLS_A_ROW)).min(1).max(MOST_ROWS);
type Rows = z.infer<typeof rowsSchema>;
/** Rows of formulas. Null leaves a cell as it is. */
const formulasSchema = z
  .array(
    z
      .array(
        z.union([
          // i18n-exempt: served to the crew, which stays English
          z
            .string()
            .max(50_000)
            .regex(/^=[\s\S]/, "a formula, starting with ="),
          z.null(),
        ]),
      )
      .max(MOST_CELLS_A_ROW),
  )
  .min(1)
  .max(MOST_ROWS);

export const SHEETS_ACTIONS: readonly IntegrationActionSpec[] = [
  {
    name: "read_sheet",
    get label() {
      return m.integrationsGoogleActionReadSheet();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description: `Read a Google Sheet by its id. Without range, the answer lists its tabs, each with its rows and columns. With range in A1 notation (Budget!A1:D40; the first tab when no tab is named), it answers the cells' values as the sheet shows them, row by row, with empty trailing cells left out, cut after ${servedNumber(DRIVE_READ_CHARS)} characters, when cut says so.`,
    input: z.strictObject({ id: fileIdSchema, range: rangeSchema.optional() }),
  },
  {
    name: "read_sheet_details",
    get label() {
      return m.integrationsGoogleActionReadSheetDetails();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "reads",
    // i18n-exempt: served to the crew, which stays English
    description:
      "Read how a Google Sheet is set up by its id, never its cells: its name, link, language and time zone, each tab in order with its rows, columns, frozen rows and columns and whether it is hidden, and its named ranges in A1 notation.",
    input: z.strictObject({ id: fileIdSchema }),
  },
  {
    name: "create_spreadsheet",
    get label() {
      return m.integrationsGoogleActionCreateSpreadsheet();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: newGoogleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description: `Create a Google Sheet named title, at the top of My Drive or in folder, a folder's id from search_files. tabs names its tabs in order (one tab when omitted). rows fill the first tab from A1, entered as if typed, so numbers, dates and formulas starting with = are read as such; each cell is text, a number, true or false, or null to leave it empty. The answer names the new sheet's id and link. Its approval state controls whether the host asks.`,
    input: z
      .strictObject({
        title: z.string().min(1).max(256),
        tabs: z.array(tabSchema).min(1).max(MOST_TABS).optional(),
        rows: rowsSchema.optional(),
        folder: fileIdSchema.optional(),
      })
      .refine(
        (v) => !v.tabs || new Set(v.tabs.map((tab) => tab.toLowerCase())).size === v.tabs.length,
        // i18n-exempt: served to the crew, which stays English
        { message: "each tab needs its own name" },
      ),
  },
  {
    name: "update_cells",
    get label() {
      return m.integrationsGoogleActionUpdateCells();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description:
      "Set the cells of a range in a Google Sheet by its id: range in A1 notation (Budget!B2:D4) and rows of values from its top left cell. entered is typed when omitted, which reads each value as if typed, so numbers, dates and formulas starting with = become such; exact keeps each value as given, so =1+1 and 0012 stay text. A cell is text, a number, true or false, or null to leave it as it is. The answer names the range changed and how many cells. Its approval state controls whether the host asks, for each spreadsheet.",
    input: z.strictObject({
      id: fileIdSchema,
      range: rangeSchema,
      rows: rowsSchema,
      entered: z.enum(["typed", "exact"]).optional(),
    }),
  },
  {
    name: "append_rows",
    get label() {
      return m.integrationsGoogleActionAppendRows();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description:
      "Add rows to a Google Sheet by its id, right after the last filled row of the table found in tab (a tab's name) or range (A1 notation); name one. Nothing already there is overwritten. Each value is entered as if typed, so numbers, dates and formulas starting with = are read as such; update_cells with entered exact sets text such as 0012 after. A cell is text, a number, true or false, or null to leave it empty. The answer names the range the rows went into. Its approval state controls whether the host asks, for each spreadsheet.",
    input: z
      .strictObject({
        id: fileIdSchema,
        tab: tabSchema.optional(),
        range: rangeSchema.optional(),
        rows: rowsSchema,
      })
      .refine((v) => (v.tab === undefined) !== (v.range === undefined), {
        // i18n-exempt: served to the crew, which stays English
        message: "name exactly one of tab or range",
      }),
  },
  {
    name: "update_formulas",
    get label() {
      return m.integrationsGoogleActionUpdateFormulas();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description:
      "Set formulas in a range of a Google Sheet by its id: range in A1 notation (Budget!D2:D4) and rows of formulas from its top left cell, each starting with = (=B2*C2), or null to leave a cell as it is. update_cells sets values. The answer names the range changed and how many cells.",
    input: z.strictObject({
      id: fileIdSchema,
      range: rangeSchema,
      formulas: formulasSchema,
    }),
  },
  {
    name: "add_tab",
    get label() {
      return m.integrationsGoogleActionAddTab();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description:
      "Add an empty tab named name to a Google Sheet by its id, after its last tab. A name the sheet already has is refused.",
    input: z.strictObject({ id: fileIdSchema, name: tabSchema }),
  },
  {
    name: "rename_tab",
    get label() {
      return m.integrationsGoogleActionRenameTab();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description:
      "Give one tab of a Google Sheet a new name, by the sheet's id and the tab's name now. Formulas that name the tab follow it.",
    input: z.strictObject({ id: fileIdSchema, tab: tabSchema, name: tabSchema }),
  },
  {
    name: "copy_tab",
    get label() {
      return m.integrationsGoogleActionCopyTab();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: copyTabScope,
    // i18n-exempt: served to the crew, which stays English
    description:
      "Copy one tab of a Google Sheet, by the sheet's id and the tab's name, into the same sheet, or into another when to names that sheet's id. The tab itself is not changed. The answer names the copy, which Google calls Copy of and the tab's name; rename_tab gives it another.",
    input: z.strictObject({
      id: fileIdSchema,
      tab: tabSchema,
      to: fileIdSchema.optional(),
    }),
  },
  {
    name: "insert_rows_or_columns",
    get label() {
      return m.integrationsGoogleActionInsertRowsOrColumns();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    // i18n-exempt: served to the crew, which stays English
    description: `Insert empty rows or columns into one tab of a Google Sheet, by the sheet's id and the tab's name. before is the row number (12) or column letter (C) they go in front of; count is how many, up to ${servedNumber(MOST_INSERTED)}, one when omitted. What is there moves down or right, formulas follow it, and nothing is overwritten.`,
    input: z
      .strictObject({
        id: fileIdSchema,
        tab: tabSchema,
        what: z.enum(["rows", "columns"]),
        // i18n-exempt: served to the crew, which stays English
        before: z
          .string()
          .regex(/^([1-9]\d{0,7}|[A-Za-z]{1,3})$/, "a row number or a column letter"),
        count: z.number().int().min(1).max(MOST_INSERTED).optional(),
      })
      .refine((v) => /^\d/.test(v.before) === (v.what === "rows"), {
        path: ["before"],
        // i18n-exempt: served to the crew, which stays English
        message: "a row number for rows, a column letter for columns",
      }),
  },
  {
    name: "clear_cells",
    get label() {
      return m.integrationsGoogleActionClearCells();
    },
    group: GOOGLE_GROUPS.sheets,
    effect: "changes",
    scope: googleFileScope("spreadsheet"),
    startsOff: true,
    // i18n-exempt: served to the crew, which stays English
    description:
      "Empty the cells of one or more ranges of a Google Sheet by its id: ranges in A1 notation (Budget!B2:D4), up to 20. Values and formulas go; formatting, rows and columns stay. A tab's name alone empties the whole tab. The captain can bring them back from the sheet's version history. The answer names the ranges emptied.",
    input: z.strictObject({
      id: fileIdSchema,
      ranges: z.array(rangeSchema).min(1).max(MOST_RANGES),
    }),
  },
];

/** A sheet's link, as Google's own editor opens it. */
const sheetLink = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`;

/** A tab's name as A1 notation reads it: in single quotes, a quote in it doubled. */
export function quotedTab(tab: string): string {
  return `'${tab.replaceAll("'", "''")}'`;
}

/** What Sheets' MCP server wraps its Sheets API answer in. */
const contentOf = (body: Record<string, unknown>) =>
  (body.content && typeof body.content === "object" ? body.content : {}) as Record<string, unknown>;

/**
 * Set a range's cells. Both of Google's Sheets MCP setters take no input
 * option and enter every value as a person types it (a live call turned
 * `0012` into 12 and `=1+1` into 2 through `update_values` too), so exact
 * entry gives each text cell Sheets' leading `'`, which keeps the rest as
 * text and is not shown. An empty text cell stays empty, since `'` alone
 * would enter nothing either.
 */
async function setCells(
  sheets: GoogleTool,
  id: string,
  range: string,
  rows: Rows,
  entered: "typed" | "exact",
): Promise<Record<string, unknown>> {
  const formulas =
    entered === "typed"
      ? rows
      : rows.map((row) =>
          row.map((cell) => (typeof cell === "string" && cell !== "" ? `'${cell}` : cell)),
        );
  return sheets("update_formulas", { spreadsheetId: id, range, formulas }, true);
}

type Tab = {
  sheetId?: number;
  title?: string;
  hidden?: boolean;
  gridProperties?: {
    rowCount?: number;
    columnCount?: number;
    frozenRowCount?: number;
    frozenColumnCount?: number;
  };
};
/** A block of cells as Sheets counts it: from zero, its end left out, and a side it leaves out unbounded. */
type GridRange = {
  sheetId?: number;
  startRowIndex?: number;
  endRowIndex?: number;
  startColumnIndex?: number;
  endColumnIndex?: number;
};

/** A spreadsheet's tabs in order. */
const tabsOf = (sheet: Record<string, unknown>): Tab[] =>
  ((sheet.sheets as { properties?: Tab }[] | undefined) ?? []).map((tab) => tab.properties ?? {});

/** A tab by its name, as Sheets reads one: capitals make no difference. Google's JSON leaves out an id of zero. */
async function tabIdOf(sheets: GoogleTool, id: string, name: string): Promise<number> {
  const sheet = contentOf(
    await sheets("get_spreadsheet", {
      spreadsheetId: id,
      fields: ["sheets.properties.sheetId", "sheets.properties.title"],
    }),
  );
  const tabs = tabsOf(sheet);
  const tab =
    tabs.find((entry) => entry.title === name) ??
    tabs.find((entry) => entry.title?.toLowerCase() === name.toLowerCase());
  if (!tab)
    throw new GoogleToolRefused(
      // i18n-exempt: words served to the crew, which stay English
      `The sheet has no tab named ${name}. Its tabs: ${tabs.map((entry) => entry.title).join(", ")}.`,
    );
  return tab.sheetId ?? 0;
}

/** A column's letters from its place, counted from zero. */
function columnName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

/** A column's place from its letters, counted from zero. */
const columnIndex = (letters: string) =>
  [...letters.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** A named range in A1 notation, as every range input here takes one. */
function a1Of(range: GridRange, tabs: readonly Tab[]): string | undefined {
  const tab = tabs.find((entry) => (entry.sheetId ?? 0) === (range.sheetId ?? 0));
  if (tab?.title === undefined) return undefined;
  const { endRowIndex, endColumnIndex } = range;
  const rows = tab.gridProperties?.rowCount ?? 1;
  const columns = tab.gridProperties?.columnCount ?? 1;
  const from = `${columnName(range.startColumnIndex ?? 0)}${(range.startRowIndex ?? 0) + 1}`;
  const to = `${columnName((endColumnIndex ?? columns) - 1)}${endRowIndex ?? rows}`;
  return `${quotedTab(tab.title)}!${from === to ? from : `${from}:${to}`}`;
}

/** What a change to cells did, by Google's own count. */
const changedCells = (id: string, done: Record<string, unknown>) =>
  answer({
    id,
    ...(typeof done.updatedRange === "string" ? { range: done.updatedRange } : {}),
    ...(typeof done.updatedCells === "number" ? { cells: done.updatedCells } : {}),
    link: sheetLink(id),
  });

/** The rows that fit in the answer's characters, and whether any were left out. */
function fitting(values: unknown[][]): { values: unknown[][]; cut: boolean } {
  let used = 0;
  for (let at = 0; at < values.length; at += 1) {
    used += JSON.stringify(values[at]).length + 1;
    if (used > DRIVE_READ_CHARS) return { values: values.slice(0, at), cut: true };
  }
  return { values, cut: false };
}

/** Run one Sheets action whose input already passed its schema. */
export async function runSheetsAction(
  drive: GoogleTool,
  sheets: GoogleTool,
  action: string,
  input: unknown,
): Promise<IntegrationAnswer> {
  switch (action) {
    case "read_sheet": {
      const { id, range } = input as { id: string; range?: string };
      if (range !== undefined) {
        const body = await sheets("get_values", { spreadsheetId: id, range });
        const values = Array.isArray(body.values) ? (body.values as unknown[][]) : [];
        const kept = fitting(values);
        return answer({
          id,
          range: typeof body.range === "string" ? body.range : range,
          values: kept.values,
          ...(kept.cut ? { cut: true, rows: values.length } : {}),
        });
      }
      const sheet = contentOf(
        await sheets("get_spreadsheet", {
          spreadsheetId: id,
          fields: [
            "properties.title",
            "sheets.properties.title",
            "sheets.properties.gridProperties",
          ],
        }),
      );
      const title = (sheet.properties as { title?: unknown } | undefined)?.title;
      return answer({
        id,
        ...(typeof title === "string" ? { name: title } : {}),
        link: sheetLink(id),
        tabs: tabsOf(sheet).map((tab) => ({
          name: tab.title,
          rows: tab.gridProperties?.rowCount ?? 0,
          columns: tab.gridProperties?.columnCount ?? 0,
        })),
      });
    }
    case "read_sheet_details": {
      const { id } = input as { id: string };
      const sheet = contentOf(
        await sheets("get_spreadsheet", {
          spreadsheetId: id,
          fields: ["properties", "sheets.properties", "namedRanges"],
        }),
      );
      const about = (sheet.properties ?? {}) as {
        title?: string;
        locale?: string;
        timeZone?: string;
      };
      const tabs = tabsOf(sheet);
      const named = (sheet.namedRanges as { name?: string; range?: GridRange }[] | undefined) ?? [];
      return answer({
        id,
        ...(about.title ? { name: about.title } : {}),
        link: sheetLink(id),
        ...(about.locale ? { language: about.locale } : {}),
        ...(about.timeZone ? { time_zone: about.timeZone } : {}),
        tabs: tabs.map((tab) => ({
          name: tab.title,
          rows: tab.gridProperties?.rowCount ?? 0,
          columns: tab.gridProperties?.columnCount ?? 0,
          frozen_rows: tab.gridProperties?.frozenRowCount ?? 0,
          frozen_columns: tab.gridProperties?.frozenColumnCount ?? 0,
          ...(tab.hidden ? { hidden: true } : {}),
        })),
        named_ranges: named.map((entry) => ({
          name: entry.name,
          range: entry.range && a1Of(entry.range, tabs),
        })),
      });
    }
    case "update_formulas": {
      const v = input as { id: string; range: string; formulas: (string | null)[][] };
      const done = contentOf(
        await sheets(
          "update_formulas",
          { spreadsheetId: v.id, range: v.range, formulas: v.formulas },
          true,
        ),
      );
      return changedCells(v.id, done);
    }
    case "add_tab": {
      const v = input as { id: string; name: string };
      await sheets(
        "update_spreadsheet",
        { spreadsheetId: v.id, requests: [{ addSheet: { properties: { title: v.name } } }] },
        true,
      );
      return answer({ id: v.id, tab: v.name, link: sheetLink(v.id) });
    }
    case "rename_tab": {
      const v = input as { id: string; tab: string; name: string };
      const sheetId = await tabIdOf(sheets, v.id, v.tab);
      await sheets(
        "update_spreadsheet",
        {
          spreadsheetId: v.id,
          requests: [
            { updateSheetProperties: { properties: { sheetId, title: v.name }, fields: "title" } },
          ],
        },
        true,
      );
      return answer({ id: v.id, tab: v.name, was: v.tab, link: sheetLink(v.id) });
    }
    case "copy_tab": {
      const v = input as { id: string; tab: string; to?: string };
      const sheetId = await tabIdOf(sheets, v.id, v.tab);
      const to = v.to ?? v.id;
      const copy = contentOf(
        await sheets(
          "copy_sheet_to_another_spreadsheet",
          { spreadsheetId: v.id, sheetId, destinationSpreadsheetId: to },
          true,
        ),
      ) as Tab;
      return answer({ id: to, tab: copy.title, link: sheetLink(to) });
    }
    case "insert_rows_or_columns": {
      const v = input as {
        id: string;
        tab: string;
        what: "rows" | "columns";
        before: string;
        count?: number;
      };
      const count = v.count ?? 1;
      const startIndex = v.what === "rows" ? Number(v.before) - 1 : columnIndex(v.before);
      const sheetId = await tabIdOf(sheets, v.id, v.tab);
      await sheets(
        "insert_dimension",
        {
          spreadsheetId: v.id,
          sheetId,
          dimension: v.what === "rows" ? "ROWS" : "COLUMNS",
          startIndex,
          endIndex: startIndex + count,
        },
        true,
      );
      return answer({
        id: v.id,
        tab: v.tab,
        inserted: count,
        what: v.what,
        before: v.before,
        link: sheetLink(v.id),
      });
    }
    case "clear_cells": {
      const v = input as { id: string; ranges: string[] };
      const done = contentOf(
        await sheets("batch_clear_values", { spreadsheetId: v.id, ranges: v.ranges }, true),
      );
      return answer({
        id: v.id,
        cleared: Array.isArray(done.clearedRanges) ? done.clearedRanges : v.ranges,
        link: sheetLink(v.id),
      });
    }
    case "create_spreadsheet": {
      const v = input as { title: string; tabs?: string[]; rows?: Rows; folder?: string };
      const made = await drive(
        "create_file",
        {
          title: v.title,
          contentMimeType: "application/vnd.google-apps.spreadsheet",
          ...(v.folder ? { parentId: v.folder } : {}),
        },
        true,
      );
      const id = typeof made.id === "string" ? made.id : undefined;
      if (!id) throw new Error("Google Drive made the spreadsheet but named no id for it.");
      const named = {
        id,
        name: typeof made.title === "string" ? made.title : v.title,
        link: typeof made.viewUrl === "string" ? made.viewUrl : sheetLink(id),
        ...(v.folder ? { folder: v.folder } : {}),
      };
      // The sheet now exists: a later step that fails is answered beside it. One
      // Google stops to ask about goes to the captain, and the retry their answer
      // runs takes create_file's answer from this run (`GoogleRun`), so it makes no second sheet.
      try {
        if (v.tabs) {
          const first = contentOf(
            await sheets("get_spreadsheet", {
              spreadsheetId: id,
              fields: ["sheets.properties.sheetId"],
            }),
          );
          const sheetId =
            (first.sheets as { properties?: { sheetId?: number } }[] | undefined)?.[0]?.properties
              ?.sheetId ?? 0;
          const [rename, ...more] = v.tabs;
          await sheets(
            "update_spreadsheet",
            {
              spreadsheetId: id,
              requests: [
                {
                  updateSheetProperties: {
                    properties: { sheetId, title: rename },
                    fields: "title",
                  },
                },
                ...more.map((title) => ({ addSheet: { properties: { title } } })),
              ],
            },
            true,
          );
        }
        if (v.rows) {
          const tab = v.tabs?.[0];
          await setCells(sheets, id, tab ? `${quotedTab(tab)}!A1` : "A1", v.rows, "typed");
        }
      } catch (error) {
        if (error instanceof GoogleAsksToConfirm) throw error;
        return answer({
          ...named,
          // i18n-exempt: words served to the crew, which stay English
          incomplete: `The spreadsheet was made, but its tabs and rows were not all added: ${error instanceof Error ? error.message : String(error)} update_cells and append_rows can fill the tabs it has; add_tab adds a missing tab.`,
        });
      }
      return answer({
        ...named,
        ...(v.tabs ? { tabs: v.tabs } : {}),
        ...(v.rows ? { rows: v.rows.length } : {}),
      });
    }
    case "update_cells": {
      const v = input as { id: string; range: string; rows: Rows; entered?: "typed" | "exact" };
      return changedCells(
        v.id,
        contentOf(await setCells(sheets, v.id, v.range, v.rows, v.entered ?? "typed")),
      );
    }
    case "append_rows": {
      const v = input as { id: string; tab?: string; range?: string; rows: Rows };
      const done = contentOf(
        await sheets(
          "append_values",
          {
            spreadsheetId: v.id,
            range: v.range ?? quotedTab(v.tab ?? ""),
            values: v.rows,
          },
          true,
        ),
      );
      const updates = (done.updates ?? {}) as { updatedRange?: unknown; updatedRows?: unknown };
      return answer({
        id: v.id,
        ...(typeof updates.updatedRange === "string" ? { range: updates.updatedRange } : {}),
        rows: typeof updates.updatedRows === "number" ? updates.updatedRows : v.rows.length,
        link: sheetLink(v.id),
      });
    }
    default:
      throw new Error(`Sheets has no action ${action}.`);
  }
}
