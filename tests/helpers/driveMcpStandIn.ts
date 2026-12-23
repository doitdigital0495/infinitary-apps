/**
 * Google's Drive MCP server, as the Google stand-in serves it
 * (`googleStandIn.ts`): each tool the Google row calls, by
 * Google's own name, input fields and answer shapes, as `tools/list` on
 * drivemcp.googleapis.com gave them (their `inputSchema` and
 * `outputSchema`), over the SDK's 2026-07-28 server. Every answer carries
 * `structuredContent`, as Google's do. Google lists no `outputSchema` for
 * download_file_content, so its `{ id, title, mimeType, content }` answer,
 * with the content base64-encoded as its description says, is assumed here;
 * only a call to Google's own server proves it.
 *
 * Only what Google's list and descriptions state is modelled: search takes
 * Drive's query words joined by `and` (`title contains`, `fullText
 * contains`, `'<id>' in ancestors`, `mimeType =`, `mimeType contains`,
 * `trashed =`), with a value in single quotes whose quote and backslash are
 * escaped by a backslash; a file's size is a string of bytes; a Google
 * Doc, Sheet or Slides deck downloads only as an export, and its content
 * comes base64-encoded. create_file makes one of Google's own types
 * named in `contentMimeType` with no content, and converts a text upload to
 * a Doc unless told not to, as its description says; how Google's Markdown
 * import reads the text is assumed here (heading and bold marks dropped).
 * share_file only ever raises a person's role, comments come for Google's
 * own types alone, and only a file with bytes of its own takes a new
 * version; a folder takes no copy. Each tool answers
 * a key granted none of Drive's permissions Google's insufficient-scopes
 * refusal.
 */

import { randomBytes } from "node:crypto";
import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type ApprovalWorld, askingFirst } from "./googleMcpStandIn";

/** One file in the stand-in's Drive. */
export type StandInDriveFile = {
  id: string;
  title: string;
  mimeType: string;
  owner: string;
  modifiedTime: string;
  /** The folder it sits in; absent, the top of My Drive. */
  parentId?: string;
  trashed?: boolean;
  /** The text Drive reads from it; absent, Drive reads none (an image, a zip). */
  text?: string;
  /** Its bytes, for a file that is not one of Google's own types. */
  bytes?: Buffer;
  /** A Google Sheet's tabs, in order (`docsSheetsMcpStandIn.ts`). */
  tabs?: StandInTab[];
  /** Shared with the signed-in account to view only, so Docs refuses an edit to it. */
  viewOnly?: boolean;
  /** A Google Doc's own structure, as the Docs API lists it; absent, a paragraph for each line of `text`. */
  structure?: object[];
  /** A Google Sheet's named ranges, as the Sheets API lists them. */
  namedRanges?: object[];
  description?: string;
  createdTime?: string;
  /** Who can open it besides its owner. */
  access?: StandInAccess[];
  /** Its earlier versions, oldest first. */
  versions?: { id: string; modifiedTime: string; lastModifyingUserName: string }[];
  comments?: StandInComment[];
};

/** One entry of a file's sharing, as get_file_permissions lists it. */
export type StandInAccess = {
  id: string;
  type: "user" | "group" | "domain" | "anyone";
  role: "reader" | "commenter" | "writer" | "owner";
  emailAddress?: string;
  displayName?: string;
  expirationTime?: string;
};

type StandInPost = { postId: string; authorName: string; content: string; modifiedTime: string };
/** A comment thread on a Doc, Sheet or Slides deck. */
export type StandInComment = {
  commentId: string;
  headPost: StandInPost;
  replies: StandInPost[];
  status: "OPEN" | "RESOLVED";
};

/** One tab of a stand-in Google Sheet: its id, its name and its cells' values, row by row. */
export type StandInTab = {
  sheetId: number;
  title: string;
  rows: (string | number | boolean | null)[][];
  hidden?: boolean;
  frozenRows?: number;
};

