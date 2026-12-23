import { keepFields } from "../forge/answerFields";
import type { ForgeApi, ForgeApiResponse } from "../forge/api";

/**
 * What the gateway serves a task of a host's answer (`docs/forge.md`, "The
 * gateway"): its status, ids and paging, the body with credentials removed,
 * and only the fields a read names.
 */

/**
 * Query names GitHub (and the same shape on GitLab) uses for a temporary
 * credential on a link. A private file's `download_url` carries `token`.
 * Anything else in the answer, including the file's content, stays.
 */
const CREDENTIAL_QUERY = new Set(["token", "access_token"]);

/**
 * Field names a host uses for a credential in an answer's body, and the note
 * that says it was left out. A private GitHub repository's answer carries
 * `temp_clone_token`, which clones it (INF-652), and a GitLab project's or
 * group's `runners_token`, which adds a runner to it. An empty one, as a
 * public repository's answer has, holds nothing and stays.
 */
const CREDENTIAL_FIELDS = new Map<string, () => string>([
  ["temp_clone_token", () => CLONE_TOKEN_NOTE],
  ["runners_token", () => RUNNER_TOKEN_NOTE],
]);

// i18n-exempt: a note in the gateway answer served to the crewmate
export const DOWNLOAD_TOKEN_NOTE = "Download tokens were removed from links.";

// i18n-exempt: a note in the gateway answer served to the crewmate
export const CLONE_TOKEN_NOTE = "Temporary clone tokens were removed.";

// i18n-exempt: a note in the gateway answer served to the crewmate
export const RUNNER_TOKEN_NOTE = "Runner registration tokens were removed.";

/** What was left out of an answer, for its note. */
type Removed = { links: boolean; fields: Set<string> };

/**
 * Status, ids and the bounded answer; a next page only as a path a read may
 * reach. A read that names `fields` gets only those of a successful answer's
 * body; a refusal's body is the host's own words, kept whole so the caller
 * learns why.
 */
export function render(
  response: ForgeApiResponse,
  api: ForgeApi,
  said: string[] = [],
  fields?: readonly string[],
): string {
  return rendered(response, api, said, fields).text;
}

/** `render`'s text, and the body it serves, for a read to measure what it keeps. */
export function rendered(
  response: ForgeApiResponse,
  api: ForgeApi,
  said: string[] = [],
  fields?: readonly string[],
): { text: string; body: unknown } {
  let body: unknown = response.body;
  if (response.body) {
    try {
      body = JSON.parse(response.body);
    } catch {
      body = response.body;
    }
  } else body = null;
  const removed: Removed = { links: false, fields: new Set() };
  let cleaned = stripCredentials(body, removed);
  let unmatched: string[] = [];
  if (fields && response.status < 300) {
    const kept = keepFields(cleaned, fields);
    cleaned = kept.kept ?? null;
    unmatched = kept.unmatched;
  }
  const notes = [
    ...said,
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 404 ? "404 can also mean the sign-in cannot see the route." : undefined,
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 403 && response.rateLimit?.remaining === 0
      ? "The hourly allowance is spent; retry after the reset time."
      : undefined,
    // Bitbucket answers a spent hourly allowance with a 429.
    // i18n-exempt: a note in the gateway answer served to the crewmate
    response.status === 429 ? "The hourly allowance is spent; retry later." : undefined,
    removed.links ? DOWNLOAD_TOKEN_NOTE : undefined,
    ...[...CREDENTIAL_FIELDS].map(([field, note]) =>
      removed.fields.has(field) ? note() : undefined,
    ),
    // i18n-exempt: a note in the gateway answer served to the crewmate
    unmatched.length > 0 ? `Nothing in the answer matched ${unmatched.join(", ")}.` : undefined,
  ].filter((note) => note !== undefined);
  const text = JSON.stringify(
    {
      status: response.status,
      ok: response.status < 300,
      requestId: response.requestId,
      ...(response.rateLimit ? { rateLimit: response.rateLimit } : {}),
      ...(response.retryAfterSeconds ? { retryAfterSeconds: response.retryAfterSeconds } : {}),
      nextPath: api.nextPath(response.link),
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
      body: cleaned,
    },
    null,
    2,
  );
  return { text, body: cleaned };
}

/**
 * Remove credentials from a parsed answer: credential query parameters from
 * every link, and every nonempty credential field at any depth. A value is a
 * link only when the whole string is one, so file content that mentions a
 * token is left as GitHub returned it.
 */
function stripCredentials(value: unknown, removed: Removed): unknown {
  if (typeof value === "string") {
    const stripped = stripCredentialQuery(value);
    if (stripped === null) return value;
    removed.links = true;
    return stripped;
  }
  if (Array.isArray(value)) return value.map((item) => stripCredentials(item, removed));
  if (value !== null && typeof value === "object") {
    // fromEntries defines each key as its own field, so an answer's "__proto__" stays a field.
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (CREDENTIAL_FIELDS.has(key) && typeof item === "string" && item !== "") {
          removed.fields.add(key);
          return [];
        }
        return [[key, stripCredentials(item, removed)]];
      }),
    );
  }
  return value;
}

function stripCredentialQuery(text: string): string | null {
  if (!/^https?:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const drop = [...url.searchParams.keys()].filter((key) =>
    CREDENTIAL_QUERY.has(key.toLowerCase()),
  );
  if (drop.length === 0) return null;
  for (const key of drop) url.searchParams.delete(key);
  return url.toString();
}
