import type { ForgePlace, IntegrationScope } from "@shared/writeAsk";
import type { ApiDialect } from "../forge/api";

/**
 * What one Allow for this task covers for each kind (docs/integrations.md,
 * "The rules"; INF-2993, and INF-7339 piece 1 for a forge's changes). An
 * action with no scope of its own is covered whole on its connection
 * (`IntegrationActionSpec.scope`).
 */

/** The scope of an action whose kind names no narrower place. */
export const WHOLE_ACTION: IntegrationScope = { key: "", words: "any input" };

/**
 * A path segment that could leave the place it seems to be in: a dot
 * segment, an escaped dot (which a URL reads as one) or a backslash.
 */
const UNSAFE_SEGMENT = /^\.{1,2}$|%2e|%5c|\\/i;
/** An escaped slash: only a GitLab project's id holds one, as its encoded path. */
const ESCAPED_SLASH = /%2f/i;

/**
 * The path's segments without its query or fragment, and whether any is
 * unsafe; `encodedAt` is the one segment that may hold an escaped slash.
 */
function segments(path: string, encodedAt?: number): { parts: string[]; unsafe: boolean } {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const parts = bare.split("/").filter((part, index) => index > 0 || part !== "");
  return {
    parts,
    unsafe: parts.some(
      (part, index) =>
        UNSAFE_SEGMENT.test(part) || (index !== encodedAt && ESCAPED_SLASH.test(part)),
    ),
  };
}

