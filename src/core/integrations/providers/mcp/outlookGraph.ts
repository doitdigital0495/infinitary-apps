import {
  OUTLOOK_BODY_MAX_CHARS,
  OUTLOOK_LIST_LIMIT_MAX,
  OUTLOOK_SUBJECT_MAX_CHARS,
  type OutlookToolName,
  outlookCreateDraftInputSchema,
  outlookListMailInputSchema,
  outlookReadMailInputSchema,
} from "@shared/outlook";
import { cutText } from "@shared/textCut";
import { IntegrationOutcomeUnknown } from "../../binding";

/**
 * Trusted Microsoft Graph v1.0 `/me` client for the local Outlook
 * read-and-draft connector (docs/integrations.md, "Outlook").
 *
 * Only three fixed `/v1.0/me` operations exist:
 * - `list_mail`: `GET /v1.0/me/mailFolders/{inbox|drafts|sentitems}/messages`
 * - `read_mail`: `GET /v1.0/me/messages/{validated_id}`
 * - `create_draft`: `POST /v1.0/me/messages` (subject + plain-text body only,
 *   empty recipients, never sends).
 *
 * Every fetch uses `redirect: "error"`, `credentials: "omit"`, strict input
 * validation, and bounded response reading. Access tokens are never returned
 * or included in errors.
 */

const GRAPH_ORIGIN = "https://graph.microsoft.com";
const GRAPH_TIMEOUT_MS = 20_000;
const GRAPH_MAX_RESPONSE_BYTES = 512 * 1024;
const PREVIEW_MAX_CHARS = 500;
const ADDRESS_MAX_CHARS = 256;
const RECIPIENTS_LIST_MAX = 25;

export class OutlookUnauthorizedError extends Error {}
export class OutlookInvalidInputError extends Error {}
export class OutlookGraphError extends Error {}

export type OutlookGraphOptions = {
  graphBaseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function normalizeGraphOrigin(override?: string): string {
  if (!override) return GRAPH_ORIGIN;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new OutlookGraphError("Invalid Outlook Graph base URL.");
  }
  const isLoopback =
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if (url.protocol !== "https:" && !isLoopback) {
    throw new OutlookGraphError("Outlook Graph URL must use https or loopback http.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new OutlookGraphError("Outlook Graph URL must not contain credentials or query.");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > limit) {
      throw new OutlookGraphError("Microsoft Graph returned a response larger than allowed.");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new OutlookGraphError("Microsoft Graph returned a response larger than allowed.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readGraphJson(response: Response): Promise<Record<string, unknown>> {
  const text = await readBoundedText(response, GRAPH_MAX_RESPONSE_BYTES);
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw new OutlookGraphError("Microsoft Graph returned unreadable JSON.");
  }
}

function graphErrorSummary(status: number, body: Record<string, unknown>): string {
  const err = body.error;
  if (err && typeof err === "object" && !Array.isArray(err)) {
    const code =
      typeof (err as { code?: unknown }).code === "string"
        ? cutText((err as { code: string }).code, 64)
        : "";
    if (code) return `status ${status} (${code})`;
  }
  // i18n-exempt: HTTP status summary included in Error messages for logs and crew
  return `status ${status}`;
}

function formatRecipient(entry: unknown): string | undefined {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  const emailAddress = (entry as { emailAddress?: unknown }).emailAddress;
  if (!emailAddress || typeof emailAddress !== "object" || Array.isArray(emailAddress)) {
    return undefined;
  }
  const address =
    typeof (emailAddress as { address?: unknown }).address === "string"
      ? (emailAddress as { address: string }).address.trim()
      : "";
  const name =
    typeof (emailAddress as { name?: unknown }).name === "string"
      ? (emailAddress as { name: string }).name.trim()
      : "";
  if (!address && !name) return undefined;
  const combined =
    name && address && name.toLowerCase() !== address.toLowerCase()
      ? `${name} <${address}>`
      : address || name;
  return cutText(combined.replace(/[\r\n]+/g, " "), ADDRESS_MAX_CHARS);
}

function formatRecipients(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const entry of list.slice(0, RECIPIENTS_LIST_MAX)) {
    const formatted = formatRecipient(entry);
    if (formatted) out.push(formatted);
  }
  return out;
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "nbsp") return " ";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos" || lower === "#39") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return whole;
  });
}

/** Convert an HTML email body safely to plain text with scripts/styles removed. */
export function sanitizeOutlookBody(content: string, contentType: string): string {
  let text = content;
  if (contentType.toLowerCase() === "html") {
    text = text
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, " ")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    text = decodeHtmlEntities(text);
  }
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function safeIso(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? cutText(value.trim(), 64) : null;
}

