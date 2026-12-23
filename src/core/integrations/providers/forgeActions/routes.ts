import { type ApiDialect, apiShapeOf } from "../../../forge/api";
import { mergeWriteRefusal } from "../../../forge/apiWriteGuard";
import { ForgeError } from "../../../forge/forge";

/**
 * Which one named action a REST call through a forge's sign-in is
 * (docs/integrations.md, "GitHub"). Each dialect's table names the routes
 * its actions own, and every other call is `other_read`, `other_change` or
 * `other_delete`. The named actions, the `other_*` ones and the old broad
 * `read` and `write` all ask this one sorter, so an action that is off is
 * reached under no other name.
 */

/** A call as an action's input carries it. */
export type ForgeCall = { method: string; path: string; body?: string };

/** What a call means: the one action that owns it, or why no action sends it. */
export type Meaning =
  | {
      action: string;
      /**
       * A second action the same call may be sent as, because the host takes
       * both sets of fields in one request. Whichever is asked must leave the
       * other's fields as they are, which is read before it is sent.
       */
      or?: string;
    }
  | { refused: string };

/** A call's fields, the body's and the query's: GitLab reads a write's fields from either. */
export type Fields = ReadonlyMap<string, unknown>;

export type Decide = (
  fields: Fields,
  /** `inQuery` holds the fields the path's query names, which some hosts leave unread in a write. */
  call: { trailingSlash: boolean; inQuery: ReadonlySet<string> },
) => Meaning;

/**
 * One dialect's table. A route is `METHOD /path` where `{x}` is one segment
 * and `{x...}` one or more; the most exact route wins, so the order written
 * says nothing.
 */
export type ForgeRoutes = {
  /** The routes each action owns whole. */
  own: Readonly<Record<string, readonly string[]>>;
  /** Routes whose fields say which action a call is, with every action it can be. */
  shared: readonly { routes: readonly string[]; may: readonly string[]; decide: Decide }[];
  /** The host takes POST where the table says PATCH, as GitHub does. */
  postPatches?: true;
  /** What no call that changes something may hold, whichever action it is. */
  guard?: (segments: readonly string[], fields: Fields) => { refused: string } | undefined;
  /** Routes nothing here sends, and why. */
  refused: readonly { routes: readonly string[]; why: () => string }[];
  /** The path's segments as the table spells them, or why the path is refused. */
  canonical: (segments: string[], writes: boolean) => string[] | { refused: string };
};

// i18n-exempt: words served to the crew, which stay English
export const merges = () => mergeWriteRefusal();

/** A project's own settings, whose default branch only the merge card moves. */
export const settingsKeeping =
  (field: string, action = "update_repository_settings"): Decide =>
  (fields) =>
    fields.has(field) ? { refused: mergeWriteRefusal() } : { action };

/** A call that would do two actions' work at once, so turning one off could not hold. */
export function mixed(actions: readonly string[]): Meaning {
  return {
    // i18n-exempt: words served to the crew, which stay English
    refused: `This one request is the work of ${actions.join(" and ")}. Send each part with its own action.`,
  };
}

/**
 * The action a set of fields means: each field's own action, `rest` for a
 * field no action names, and a refusal when they name more than one.
 */
export function byFields(
  rest: string,
  of: Readonly<Record<string, (value: unknown) => string | { refused: string }>>,
): Decide {
  return (fields) => {
    const actions = new Set<string>();
    for (const [name, value] of fields) {
      const found = of[name]?.(value) ?? rest;
      if (typeof found !== "string") return found;
      actions.add(found);
    }
    const [only = rest, ...more] = actions;
    return more.length > 0 ? mixed([...actions]) : { action: only };
  };
}

type Part = { fixed: string } | { any: "one" | "many"; slashed?: true };

/** The one-segment names whose value may hold an escaped slash: GitLab's project path, a tag and a ref. */
const SLASHED = new Set(["{id}", "{tag}", "{ref}"]);
type Compiled = { method: string; parts: Part[]; decide: Decide; route: string };