export type DriveWorld = {
  files: Map<string, StandInDriveFile>;
  /** The shared drives the person can open. */
  sharedDrives: { id: string; name: string; createTime?: string }[];
  /** The signed-in account, the owner of a file create_file makes. */
  owner: () => string;
  /** The permissions the request's key was granted. */
  granted: () => string[];
  /** Google's question before the tools it names, as Gmail's stand-in asks it. */
  asks?: ApprovalWorld;
};

/** What Google's own types export as, by Drive's export type: the stand-in's bytes for each. */
const EXPORTED: Record<string, (file: StandInDriveFile) => Buffer> = {
  "application/pdf": (file) =>
    Buffer.from(`%PDF-1.7\n% ${file.title}\n${file.text ?? ""}\n%%EOF\n`),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": (file) =>
    Buffer.from(`PK\u0003\u0004word/document.xml ${file.text ?? ""}`),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": (file) =>
    Buffer.from(`PK\u0003\u0004xl/workbook.xml ${file.text ?? ""}`),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": (file) =>
    Buffer.from(`PK\u0003\u0004ppt/presentation.xml ${file.text ?? ""}`),
};

/** Which exports each of Google's own types takes, as Drive's export list names them. */
const EXPORTS_OF: Record<string, string[]> = {
  "application/vnd.google-apps.document": [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  "application/vnd.google-apps.spreadsheet": [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
  "application/vnd.google-apps.presentation": [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
};

const ANSWER = z.looseObject({});
const FILES_A_PAGE = 100;

const text = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});
const refused = (words: string): CallToolResult => ({
  content: [{ type: "text", text: words }],
  isError: true,
});

const sizeOf = (file: StandInDriveFile) =>
  file.bytes
    ? String(file.bytes.length)
    : file.mimeType.startsWith("application/vnd.google-apps.")
      ? undefined
      : "0";

function described(file: StandInDriveFile) {
  const size = sizeOf(file);
  return {
    id: file.id,
    title: file.title,
    mimeType: file.mimeType,
    owner: file.owner,
    modifiedTime: file.modifiedTime,
    ...(size !== undefined ? { fileSize: size } : {}),
    viewUrl: `https://drive.google.com/file/d/${file.id}/view`,
    ...(file.parentId ? { parentId: file.parentId } : {}),
  };
}

/** One quoted value of Drive's query words, with its escapes undone. */
const QUOTED = String.raw`'((?:[^'\\]|\\.)*)'`;
const unquote = (value: string) => value.replace(/\\(.)/g, "$1");

/** Drive's query words split at each `and` outside a quoted value. */
function clausesOf(query: string): string[] {
  const clauses: string[] = [];
  let current = "";
  let quoted = false;
  for (let at = 0; at < query.length; at += 1) {
    const char = query[at] ?? "";
    if (quoted && char === "\\") {
      current += char + (query[at + 1] ?? "");
      at += 1;
      continue;
    }
    if (char === "'") quoted = !quoted;
    if (!quoted && query.startsWith(" and ", at)) {
      clauses.push(current);
      current = "";
      at += 4;
      continue;
    }
    current += char;
  }
  return [...clauses, current];
}

/** Whether a file matches Drive's query words; throws Google's words for a clause it does not take. */
function matches(
  file: StandInDriveFile,
  query: string,
  files: Map<string, StandInDriveFile>,
): boolean {
  return clausesOf(query).every((raw) => {
    const clause = raw.trim();
    let found = new RegExp(String.raw`^title contains ${QUOTED}$`).exec(clause);
    if (found) return file.title.toLowerCase().includes(unquote(found[1] ?? "").toLowerCase());
    found = new RegExp(String.raw`^fullText contains ${QUOTED}$`).exec(clause);
    if (found) {
      const words = unquote(found[1] ?? "").toLowerCase();
      return `${file.title} ${file.text ?? ""}`.toLowerCase().includes(words);
    }
    found = new RegExp(String.raw`^${QUOTED} in ancestors$`).exec(clause);
    if (found) {
      const folder = unquote(found[1] ?? "");
      for (let at = file.parentId; at; at = files.get(at)?.parentId) if (at === folder) return true;
      return false;
    }
    found = new RegExp(String.raw`^mimeType = ${QUOTED}$`).exec(clause);
    if (found) return file.mimeType === unquote(found[1] ?? "");
    found = new RegExp(String.raw`^mimeType contains ${QUOTED}$`).exec(clause);
    if (found) return file.mimeType.includes(unquote(found[1] ?? ""));
    found = /^trashed = (true|false)$/.exec(clause);
    if (found) return (file.trashed === true) === (found[1] === "true");
    throw new Error(`Invalid Value: ${clause}`);
  });
}

/** Drive's MCP server, one per request, over the stand-in's files. */
export function driveMcpServer(world: DriveWorld): McpServer {
  const server = askingFirst(new McpServer({ name: "drivemcp", version: "ESF" }), world.asks);
  const scoped = (): CallToolResult | undefined =>
    world
      .granted()
      .some((scope) =>
        ["drive", "drive.readonly"].some(
          (name) => scope === `https://www.googleapis.com/auth/${name}`,
        ),
      )
      ? undefined
      : refused("Request had insufficient authentication scopes.");
  const find = (id: string) => world.files.get(id);
  server.registerTool(
    "search_files",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        query: z.string().optional(),
        pageSize: z.number().int().min(1).max(FILES_A_PAGE).optional(),
        pageToken: z.string().optional(),
        excludeContentSnippets: z.boolean().optional(),
        orderBy: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, pageSize, pageToken }) => {
      const scope = scoped();
      if (scope) return scope;
      let listed: StandInDriveFile[];
      try {
        listed = [...world.files.values()].filter((file) =>
          query ? matches(file, query, world.files) : !file.trashed,
        );
      } catch (error) {
        return refused((error as Error).message);
      }
      const offset = Number(pageToken ?? 0);
      const size = pageSize ?? FILES_A_PAGE;
      return text({
        files: listed.slice(offset, offset + size).map(described),
        ...(offset + size < listed.length ? { nextPageToken: String(offset + size) } : {}),
      });
    },
  );
  server.registerTool(
    "get_file_metadata",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        fileId: z.string(),
        excludeContentSnippets: z.boolean().optional(),
        includeRichMetadata: z.boolean().optional(),
        includeExternalityState: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ fileId, includeRichMetadata, includeExternalityState }) => {
      const scope = scoped();
      if (scope) return scope;
      const file = find(fileId);
      if (!file) return refused(`File not found: ${fileId}.`);
      const lastVersion = file.versions?.at(-1);
      return text({
        ...described(file),
        ...(file.description ? { description: file.description } : {}),
        ...(file.createdTime ? { createdTime: file.createdTime } : {}),
        capabilities: {
          canEdit: !file.viewOnly,
          canTrash: file.owner === world.owner(),
          canAddChildren: file.mimeType === FOLDER && !file.viewOnly,
        },
        ...(includeRichMetadata
          ? {
              ...(lastVersion ? { lastModifyingUserName: lastVersion.lastModifyingUserName } : {}),
              visibility: file.access?.length ? "SHARED" : "PRIVATE",
            }
          : {}),
        ...(includeExternalityState
          ? { externalityState: file.owner === world.owner() ? "NOT_EXTERNAL" : "OWNED_EXTERNALLY" }
          : {}),
      });
    },
  );
  server.registerTool(
    "read_file_content",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({ fileId: z.string(), includeComments: z.boolean().optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ fileId, includeComments }) => {
      const scope = scoped();
      if (scope) return scope;
      const file = find(fileId);
      if (!file) return refused(`File not found: ${fileId}.`);
      const view = {
        title: file.title,
        viewUrl: described(file).viewUrl,
        ...(includeComments
          ? EXPORTS_OF[file.mimeType]
            ? { commentThreads: file.comments ?? [] }
            : { commentsNotSupported: true }
          : {}),
      };
      return text(
        file.text === undefined
          ? { ...view, textFormattingNotSupported: true }
          : { ...view, fileContent: file.text },
      );
    },
  );
  server.registerTool(
    "download_file_content",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        fileId: z.string(),
        exportMimeType: z.string().optional(),
        revisionId: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ fileId, exportMimeType }) => {
      const scope = scoped();
      if (scope) return scope;
      const file = find(fileId);
      if (!file) return refused(`File not found: ${fileId}.`);
      const exports = EXPORTS_OF[file.mimeType];
      if (exports) {
        const exporting = exportMimeType ? EXPORTED[exportMimeType] : undefined;
        if (!exportMimeType || !exports.includes(exportMimeType) || !exporting)
          return refused(
            `Only files with binary content can be downloaded. Use Export with Docs Editors files.`,
          );
        return text({
          id: file.id,
          title: file.title,
          mimeType: exportMimeType,
          content: exporting(file).toString("base64"),
        });
      }
      if (exportMimeType) return refused(`Export only supports Docs Editors files.`);
      return text({
        id: file.id,
        title: file.title,
        mimeType: file.mimeType,
        content: (file.bytes ?? Buffer.alloc(0)).toString("base64"),
      });
    },
  );
  server.registerTool(
    "create_file",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        title: z.string(),
        textContent: z.string().optional(),
        base64Content: z.string().optional(),
        contentMimeType: z.string().optional(),
        disableConversionToGoogleType: z.boolean().optional(),
        parentId: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async ({
      title,
      textContent,
      base64Content,
      contentMimeType,
      disableConversionToGoogleType,
      parentId,
    }) => {
      const scope = scoped();
      if (scope) return scope;
      if (parentId && !folder(parentId)) return refused(`File not found: ${parentId}.`);
      const bytes = bytesOf(textContent, base64Content);
      if (bytes === "both") return refused(ONE_CONTENT);
      if (bytes && !contentMimeType) return refused("contentMimeType is required with content.");
      const type = contentMimeType ?? "";
      let more: Partial<StandInDriveFile> & { mimeType: string };
      if (bytes && textContent !== undefined && !disableConversionToGoogleType)
        more = { mimeType: DOCUMENT, text: imported(textContent) };
      else if (bytes)
        more = {
          mimeType: type,
          bytes,
          ...(textContent !== undefined ? { text: textContent } : {}),
        };
      else if (type === DOCUMENT) more = { mimeType: type, text: "" };
      else if (type === SPREADSHEET)
        more = { mimeType: type, tabs: [{ sheetId: 0, title: "Sheet1", rows: [] }] };
      else if (type === FOLDER) more = { mimeType: type };
      else return refused(`Cannot create a file of type ${type || "(none)"} without content.`);
      return text(described(add(title, parentId, more)));
    },
  );
  const folder = (id: string) => find(id)?.mimeType === FOLDER;
  const add = (
    title: string,
    parentId: string | undefined,
    more: Partial<StandInDriveFile> & { mimeType: string },
  ): StandInDriveFile => {
    const file: StandInDriveFile = {
      ...more,
      id: `1nEw${randomBytes(9).toString("base64url")}`,
      title,
      owner: world.owner(),
      modifiedTime: new Date().toISOString(),
      ...(parentId ? { parentId } : {}),
    };
    world.files.set(file.id, file);
    return file;
  };
  /** A tool on one file: scoped, and refused in Google's words when there is no such file. */
  const onFile = <Shape extends z.ZodRawShape>(
    name: string,
    fields: Shape,
    readOnlyHint: boolean,
    run: (
      file: StandInDriveFile,
      input: z.infer<z.ZodObject<Shape>>,
    ) => CallToolResult | Promise<CallToolResult>,
  ) =>
    server.registerTool(
      name,
      {
        outputSchema: ANSWER,
        inputSchema: z.strictObject({ fileId: z.string(), ...fields }),
        annotations: { readOnlyHint },
      },
      (async (input: { fileId: string }) => {
        const scope = scoped();
        if (scope) return scope;
        const file = find(input.fileId);
        return file
          ? run(file, input as unknown as z.infer<z.ZodObject<Shape>>)
          : refused(`File not found: ${input.fileId}.`);
      }) as never,
    );
  const page = <Entry>(all: Entry[], pageSize = 10, pageToken = "0") => {
    const from = Number(pageToken);
    return {
      entries: all.slice(from, from + pageSize),
      ...(from + pageSize < all.length ? { nextPageToken: String(from + pageSize) } : {}),
    };
  };
  server.registerTool(
    "list_recent_files",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        orderBy: z.string().optional(),
        pageSize: z.number().int().min(1).max(FILES_A_PAGE).optional(),
        pageToken: z.string().optional(),
        excludeContentSnippets: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ orderBy, pageSize, pageToken }) => {
      const scope = scoped();
      if (scope) return scope;
      const listed = [...world.files.values()]
        .filter((file) => !file.trashed && file.mimeType !== FOLDER)
        .filter((file) => orderBy !== "lastModifiedByMe" || file.owner === world.owner())
        .sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
      const { entries, ...next } = page(listed, pageSize, pageToken);
      return text({ files: entries.map(described), ...next });
    },
  );
  server.registerTool(
    "list_shared_drives",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        query: z.string().optional(),
        pageSize: z.number().int().min(1).max(FILES_A_PAGE).optional(),
        pageToken: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, pageSize, pageToken }) => {
      const scope = scoped();
      if (scope) return scope;
      const words = query && new RegExp(String.raw`^name contains ${QUOTED}$`).exec(query)?.[1];
      if (query && words === undefined) return refused(`Invalid Value: ${query}`);
      const listed = world.sharedDrives.filter((drive) =>
        drive.name.toLowerCase().includes(unquote(words ?? "").toLowerCase()),
      );
      const { entries, ...next } = page(listed, pageSize, pageToken);
      return text({ sharedDrives: entries, ...next });
    },
  );
  onFile("get_file_permissions", {}, true, (file) =>
    text({
      permissions: [
        { id: "owner", type: "user", role: "owner", emailAddress: file.owner },
        ...(file.access ?? []),
      ],
    }),
  );
  onFile("list_file_revisions", {}, true, (file) =>
    text({
      revisions: (file.versions ?? []).map((version) => ({ ...version, mimeType: file.mimeType })),
    }),
  );
  onFile(
    "update_file",
    { title: z.string().min(1).optional(), parentId: z.string().min(1).optional() },
    false,
    (file, { title, parentId }) => {
      if (parentId && !folder(parentId) && !world.sharedDrives.some(({ id }) => id === parentId))
        return refused(`File not found: ${parentId}.`);
      if (title) file.title = title;
      if (parentId) file.parentId = parentId;
      return text(described(file));
    },
  );
  onFile(
    "copy_file",
    { title: z.string().optional(), parentId: z.string().optional() },
    false,
    (file, { title, parentId }) => {
      if (file.mimeType === FOLDER) return refused("This file cannot be copied by the user.");
      const { access, versions, comments, ...copied } = file;
      return text(
        described(add(title ?? `Copy of ${file.title}`, parentId ?? file.parentId, copied)),
      );
    },
  );
  onFile(
    "upload_file_revision",
    {
      textContent: z.string().optional(),
      base64Content: z.string().optional(),
      contentMimeType: z.string(),
    },
    false,
    (file, { textContent, base64Content, contentMimeType }) => {
      if (file.mimeType.startsWith("application/vnd.google-apps."))
        return refused("Only files with binary content can take a new revision.");
      const bytes = bytesOf(textContent, base64Content);
      if (!bytes || bytes === "both") return refused(ONE_CONTENT);
      file.bytes = bytes;
      file.mimeType = contentMimeType;
      if (textContent !== undefined) file.text = textContent;
      else delete file.text;
      file.modifiedTime = new Date().toISOString();
      const version = {
        id: `0B${randomBytes(9).toString("base64url")}`,
        modifiedTime: file.modifiedTime,
        lastModifyingUserName: "Ada Park",
      };
      file.versions = [...(file.versions ?? []), version];
      return text({ ...version, mimeType: contentMimeType });
    },
  );
  onFile(
    "share_file",
    {
      role: z.enum(["reader", "commenter", "writer"]),
      emailAddress: z.string().optional(),
      permissionId: z.literal("anyoneWithLink").optional(),
      expirationTime: z.string().optional(),
    },
    false,
    (file, { role, emailAddress, permissionId, expirationTime }) => {
      if ((emailAddress === undefined) === (permissionId === undefined))
        return refused("Exactly one of emailAddress, chatSpaceId, or permissionId is required.");
      const ranks = ["reader", "commenter", "writer", "owner"];
      const access = file.access ?? [];
      const had = access.find((entry) =>
        emailAddress ? entry.emailAddress === emailAddress : entry.type === "anyone",
      );
      if (had) {
        if (ranks.indexOf(role) > ranks.indexOf(had.role)) had.role = role;
        if (expirationTime) had.expirationTime = expirationTime;
      } else
        access.push({
          id: permissionId ?? randomBytes(8).toString("hex"),
          type: emailAddress ? "user" : "anyone",
          role,
          ...(emailAddress ? { emailAddress } : {}),
          ...(expirationTime ? { expirationTime } : {}),
        });
      file.access = access;
      return text(permissionId ? { shareableLink: described(file).viewUrl } : {});
    },
  );
  const commented = (file: StandInDriveFile, commentId: string) =>
    file.comments?.find((entry) => entry.commentId === commentId);
  onFile(
    "add_comment_reply",
    { commentId: z.string(), replyContent: z.string().min(1) },
    false,
    (file, { commentId, replyContent }) => {
      const thread = commented(file, commentId);
      if (!thread) return refused(`Comment not found: ${commentId}.`);
      const reply = {
        postId: `AAAA${randomBytes(5).toString("base64url")}`,
        authorName: "Ada Park",
        content: replyContent,
        modifiedTime: new Date().toISOString(),
      };
      thread.replies.push(reply);
      return text(reply);
    },
  );
  onFile(
    "resolve_comment_thread",
    { commentId: z.string(), operation: z.enum(["RESOLVE", "REOPEN"]) },
    false,
    (file, { commentId, operation }) => {
      const thread = commented(file, commentId);
      if (!thread) return refused(`Comment not found: ${commentId}.`);
      thread.status = operation === "RESOLVE" ? "RESOLVED" : "OPEN";
      return text({});
    },
  );
  server.registerTool(
    "request_access",
    {
      outputSchema: ANSWER,
      inputSchema: z.strictObject({
        fileId: z.string(),
        role: z.enum(["reader", "commenter", "writer"]),
        emailMessage: z.string().optional(),
      }),
      annotations: { readOnlyHint: false },
    },
    // The file is one the person cannot open, so it is not looked up among theirs.
    async ({ fileId, role }) => scoped() ?? text({ fileId, role }),
  );
  onFile("trash_file", {}, false, (file) => {
    if (file.owner !== world.owner())
      return refused("The user does not have sufficient permissions for this file.");
    file.trashed = true;
    return text({});
  });
  return server;
}

const ONE_CONTENT = "Either base64Content or textContent must be set, but not both.";

/** An upload's bytes, from whichever of its two fields holds them. */
function bytesOf(words: string | undefined, base64: string | undefined) {
  if (words !== undefined && base64 !== undefined) return "both";
  if (words !== undefined) return Buffer.from(words, "utf8");
  return base64 === undefined ? undefined : Buffer.from(base64, "base64");
}

const FOLDER = "application/vnd.google-apps.folder";
const DOCUMENT = "application/vnd.google-apps.document";
const SPREADSHEET = "application/vnd.google-apps.spreadsheet";

/** A Markdown upload's text as the Doc it becomes reads: heading and bold marks become formatting. */
function imported(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s+/, "").replaceAll("**", ""))
    .join("\n");
}