function safeSubject(value: unknown): string {
  return typeof value === "string"
    ? cutText(value.replace(/[\r\n]+/g, " ").trim(), OUTLOOK_SUBJECT_MAX_CHARS)
    : "";
}

function safeWebLink(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (
      url.protocol === "https:" &&
      (url.hostname === "outlook.office.com" ||
        url.hostname === "outlook.office365.com" ||
        url.hostname === "outlook.live.com")
    ) {
      return cutText(url.href, 1024);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Verify live Mail.Read access right after sign-in without requiring User.Read. */
export async function verifyOutlookMailboxAccess(
  accessToken: string,
  options: OutlookGraphOptions = {},
): Promise<void> {
  const origin = normalizeGraphOrigin(options.graphBaseUrl);
  const url = `${origin}/v1.0/me/mailFolders/inbox/messages?$top=1&$select=id`;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      headers: {
        // i18n-exempt: HTTP Bearer authorization header
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? GRAPH_TIMEOUT_MS),
    });
  } catch {
    throw new OutlookGraphError("Could not reach Microsoft Graph to verify Outlook access.");
  }
  if (response.status === 401) throw new OutlookUnauthorizedError("Outlook sign-in was refused.");
  if (!response.ok) {
    const body = await readGraphJson(response).catch(() => ({}));
    throw new OutlookGraphError(
      `Outlook mailbox verification failed (${graphErrorSummary(response.status, body)}). Check that Mail.Read and Mail.ReadWrite are consented.`,
    );
  }
  await readBoundedText(response, GRAPH_MAX_RESPONSE_BYTES);
}

/**
 * Execute one of the three allowed Outlook Graph operations with a caller-supplied
 * in-memory access token. Enforces exact schemas, fixed `/v1.0/me` routes,
 * recipient-free drafts, and fail-closed uncertain draft error handling.
 */