function compile(route: string): { method: string; parts: Part[] } {
  const [method = "", path = ""] = route.split(" ");
  return {
    method,
    parts: path
      .split("/")
      .slice(1)
      .map((part) =>
        part.startsWith("{")
          ? {
              any: part.endsWith("...}") ? ("many" as const) : ("one" as const),
              ...(SLASHED.has(part) ? { slashed: true as const } : {}),
            }
          : { fixed: part.toLowerCase() },
      ),
  };
}

/** A format ending some hosts drop before they match a path: `merge.json` is `merge`. */
const FORMAT = /\.(?:json|xml|txt|html)$/;

function fits(parts: readonly Part[], segments: readonly string[]): boolean {
  const [part, ...later] = parts;
  if (!part) return segments.length === 0;
  const [segment, ...after] = segments;
  if (segment === undefined) return false;
  if ("fixed" in part) {
    const said = segment.toLowerCase();
    const same =
      said === part.fixed || (after.length === 0 && said.replace(FORMAT, "") === part.fixed);
    return same && fits(later, after);
  }
  if (part.any === "one")
    return (part.slashed === true || !segment.includes("/")) && fits(later, after);
  for (let taken = 1; taken <= segments.length; taken += 1)
    if (fits(later, segments.slice(taken))) return true;
  return false;
}

/** Whether `a` is the more exact route: the first part they differ in decides. */
function closer(a: readonly Part[], b: readonly Part[]): boolean {
  const weight = (part: Part | undefined) =>
    part === undefined ? 0 : "fixed" in part ? 3 : part.any === "one" ? 2 : 1;
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const gap = weight(a[at]) - weight(b[at]);
    if (gap !== 0) return gap > 0;
  }
  return false;
}

export type ForgeSorter = {
  sort: (call: ForgeCall) => Meaning;
  /** Whether the table names a route for exactly this method, so a call may leave its method out. */
  names: (method: string, path: string) => boolean;
  /** The routes an action can send, as its description lists them. */
  routesOf: (action: string) => string[];
};

const OTHER: Record<string, string> = { GET: "other_read", DELETE: "other_delete" };

export function forgeSorter(dialect: ApiDialect, table: ForgeRoutes): ForgeSorter {
  const compiled: Compiled[] = [
    ...Object.entries(table.own).flatMap(([action, routes]) =>
      routes.map((route) => ({ ...compile(route), route, decide: () => ({ action }) })),
    ),
    ...table.shared.flatMap(({ routes, decide }) =>
      routes.map((route) => ({ ...compile(route), route, decide })),
    ),
    ...table.refused.flatMap(({ routes, why }) =>
      routes.map((route) => ({ ...compile(route), route, decide: () => ({ refused: why() }) })),
    ),
  ];
  const seen = new Set<string>();
  for (const { method, parts } of compiled) {
    const key = JSON.stringify([method, parts]);
    if (seen.has(key)) throw new Error(`${dialect} names one route twice: ${key}`);
    seen.add(key);
  }
  const routeFor = (method: string, segments: readonly string[]) =>
    compiled
      .filter((each) => each.method === method && fits(each.parts, segments))
      .reduce<Compiled | undefined>(
        (best, each) => (best && !closer(each.parts, best.parts) ? best : each),
        undefined,
      );
  /** The most exact route for these segments, in either reading of an escaped slash. */
  const find = (method: string, segments: readonly string[]) =>
    routeFor(method, segments) ??
    // An escaped slash after the project's own path may be read as one
    // segment or as two; a route either reading finds owns the call.
    routeFor(
      method,
      segments.flatMap((segment, at) => (at < 2 ? [segment] : segment.split("/"))),
    );
  return {
    names: (method, path) => {
      const shape = shapeOf(dialect, { method, path });
      if ("refused" in shape) return false;
      const { segments } = segmentsOf(shape.segments);
      const canonical = table.canonical(segments, shape.write);
      return !("refused" in canonical) && find(method, canonical) !== undefined;
    },
    sort: (call) => {
      const shape = shapeOf(dialect, call);
      if ("refused" in shape) return shape;
      const method = shape.method === "HEAD" ? "GET" : shape.method;
      const { segments, trailingSlash } = segmentsOf(shape.segments);
      const canonical = table.canonical(segments, shape.write);
      if ("refused" in canonical) return canonical;
      const fields = fieldsOf(shape.query, call.body);
      if ("refused" in fields) return fields;
      const guarded = shape.write ? table.guard?.(canonical, fields.fields) : undefined;
      if (guarded) return guarded;
      const found =
        find(method, canonical) ??
        (method === "POST" && table.postPatches ? find("PATCH", canonical) : undefined);
      if (found) return found.decide(fields.fields, { trailingSlash, inQuery: fields.inQuery });
      return { action: OTHER[method] ?? "other_change" };
    },
    routesOf: (action) => [
      ...(table.own[action] ?? []),
      ...table.shared.flatMap(({ routes, may }) => (may.includes(action) ? routes : [])),
    ],
  };
}

