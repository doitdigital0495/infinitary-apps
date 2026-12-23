import { afterEach, describe, expect, it } from "vitest";
import type { StandInDriveFile } from "../../../../../tests/helpers/driveMcpStandIn";
import {
  call,
  lastCall,
  ran,
  ranOnceTurnedOn,
  sentAfterCard,
  signedInGoogle,
} from "../../../../../tests/helpers/googleActionCalls";
import type { GoogleWorld } from "../../../../../tests/helpers/googleWorld";

/**
 * INA-426's approved plan, from the captain's ask that every connection
 * offer far more, far finer actions: Drive's, Docs' and Sheets' new actions
 * on the Google row, each through the one tool Google's own server lists
 * for it. `googleActions.test.ts` holds the whole list and its rules.
 *
 * Google is the stand-in (`tests/helpers/driveMcpStandIn.ts`,
 * `tests/helpers/docsSheetsMcpStandIn.ts`), whose tools take only the
 * fields Google's own lists publish.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const ADA = "ada.park@gmail.com";
const FOLDER = "application/vnd.google-apps.folder";
const DOCUMENT = "application/vnd.google-apps.document";
const SPREADSHEET = "application/vnd.google-apps.spreadsheet";

const paragraph = (content: string, style = "NORMAL_TEXT", bullet?: { nestingLevel?: number }) => ({
  paragraph: {
    elements: [{ textRun: { content: `${content}\n` } }],
    paragraphStyle: { namedStyleType: style },
    ...(bullet ? { bullet: { listId: "kix.k1", ...bullet } } : {}),
  },
});
const row = (...cells: string[]) => ({
  tableCells: cells.map((cell) => ({ content: [paragraph(cell)] })),
});

/** A studio's Drive: two folders, a shot list with a comment, a budget and a CSV Lena shares. */
const drive = (): StandInDriveFile[] => [
  {
    id: "1FoLdEr0rtiz",
    title: "Ortiz Studio",
    mimeType: FOLDER,
    owner: ADA,
    modifiedTime: "2026-10-01T09:00:00.000Z",
  },
  {
    id: "1FoLdErOcT",
    title: "October shoot",
    mimeType: FOLDER,
    owner: ADA,
    modifiedTime: "2026-10-02T09:00:00.000Z",
  },
  {
    id: "1DoCsHoTlIsT",
    title: "October shoot shot list",
    mimeType: DOCUMENT,
    owner: ADA,
    modifiedTime: "2026-10-20T17:12:00.000Z",
    parentId: "1FoLdEr0rtiz",
    text: "Roof at 6am, then the courtyard.",
    description: "What we shoot, in order.",
    access: [{ id: "0417", type: "user", role: "reader", emailAddress: "lena@ortiz-studio.com" }],
    comments: [
      {
        commentId: "AAAABc1",
        headPost: {
          postId: "AAAABc1",
          authorName: "Lena Ortiz",
          content: "Is the roof permit in?",
          modifiedTime: "2026-10-20T18:00:00.000Z",
        },
        replies: [],
        status: "OPEN",
      },
    ],
    structure: [
      { sectionBreak: {} },
      paragraph("Shot list", "HEADING_1"),
      paragraph("Roof at 6am, then the courtyard."),
      paragraph("Lena: lights", "NORMAL_TEXT", {}),
      paragraph("the 85mm", "NORMAL_TEXT", { nestingLevel: 1 }),
      { table: { tableRows: [row("Shot", "Lens"), row("Roof | wide", "24mm")] } },
    ],
  },
  {
    id: "1ShEeTbUdGeT",
    title: "Shoot budget",
    mimeType: SPREADSHEET,
    owner: ADA,
    modifiedTime: "2026-10-18T11:30:00.000Z",
    tabs: [
      {
        sheetId: 0,
        title: "Costs",
        frozenRows: 1,
        rows: [
          ["Item", "Cost", "Paid"],
          ["Lights", 420, true],
          ["Permits", 180, false],
        ],
      },
      { sheetId: 7, title: "Crew rates", hidden: true, rows: [["Name", "Day rate"]] },
    ],
    namedRanges: [
      {
        namedRangeId: "k2",
        name: "Paid",
        range: {
          sheetId: 0,
          startRowIndex: 1,
          endRowIndex: 3,
          startColumnIndex: 2,
          endColumnIndex: 3,
        },
      },
    ],
  },
  {
    id: "1CsVcReWlIsT",
    title: "crew.csv",
    mimeType: "text/csv",
    owner: "lena@ortiz-studio.com",
    modifiedTime: "2026-10-21T08:00:00.000Z",
    text: "Name,Role\nLena,lights",
    bytes: Buffer.from("Name,Role\nLena,lights"),
    versions: [
      { id: "0B1", modifiedTime: "2026-10-21T08:00:00.000Z", lastModifyingUserName: "Lena Ortiz" },
    ],
  },
];