export async function executeOutlookGraph(
  op: OutlookToolName,
  rawInput: unknown,
  accessToken: string,
  options: OutlookGraphOptions = {},
): Promise<string> {
  const origin = normalizeGraphOrigin(options.graphBaseUrl);
  const fetchFn = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? GRAPH_TIMEOUT_MS;

  if (op === "list_mail") {
    const parsed = outlookListMailInputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OutlookInvalidInputError(
        `Invalid list_mail input: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    const { folder, limit, skip } = parsed.data;
    // i18n-exempt: Microsoft Graph OData $orderby clause
    const orderBy = folder === "drafts" ? "lastModifiedDateTime desc" : "receivedDateTime desc";
    const select =
      "id,subject,from,toRecipients,receivedDateTime,sentDateTime,isRead,isDraft,bodyPreview,hasAttachments";
    const url =
      `${origin}/v1.0/me/mailFolders/${folder}/messages` +
      `?$top=${limit}&$skip=${skip}&$select=${encodeURIComponent(select)}&$orderby=${encodeURIComponent(orderBy)}`;
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        headers: {
          // i18n-exempt: HTTP Bearer authorization header
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          prefer: 'outlook.body-content-type="text"',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new OutlookGraphError("Could not reach Microsoft Graph to list Outlook mail.");
    }
    if (response.status === 401) throw new OutlookUnauthorizedError("Outlook sign-in expired.");
    const body = await readGraphJson(response);
    if (!response.ok) {
      throw new OutlookGraphError(
        `Outlook list_mail failed (${graphErrorSummary(response.status, body)}).`,
      );
    }
    const rawItems = Array.isArray(body.value) ? body.value : [];
    const messages = rawItems.slice(0, OUTLOOK_LIST_LIMIT_MAX).map((item) => {
      const record =
        item && typeof item === "object" && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : {};
      return {
        id: typeof record.id === "string" ? record.id : "",
        folder,
        subject: safeSubject(record.subject),
        from: formatRecipient(record.from) ?? null,
        to: formatRecipients(record.toRecipients),
        receivedAt: safeIso(record.receivedDateTime),
        sentAt: safeIso(record.sentDateTime),
        isRead: record.isRead === true,
        isDraft: record.isDraft === true,
        hasAttachments: record.hasAttachments === true,
        preview:
          typeof record.bodyPreview === "string"
            ? cutText(record.bodyPreview.replace(/\s+/g, " ").trim(), PREVIEW_MAX_CHARS)
            : "",
      };
    });
    return JSON.stringify({
      folder,
      limit,
      skip,
      count: messages.length,
      messages,
    });
  }

  if (op === "read_mail") {
    const parsed = outlookReadMailInputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OutlookInvalidInputError(
        `Invalid read_mail input: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    const { message_id } = parsed.data;
    const select =
      "id,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,hasAttachments,body,bodyPreview";
    const url = `${origin}/v1.0/me/messages/${encodeURIComponent(message_id)}?$select=${encodeURIComponent(select)}`;
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        headers: {
          // i18n-exempt: HTTP Bearer authorization header
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          prefer: 'outlook.body-content-type="text"',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new OutlookGraphError("Could not reach Microsoft Graph to read the Outlook message.");
    }
    if (response.status === 401) throw new OutlookUnauthorizedError("Outlook sign-in expired.");
    const record = await readGraphJson(response);
    if (response.status === 404) {
      throw new OutlookGraphError("That Outlook message was not found.");
    }
    if (!response.ok) {
      throw new OutlookGraphError(
        `Outlook read_mail failed (${graphErrorSummary(response.status, record)}).`,
      );
    }
    const rawBody =
      record.body && typeof record.body === "object" && !Array.isArray(record.body)
        ? (record.body as Record<string, unknown>)
        : {};
    const contentType = typeof rawBody.contentType === "string" ? rawBody.contentType : "text";
    const content =
      typeof rawBody.content === "string"
        ? sanitizeOutlookBody(rawBody.content, contentType)
        : typeof record.bodyPreview === "string"
          ? record.bodyPreview.trim()
          : "";
    const truncated = content.length > OUTLOOK_BODY_MAX_CHARS;
    return JSON.stringify({
      id: typeof record.id === "string" ? record.id : message_id,
      subject: safeSubject(record.subject),
      from: formatRecipient(record.from) ?? null,
      to: formatRecipients(record.toRecipients),
      cc: formatRecipients(record.ccRecipients),
      receivedAt: safeIso(record.receivedDateTime),
      sentAt: safeIso(record.sentDateTime),
      isRead: record.isRead === true,
      isDraft: record.isDraft === true,
      hasAttachments: record.hasAttachments === true,
      body: truncated ? cutText(content, OUTLOOK_BODY_MAX_CHARS) : content,
      truncated,
    });
  }

  if (op === "create_draft") {
    const parsed = outlookCreateDraftInputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OutlookInvalidInputError(
        `Invalid create_draft input: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    const { subject, body: draftBody } = parsed.data;
    const url = `${origin}/v1.0/me/messages`;
    // Always recipient-free plain-text draft; never /sendMail or recipients.
    const payload = {
      subject,
      // i18n-exempt: Microsoft Graph body contentType enum value
      body: { contentType: "Text", content: draftBody },
      toRecipients: [],
      ccRecipients: [],
      bccRecipients: [],
    };
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        headers: {
          // i18n-exempt: HTTP Bearer authorization header
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // Request left for Microsoft Graph: never retry automatically; reconcile in Drafts.
      // i18n-exempt: error message served to the crew, which stays English
      const message =
        error instanceof Error && error.name === "TimeoutError"
          ? "Timed out waiting for Microsoft Graph while saving the Outlook draft. Check Drafts before trying again."
          : "Lost connection to Microsoft Graph while saving the Outlook draft. Check Drafts before trying again.";
      throw new IntegrationOutcomeUnknown(message);
    }
    if (response.status === 401) throw new OutlookUnauthorizedError("Outlook sign-in expired.");
    if (response.status >= 500) {
      // i18n-exempt: error message served to the crew, which stays English
      const msg = `Microsoft Graph returned status ${response.status} while saving the Outlook draft. Check Drafts before trying again.`;
      throw new IntegrationOutcomeUnknown(msg);
    }
    let record: Record<string, unknown>;
    try {
      record = await readGraphJson(response);
    } catch {
      // i18n-exempt: error message served to the crew, which stays English
      const msg =
        "Microsoft Graph returned an unreadable answer after saving the Outlook draft. Check Drafts before trying again.";
      throw new IntegrationOutcomeUnknown(msg);
    }
    if (!response.ok) {
      throw new OutlookGraphError(
        `Outlook create_draft failed (${graphErrorSummary(response.status, record)}).`,
      );
    }
    const id = typeof record.id === "string" && record.id ? record.id : undefined;
    if (!id) {
      // i18n-exempt: error message served to the crew, which stays English
      const msg = "Microsoft Graph did not return a draft ID. Check Drafts before trying again.";
      throw new IntegrationOutcomeUnknown(msg);
    }
    const webLink = safeWebLink(record.webLink);
    return JSON.stringify({
      id,
      subject: safeSubject(record.subject) || subject,
      isDraft: true,
      recipients: 0,
      ...(webLink ? { webLink } : {}),
    });
  }

  throw new OutlookInvalidInputError(`Unsupported Outlook operation: ${String(op)}`);
}