/** A path's decoded segments, without the empty one a trailing slash leaves. */
function segmentsOf(raw: readonly string[]) {
  const segments = raw.map((segment) => decodeURIComponent(segment));
  const trailingSlash = segments.length > 1 && segments.at(-1) === "";
  if (trailingSlash) segments.pop();
  return { segments, trailingSlash };
}

/** The call's parts as the gateway itself reads them, so both see one path. */
function shapeOf(dialect: ApiDialect, call: ForgeCall) {
  try {
    return apiShapeOf(call.method, call.path, Buffer.byteLength(call.body ?? ""), {
      encodedSlash: dialect === "gitlab",
      scope: "",
    });
  } catch (caught) {
    if (caught instanceof ForgeError) return { refused: caught.message.trim() };
    throw caught;
  }
}

function fieldsOf(
  query: string,
  body?: string,
): { fields: Fields; inQuery: ReadonlySet<string> } | { refused: string } {
  const fields = new Map<string, unknown>();
  const bracketed = new Map<string, boolean>();
  for (const [name, value] of new URLSearchParams(query)) {
    // GitLab's parser reads `[branch]` as `branch` but `branch[` as a field of its own, so only
    // `branch` and `branch[...]`, which every reader takes alike, are judged.
    const [, field, brackets] = /^([^[\]]+)((?:\[[^[\]]*\])*)$/.exec(name) ?? [];
    if (field === undefined)
      // i18n-exempt: words served to the crew, which stay English
      return { refused: `Write ${name} in the path as a plain field name. Nothing was sent.` };
    const hasBrackets = brackets !== "";
    if ((bracketed.get(field) ?? hasBrackets) !== hasBrackets)
      // i18n-exempt: words served to the crew, which stay English
      return { refused: `${field} is in the path both with and without brackets. Give it once.` };
    bracketed.set(field, hasBrackets);
    fields.set(field, value);
  }
  const inQuery = new Set(fields.keys());
  if (body === undefined) return { fields, inQuery };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // i18n-exempt: words served to the crew, which stay English
    return { refused: "body must be JSON text." };
  }
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const [name, value] of Object.entries(parsed)) {
      // A host leaves `actions[]` in JSON unread, so it must never stand in for the `actions` beside it.
      const field = /^(\w+)(?:\[\w*\])+$/.exec(name)?.[1];
      if (field !== undefined)
        // i18n-exempt: words served to the crew, which stay English
        return { refused: `Write ${name} as ${field} in the JSON body. Nothing was sent.` };
      // Which of the two a host takes is its own choice, so neither is judged alone.
      if (inQuery.has(name))
        // i18n-exempt: words served to the crew, which stay English
        return { refused: `${name} is in both the path and body. Give it once.` };
      fields.set(name, value);
    }
  }
  return { fields, inQuery };
}