async function signedIn(): Promise<GoogleWorld> {
  const world = await signedInGoogle(cleanup);
  for (const file of drive()) world.google.files.set(file.id, file);
  world.google.sharedDrives.push(
    { id: "0AStUdIo", name: "Studio archive", createTime: "2024-03-01T10:00:00.000Z" },
    { id: "0AcLiEnTs", name: "Clients' galleries" },
  );
  return world;
}
const fileOf = (world: GoogleWorld, id: unknown) => {
  const file = world.google.files.get(String(id));
  if (!file) throw new Error(`No file ${String(id)} in the stand-in's Drive.`);
  return file;
};

describe("Drive's new actions", () => {
  it("lists the newest files, page by page, and those the captain changed", async () => {
    const world = await signedIn();
    const first = await ran(world, "list_recent_files", { max: 2 });
    expect(lastCall(world)?.args).toMatchObject({ orderBy: "recency", pageSize: 2 });
    expect(first.files).toEqual([
      expect.objectContaining({ name: "crew.csv" }),
      expect.objectContaining({ name: "October shoot shot list" }),
    ]);
    const rest = await ran(world, "list_recent_files", { max: 2, page: first.next_page });
    expect(rest.files).toEqual([expect.objectContaining({ name: "Shoot budget" })]);
    await ran(world, "list_recent_files", { by: "modified_by_me", max: 5 });
    expect(lastCall(world)?.args).toMatchObject({ orderBy: "lastModifiedByMe" });
  });

  it("reads a file's details without its content, and its comments when asked", async () => {
    const world = await signedIn();
    const details = await ran(world, "read_file_details", { id: "1DoCsHoTlIsT", comments: true });
    expect(details).toMatchObject({
      name: "October shoot shot list",
      folder: "1FoLdEr0rtiz",
      description: "What we shoot, in order.",
      captain_can: { edit: true, trash: true },
      comments: [
        {
          comment: "AAAABc1",
          by: "Lena Ortiz",
          text: "Is the roof permit in?",
          replies: [],
          resolved: false,
        },
      ],
    });
    expect(JSON.stringify(details)).not.toContain("courtyard");
    const plain = await ran(world, "read_file_details", { id: "1CsVcReWlIsT", comments: true });
    expect(plain).toMatchObject({ comments: [], captain_can: { trash: false } });
  });

  it("lists who can open a file, its versions, and the shared drives by name", async () => {
    const world = await signedIn();
    expect(await ran(world, "list_file_permissions", { id: "1DoCsHoTlIsT" })).toEqual({
      id: "1DoCsHoTlIsT",
      access: [
        { type: "user", email: ADA, role: "owner" },
        { type: "user", email: "lena@ortiz-studio.com", role: "reader" },
      ],
    });
    expect(await ran(world, "list_file_versions", { id: "1CsVcReWlIsT" })).toEqual({
      id: "1CsVcReWlIsT",
      versions: [
        {
          version: "0B1",
          modified: "2026-10-21T08:00:00.000Z",
          by: "Lena Ortiz",
          type: "text/csv",
        },
      ],
    });
    const drives = await ran(world, "list_shared_drives", { name: "clients' g", max: 10 });
    expect(drives).toEqual({
      shared_drives: [{ id: "0AcLiEnTs", name: "Clients' galleries" }],
    });
  });

  it("makes a folder and a plain file in it, which stays the type it was given", async () => {
    const world = await signedIn();
    const folder = await ran(world, "create_folder", { name: "Selects", folder: "1FoLdErOcT" });
    expect(fileOf(world, folder.id)).toMatchObject({ mimeType: FOLDER, parentId: "1FoLdErOcT" });
    const made = await ran(world, "create_file", {
      name: "selects.csv",
      text: "Shot,Pick\nRoof,3",
      type: "text/csv",
      folder: folder.id,
    });
    const file = fileOf(world, made.id);
    expect(file).toMatchObject({ mimeType: "text/csv", parentId: folder.id });
    expect(file.bytes?.toString()).toBe("Shot,Pick\nRoof,3");
    const both = { name: "a.txt", text: "a", base64: "YQ==", type: "text/plain" };
    expect((await call(world, "create_file", both)).refused).toBe("invalid");
    expect(
      (await call(world, "create_file", { ...both, base64: undefined, type: DOCUMENT })).refused,
    ).toBe("invalid");
  });

  it("renames, moves and copies a file, each changing that alone", async () => {
    const world = await signedIn();
    await ran(world, "rename_file", { id: "1DoCsHoTlIsT", name: "Shot list, final" });
    expect(lastCall(world)).toEqual({
      tool: "update_file",
      args: { fileId: "1DoCsHoTlIsT", title: "Shot list, final" },
    });
    await ran(world, "move_file", { id: "1DoCsHoTlIsT", folder: "1FoLdErOcT" });
    expect(lastCall(world)).toEqual({
      tool: "update_file",
      args: { fileId: "1DoCsHoTlIsT", parentId: "1FoLdErOcT" },
    });
    const copy = await ran(world, "copy_file", { id: "1DoCsHoTlIsT" });
    expect(copy.name).toBe("Copy of Shot list, final");
    expect(fileOf(world, copy.id).parentId).toBe("1FoLdErOcT");
    expect(fileOf(world, "1DoCsHoTlIsT")).toMatchObject({
      title: "Shot list, final",
      parentId: "1FoLdErOcT",
    });
  });

  it("puts a new version on a plain file, and says a Google Doc takes none", async () => {
    const world = await signedIn();
    const sent = await ran(world, "upload_file_version", {
      id: "1CsVcReWlIsT",
      base64: Buffer.from("Name,Role\nSam,camera").toString("base64"),
      type: "text/csv",
    });
    const file = fileOf(world, "1CsVcReWlIsT");
    expect(file.bytes?.toString()).toBe("Name,Role\nSam,camera");
    expect(file.versions?.map((version) => version.id)).toEqual(["0B1", sent.version]);
    const doc = await call(world, "upload_file_version", {
      id: "1DoCsHoTlIsT",
      text: "x",
      type: "text/plain",
    });
    expect(doc).toMatchObject({
      refused: expect.any(String),
      text: expect.stringContaining("binary content"),
    });
  });

  it("shares a file with one person, until a day, only after the captain's card", async () => {
    const world = await signedIn();
    await sentAfterCard(world, "share_file", {
      id: "1ShEeTbUdGeT",
      email: "sam@ortiz-studio.com",
      role: "commenter",
      until: "2026-11-01T00:00:00Z",
    });
    expect(fileOf(world, "1ShEeTbUdGeT").access).toEqual([
      expect.objectContaining({
        emailAddress: "sam@ortiz-studio.com",
        role: "commenter",
        expirationTime: "2026-11-01T00:00:00Z",
      }),
    ]);
  });

  it("opens a file to anyone with its link only when the call says so by name", async () => {
    const world = await signedIn();
    for (const input of [
      { id: "1ShEeTbUdGeT", role: "reader" },
      { id: "1ShEeTbUdGeT", role: "reader", email: ADA, anyone_with_link: true },
      { id: "1ShEeTbUdGeT", role: "owner", email: ADA },
      { id: "1ShEeTbUdGeT", role: "reader", anyone_with_link: true, until: "2026-11-01T00:00:00Z" },
    ])
      expect((await call(world, "share_file", input)).refused).toBe("invalid");
    const shared = await sentAfterCard(world, "share_file", {
      id: "1ShEeTbUdGeT",
      role: "reader",
      anyone_with_link: true,
    });
    expect(shared).toMatchObject({ shared_with: "anyone with the link" });
    expect(fileOf(world, "1ShEeTbUdGeT").access).toEqual([
      { id: "anyoneWithLink", type: "anyone", role: "reader" },
    ]);
  });

  it("asks again to share for good after a yes for the task to a share that ends", async () => {
    const world = await signedIn();
    const share = { id: "1ShEeTbUdGeT", email: "sam@ortiz-studio.com", role: "reader" };
    const until = "2026-11-01T00:00:00Z";
    await call(world, "share_file", { ...share, until });
    const ask = world.tasks.get("task-1")?.delivery?.writeAsks?.at(0);
    await world.integrations.sendAsk("task-1", ask?.id ?? "", "task");
    expect((await call(world, "share_file", { ...share, until })).refused).toBeUndefined();
    const forGood = await call(world, "share_file", share);
    expect(forGood.refused).toBe("refused");
    expect(world.google.calls("drive").filter(({ tool }) => tool === "share_file")).toHaveLength(2);
  });

  it("replies in a comment thread after the captain's card, and resolves and reopens it", async () => {
    const world = await signedIn();
    const at = { id: "1DoCsHoTlIsT", comment: "AAAABc1" };
    const thread = () => fileOf(world, "1DoCsHoTlIsT").comments?.at(0);
    await sentAfterCard(world, "reply_to_comment", { ...at, text: "It came in today." });
    expect(thread()?.replies.map((reply) => reply.content)).toEqual(["It came in today."]);
    await ran(world, "resolve_comment", at);
    expect(thread()?.status).toBe("RESOLVED");
    await ran(world, "resolve_comment", { ...at, reopen: true });
    expect(thread()?.status).toBe("OPEN");
  });

  it("asks a file's owner for access only after the captain's card", async () => {
    const world = await signedIn();
    await sentAfterCard(world, "request_access", {
      id: "1NoTmInEyEt",
      role: "writer",
      message: "For the October call sheet.",
    });
    expect(lastCall(world)).toEqual({
      tool: "request_access",
      args: {
        fileId: "1NoTmInEyEt",
        role: "writer",
        emailMessage: "For the October call sheet.",
      },
    });
  });

  it("moves a file to the trash only once turned on", async () => {
    const world = await signedIn();
    await ranOnceTurnedOn(world, "trash_file", { id: "1ShEeTbUdGeT" });
    expect(fileOf(world, "1ShEeTbUdGeT").trashed).toBe(true);
  });
});