function bare(path: string): string {
  const head = path.split(/[?#]/, 1)[0] ?? "";
  return head.startsWith("/") ? head : `/${head}`;
}

/** The methods that change something; any other only reads. */
const CHANGES = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/**
 * A REST call through a forge's sign-in (GitHub, GitHub Enterprise, GitLab
 * or Bitbucket), placed by its project: the repository (`/repos/{owner}/{repo}`,
 * Bitbucket's `/repositories/{workspace}/{repo}`, or Bitbucket Data
 * Center's `/projects/{KEY}/repos/{slug}` under any of its APIs, in lower
 * case) or the GitLab project (`/projects/{id}`).
 *
 * A read covers the same method anywhere in the project (INF-2993). A change
 * takes one of four places (INF-7339 piece 1, the captain's pick "Adds and
 * changes inside the same place; removals ask separately"): any POST, PATCH
 * or PUT inside the project; any DELETE inside it; the project's own path
 * with this method; or, for a path outside a project or with a segment that
 * could leave one, that path exactly as written without its query.
 *
 * The keys inside a project start with a word no key before INF-7339 had,
 * so an allowance kept under an older key never covers a call it did not
 * cover then.
 */
export function forgeScope(kind: ApiDialect): (input: unknown) => IntegrationScope {
  const place = FORGE_PLACES[kind];
  return (input) => {
    const { method = "GET", path } = input as { method?: string; path: string };
    const { parts, unsafe } = segments(path, place.encodedAt);
    const found = unsafe ? undefined : place.of(parts);
    const removes = method === "DELETE";
    if (!CHANGES.has(method)) {
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      if (found)
        return { key: `${method} ${found.base}`, words: `${method} requests to ${found.said}` };
      const exact = bare(path);
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      return { key: `${method} ${exact}`, words: `${method} requests to ${exact}` };
    }
    if (!found) {
      const exact = bare(path);
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      return {
        key: `${method} ${exact}`,
        words: `${method} requests to ${exact}`,
        forge: { size: "outside", path: exact, removes },
      };
    }
    const inside = found.rest.filter((part) => part !== "").join("/");
    const forge = (size: ForgePlace["size"]): ForgePlace => ({
      size,
      project: found.name,
      path: inside,
      removes,
    });
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    if (inside === "")
      return {
        key: `project ${method} ${found.base}`,
        words: `${method} requests to ${found.said} itself`,
        forge: forge("project"),
      };
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return removes
      ? {
          key: `removals ${found.base}`,
          words: `removals in ${found.said}`,
          forge: forge("removals"),
        }
      : {
          key: `changes ${found.base}`,
          words: `adds and changes in ${found.said}`,
          forge: forge("changes"),
        };
  };
}

/**
 * A project found in a path: `base` is its own path as keys compare it,
 * `name` how the host names it, `said` how a scope's words name it, and
 * `rest` the segments after it.
 */
type FoundProject = { base: string; name: string; said: string; rest: string[] };

/** A repository by its owner and name, under the root its host names repositories by. */
function repository(root: string, owner: string, repo: string, rest: string[]): FoundProject {
  const name = `${owner}/${repo}`.toLowerCase();
  return { base: `/${root}/${name}`, name, said: name, rest };
}

/** Each kind's own place in a REST path: a repository, or a project by its id. */
const FORGE_PLACES: Record<
  ApiDialect,
  {
    /** The one segment that may hold an escaped slash. */
    encodedAt?: number;
    of: (parts: string[]) => FoundProject | undefined;
  }
> = {
  github: {
    of: ([root, first, second, ...rest]) => {
      if (root !== "repos" || !first || !second) return undefined;
      return repository("repos", first, second, rest);
    },
  },
  gitlab: {
    encodedAt: 1,
    of: ([root, first, ...rest]) => {
      if (root !== "projects" || !first) return undefined;
      const id = first.toLowerCase();
      let name = id;
      try {
        name = decodeURIComponent(id);
      } catch {
        // An id that does not decode is named as written.
      }
      return { base: `/projects/${id}`, name, said: `project ${name}`, rest };
    },
  },
  bitbucket: {
    of: ([root, first, second, ...rest]) => {
      if (root !== "repositories" || !first || !second) return undefined;
      return repository("repositories", first, second, rest);
    },
  },
  // `/rest/{api}/{version}/projects/{KEY}/repos/{slug}`, or `/users/{slug}` for `~slug`, a person's own project keyed by their user slug.
  "bitbucket-data-center": {
    of: ([rest, api, version, root, owner, repos, slug, ...after]) => {
      if (rest !== "rest" || !api || !version || repos !== "repos" || !owner || !slug)
        return undefined;
      if (root !== "projects" && root !== "users") return undefined;
      return repository("projects", root === "users" ? `~${owner}` : owner, slug, after);
    },
  },
};

/** Who a calendar change notifies, by `send_updates`. */
const NOTIFIES: Record<string, string> = {
  none: "notifying nobody",
  all: "notifying every guest",
  externalOnly: "notifying guests outside your organization",
};

export function calendarScope(input: unknown): IntegrationScope {
  const { calendar = "primary", send_updates = "none" } = input as {
    calendar?: string;
    send_updates?: string;
  };
  return {
    key: JSON.stringify([calendar, send_updates]),
    words: `events in the ${calendar} calendar, ${NOTIFIES[send_updates] ?? send_updates}`,
  };
}

export function recipientsScope(input: unknown): IntegrationScope {
  const { to, cc = [] } = input as { to: string[]; cc?: string[] };
  const all = [...new Set([...to, ...cc].map((address) => address.trim().toLowerCase()))].sort();
  return { key: JSON.stringify(all), words: `messages to ${all.join(", ")}` };
}

/** One Gmail message or conversation moved to the trash, by its id under `field`: a yes for one covers no other. */
export function gmailItemScope(
  kind: "message" | "conversation",
  field: "id" | "thread",
): (input: unknown) => IntegrationScope {
  return (input) => {
    const id = (input as Record<string, string>)[field] ?? "";
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    return { key: id, words: `the ${kind} ${id}` };
  };
}

/** Guests invited to one event, by who they are and whom the invitation notifies. */
export function invitationScope(input: unknown): IntegrationScope {
  const {
    calendar = "primary",
    id,
    guests,
    send_updates = "all",
  } = input as { calendar?: string; id: string; guests: string[]; send_updates?: string };
  const all = [...new Set(guests.map((guest) => guest.trim().toLowerCase()))].sort();
  return {
    key: JSON.stringify([calendar, id, all, send_updates]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `inviting ${all.join(", ")} to the event ${id} in the ${calendar} calendar, ${NOTIFIES[send_updates] ?? send_updates}`,
  };
}

/** One event deleted, by whom the deletion notifies: a yes for one event covers no other. */
export function calendarEventScope(input: unknown): IntegrationScope {
  const {
    calendar = "primary",
    id,
    send_updates = "none",
  } = input as { calendar?: string; id: string; send_updates?: string };
  return {
    key: JSON.stringify([calendar, id, send_updates]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `the event ${id} in the ${calendar} calendar, ${NOTIFIES[send_updates] ?? send_updates}`,
  };
}

/** One answer to one event's invitation, by whom it notifies: a yes to accept covers no decline. */
export function eventAnswerScope(input: unknown): IntegrationScope {
  const {
    calendar = "primary",
    id,
    response,
    send_updates = "all",
  } = input as { calendar?: string; id: string; response: string; send_updates?: string };
  return {
    key: JSON.stringify([calendar, id, response, send_updates]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `answering ${response} to the event ${id} in the ${calendar} calendar, ${NOTIFIES[send_updates] ?? send_updates}`,
  };
}

/**
 * A change to one Drive file, Google Doc or Sheet, by its Drive id: one
 * allowance covers one file (INF-6447, as a calendar's covers one calendar).
 */
export function googleFileScope(
  kind: "file" | "document" | "spreadsheet",
): (input: unknown) => IntegrationScope {
  return (input) => {
    const { id } = input as { id: string };
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    return { key: id, words: `the ${kind} ${id}` };
  };
}

/** A new file, folder, Google Doc or Sheet, by the Drive folder it is made in: the top of My Drive when none is named. */
export function newGoogleFileScope(
  kind: "file" | "folder" | "document" | "spreadsheet",
): (input: unknown) => IntegrationScope {
  return (input) => {
    const { folder } = input as { folder?: string };
    return {
      key: folder ?? "",
      // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
      words: folder ? `new ${kind}s in the Drive folder ${folder}` : `new ${kind}s in My Drive`,
    };
  };
}

/** One Drive file moved into one folder: who can open the folder can open the file there. */
export function moveFileScope(input: unknown): IntegrationScope {
  const { id, folder } = input as { id: string; folder: string };
  return {
    key: JSON.stringify([id, folder]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `moving the file ${id} into the Drive folder ${folder}`,
  };
}

/** Copies of one Drive file, by the folder they go in: beside the file when none is named. */
export function copyFileScope(input: unknown): IntegrationScope {
  const { id, folder } = input as { id: string; folder?: string };
  return {
    key: JSON.stringify([id, folder ?? ""]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `copies of the file ${id} ${folder ? `in the Drive folder ${folder}` : "beside it"}`,
  };
}

/** One Drive file shared with one person, or anyone with its link, in one role until one time: a yes that ends covers no share that does not. */
export function shareFileScope(input: unknown): IntegrationScope {
  const { id, email, role, until } = input as {
    id: string;
    email?: string;
    role: string;
    until?: string;
  };
  const who = email?.trim().toLowerCase();
  return {
    key: JSON.stringify([id, who ?? null, role, until ?? null]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `sharing the file ${id} with ${who ?? "anyone with the link"} as ${role}${until ? ` until ${until}` : ""}`,
  };
}

/** Replies in one comment thread of one Drive file. */
export function commentScope(input: unknown): IntegrationScope {
  const { id, comment } = input as { id: string; comment: string };
  return {
    key: JSON.stringify([id, comment]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `the comment ${comment} on the file ${id}`,
  };
}

/** One tab copied into one spreadsheet, its own when none is named. */
export function copyTabScope(input: unknown): IntegrationScope {
  const { id, to } = input as { id: string; to?: string };
  return {
    key: JSON.stringify([id, to ?? id]),
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    words: `tabs copied from the spreadsheet ${id} into ${to && to !== id ? `the spreadsheet ${to}` : "itself"}`,
  };
}
