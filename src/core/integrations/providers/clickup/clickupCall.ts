import * as m from "@shared/i18n/messages.generated";
import type { IntegrationCaller } from "../../binding";
import { IntegrationOutcomeUnknown } from "../../binding";
import { CLICKUP_FILE_MAX, type ClickUpCall, ClickUpRefusal, type ClickUpSend } from "./action";
import type { ClickUpBrokerResponse } from "./broker";
import type { ClickUpMethod } from "./routes";

/**
 * One action's reach into ClickUp (docs/integrations.md, "ClickUp"): reads
 * that wait out a rate limit, writes sent once, and the words a caller reads
 * for every way ClickUp may not answer.
 */

export type ClickUpRequest = {
  method: ClickUpMethod;
  path: string;
  query?: [string, string][];
  body?: Record<string, unknown>;
  file?: { name: string; type: string; base64: string };
};
export type ClickUpSent = { response?: ClickUpBrokerResponse; notSent: boolean };

/** Thrown before anything left, so a write that meets it was not sent. */
export class NotSent extends Error {}

const FILE_TIMEOUT_MS = 60_000;
const FILE_REDIRECTS = 3;

/** ClickUp's own short error code, such as `OAUTH_025`; the words it adds are not passed on. */
export function errorCode(body: unknown): string | undefined {
  const code = (body as { ECODE?: unknown } | null)?.ECODE;
  return typeof code === "string" && /^[A-Z0-9_-]{1,40}$/.test(code) ? code : undefined;
}

/** API v2 names a list of values `statuses[]`; v3 repeats the plain name. */
export function queryPairs(
  path: string,
  query: Record<string, unknown> | undefined,
): [string, string][] {
  const pairs: [string, string][] = [];
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (!Array.isArray(value)) pairs.push([name, String(value)]);
    else
      for (const item of value)
        pairs.push([path.startsWith("/v3/") ? name : `${name}[]`, String(item)]);
  }
  return pairs;
}

/** Where ClickUp serves the files of its tasks and comments. */
export function isClickUpFileHost(hostname: string): boolean {
  return (
    hostname.endsWith(".clickup-attachments.com") ||
    /^attachments[a-z0-9-]*\.clickup\.com$/.test(hostname)
  );
}

/**
 * A file at ClickUp's attachment address. It is asked for without the token,
 * which only the API may see, and only ClickUp's own hosts are followed: the
 * address comes from words anyone in the workspace can write.
 */
export async function clickUpFile(
  url: string,
  options: { fetch: typeof fetch; allowLoopback: boolean },
): Promise<{ type?: string; bytes: Buffer }> {
  // i18n-exempt: refusal served to the model
  const elsewhere = "The file is not at ClickUp's own attachment address, so it was not fetched.";
  const signal = AbortSignal.timeout(FILE_TIMEOUT_MS);
  let at = url;
  for (let hop = 0; hop <= FILE_REDIRECTS; hop++) {
    if (!URL.canParse(at)) throw new ClickUpRefusal(elsewhere);
    const parsed = new URL(at);
    const loopback =
      options.allowLoopback && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
    if (
      !loopback &&
      (parsed.protocol !== "https:" ||
        parsed.port !== "" ||
        parsed.username !== "" ||
        !isClickUpFileHost(parsed.hostname))
    )
      throw new ClickUpRefusal(elsewhere);
    let response: Response;
    try {
      response = await options.fetch(parsed.href, {
        redirect: "manual",
        credentials: "omit",
        signal,
      });
    } catch {
      // i18n-exempt: refusal served to the model
      throw new ClickUpRefusal("ClickUp's file could not be reached. Call again in a moment.");
    }
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      at = URL.canParse(next, parsed) ? new URL(next, parsed).href : "";
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      // i18n-exempt: refusal served to the model
      throw new ClickUpRefusal(`ClickUp answered ${response.status} for the file.`);
    }
    const type = response.headers.get("content-type")?.split(";")[0]?.trim();
    const pieces: Buffer[] = [];
    let size = 0;
    try {
      for await (const piece of response.body) {
        size += piece.byteLength;
        if (size > CLICKUP_FILE_MAX)
          throw new ClickUpRefusal(
            // i18n-exempt: refusal served to the model
            `The file is over the ${CLICKUP_FILE_MAX / 1024 / 1024} MB this action saves.`,
          );
        pieces.push(Buffer.from(piece));
      }
    } catch (error) {
      if (error instanceof ClickUpRefusal) throw error;
      // i18n-exempt: refusal served to the model
      throw new ClickUpRefusal("ClickUp's file stopped short. Call again in a moment.");
    }
    return { ...(type ? { type } : {}), bytes: Buffer.concat(pieces) };
  }
  throw new ClickUpRefusal(elsewhere);
}