describe("Docs' new action", () => {
  it("reads a doc with its headings, lists and tables, leaving out suggestions nobody accepted", async () => {
    const world = await signedIn();
    const read = await ran(world, "read_document", { id: "1DoCsHoTlIsT" });
    expect(lastCall(world)).toEqual({
      tool: "read_doc",
      args: { documentId: "1DoCsHoTlIsT", suggestionsViewMode: "PREVIEW_WITHOUT_SUGGESTIONS" },
    });
    expect(read).toEqual({
      id: "1DoCsHoTlIsT",
      name: "October shoot shot list",
      link: "https://docs.google.com/document/d/1DoCsHoTlIsT/edit",
      text: [
        "# Shot list",
        "Roof at 6am, then the courtyard.",
        "- Lena: lights",
        "  - the 85mm",
        "| Shot | Lens |",
        "| --- | --- |",
        "| Roof \\| wide | 24mm |",
      ].join("\n"),
    });
  });
});

const BUDGET = "1ShEeTbUdGeT";
const tabs = (world: GoogleWorld) => fileOf(world, BUDGET).tabs ?? [];

describe("Sheets' new actions", () => {
  it("reads how a sheet is set up: its tabs, frozen rows and named ranges", async () => {
    const world = await signedIn();
    expect(await ran(world, "read_sheet_details", { id: BUDGET })).toMatchObject({
      name: "Shoot budget",
      time_zone: "America/Los_Angeles",
      tabs: [
        { name: "Costs", rows: 1000, columns: 26, frozen_rows: 1, frozen_columns: 0 },
        { name: "Crew rates", hidden: true },
      ],
      named_ranges: [{ name: "Paid", range: "'Costs'!C2:C3" }],
    });
  });

  it("sets formulas and refuses a value that is none", async () => {
    const world = await signedIn();
    const range = "Costs!D2:D3";
    await ran(world, "update_formulas", { id: BUDGET, range, formulas: [["=B2*2"], [null]] });
    expect(tabs(world)[0]?.rows[1]?.[3]).toBe("=B2*2");
    const value = await call(world, "update_formulas", { id: BUDGET, range, formulas: [["840"]] });
    expect(value.refused).toBe("invalid");
  });

  it("adds, renames and copies tabs by name, into another sheet too", async () => {
    const world = await signedIn();
    await ran(world, "add_tab", { id: BUDGET, name: "Travel" });
    await ran(world, "rename_tab", { id: BUDGET, tab: "crew rates", name: "Day rates" });
    expect(tabs(world).map((tab) => tab.title)).toEqual(["Costs", "Day rates", "Travel"]);
    const made = await ran(world, "create_spreadsheet", { title: "November budget" });
    const copy = await ran(world, "copy_tab", { id: BUDGET, tab: "Costs", to: made.id });
    expect(copy).toMatchObject({ id: made.id, tab: "Copy of Costs" });
    expect(fileOf(world, made.id).tabs?.at(-1)?.rows[1]).toEqual(["Lights", 420, true]);
    const missing = await call(world, "rename_tab", { id: BUDGET, tab: "Hotels", name: "Stays" });
    expect(missing.text).toContain("Costs, Day rates, Travel");
  });

  it("inserts rows before a row number and columns before a letter", async () => {
    const world = await signedIn();
    const at = { id: BUDGET, tab: "Costs" };
    await ran(world, "insert_rows_or_columns", { ...at, what: "rows", before: "2", count: 2 });
    await ran(world, "insert_rows_or_columns", { ...at, what: "columns", before: "B" });
    expect(tabs(world)[0]?.rows).toEqual([
      ["Item", null, "Cost", "Paid"],
      [],
      [],
      ["Lights", null, 420, true],
      ["Permits", null, 180, false],
    ]);
    await ran(world, "insert_rows_or_columns", { ...at, what: "columns", before: "AB" });
    expect(lastCall(world)?.args).toMatchObject({ startIndex: 27, endIndex: 28 });
    const swapped = { ...at, what: "rows", before: "B" };
    expect((await call(world, "insert_rows_or_columns", swapped)).refused).toBe("invalid");
  });

  it("empties only the cells named, and only once turned on", async () => {
    const world = await signedIn();
    const cleared = await ranOnceTurnedOn(world, "clear_cells", {
      id: BUDGET,
      ranges: ["Costs!B2:B3", "Costs!A3"],
    });
    expect(cleared.cleared).toEqual(["Costs!B2:B3", "Costs!A3:A3"]);
    expect(tabs(world)[0]?.rows).toEqual([
      ["Item", "Cost", "Paid"],
      ["Lights", null, true],
      [null, null, false],
    ]);
  });
});