export function clickupCall(options: {
  workspace: string;
  user: string;
  caller: IntegrationCaller;
  now: () => number;
  action: string;
  /** Sends one request, waiting out a rate limit on a read. */
  send: (request: ClickUpRequest, reason: string) => Promise<ClickUpSent>;
  /** Whether the answer means ClickUp refuses the token itself. */
  tokenRefused: (response: ClickUpBrokerResponse) => Promise<boolean>;
  signedOut: () => void;
  answered: () => void;
  localFile?: (
    taskId: string,
    path: string,
    most: number,
  ) => Promise<{ name: string; path: string; bytes: Buffer; sha256: string }>;
  attachment: ClickUpCall["attachment"];
}): ClickUpCall {
  async function request(
    method: ClickUpMethod,
    path: string,
    { query, body, file }: ClickUpSend = {},
  ): Promise<unknown> {
    const write = method !== "GET";
    const pairs = queryPairs(path, query);
    let sent: ClickUpSent;
    try {
      sent = await options.send(
        {
          method,
          path,
          ...(pairs.length > 0 ? { query: pairs } : {}),
          ...(body ? { body } : {}),
          ...(file
            ? { file: { name: file.name, type: file.type, base64: file.bytes.toString("base64") } }
            : {}),
        },
        // i18n-exempt: internal broker audit reason
        `ClickUp ${options.action}: ${method} ${path}`,
      );
    } catch (error) {
      if (error instanceof NotSent) throw new ClickUpRefusal(error.message);
      sent = { notSent: false };
    }
    const { response } = sent;
    if (!response) {
      if (sent.notSent) throw new ClickUpRefusal(m.integrationsClickUpErrorSecretsLocked());
      if (write)
        throw new IntegrationOutcomeUnknown(
          // i18n-exempt: error text served to model
          "ClickUp did not answer, so it is not known whether the change was made.",
        );
      // i18n-exempt: refusal served to model
      throw new ClickUpRefusal("ClickUp could not be reached. Call again in a moment.");
    }
    if (await options.tokenRefused(response)) {
      options.signedOut();
      throw new ClickUpRefusal(m.integrationsClickUpErrorRejected());
    }
    if (write && response.status >= 500)
      throw new IntegrationOutcomeUnknown(
        // i18n-exempt: error text served to model
        `ClickUp answered ${response.status}, so it is not known whether the change was made. Read it to find out before changing it again.`,
      );
    if (response.status === 429)
      throw new ClickUpRefusal(
        write
          ? // i18n-exempt: refusal served to model
            "ClickUp's rate limit stopped this request before it ran. Writes are never retried; call again in a minute."
          : // i18n-exempt: refusal served to model
            "ClickUp's rate limit still applied after waiting. Call again in a minute.",
      );
    if (!response.ok) {
      const code = errorCode(response.body);
      throw new ClickUpRefusal(
        // i18n-exempt: refusal served to model
        `ClickUp answered ${response.status}${code ? ` (${code})` : ""} to ${method} ${path}; nothing was changed. Check the ids and values.`,
        response.status,
      );
    }
    options.answered();
    return response.body ?? {};
  }
  return {
    workspace: options.workspace,
    user: options.user,
    caller: options.caller,
    now: options.now,
    read: (path, query) => request("GET", path, query ? { query } : {}),
    write: (method, path, send) => request(method, path, send),
    async localFile(path) {
      const { caller, localFile } = options;
      if (caller.kind !== "task" || !localFile)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          "Only a task's crewmate attaches a file: it is read on the computer that task runs on.",
        );
      try {
        return await localFile(caller.taskId, path, CLICKUP_FILE_MAX);
      } catch (error) {
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `The file could not be read, so nothing was sent: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    attachment: options.attachment,
  };
}
