import { z } from "zod";
import {
  API_REQUEST_MAX_BYTES,
  type ApiDialect,
  type ApiReadMethod,
  type ApiWriteMethod,
} from "../../../forge/api";
import type { IntegrationActionSpec, IntegrationSplit } from "../../binding";
import { BITBUCKET_ROUTES } from "./bitbucketRoutes";
import { FORGE_CATALOGS, type ForgeActionKind, type ForgeGroup } from "./catalog";
import { DATA_CENTER_ROUTES } from "./dataCenterRoutes";
import { GITHUB_ROUTES } from "./githubRoutes";
import { GITLAB_ROUTES } from "./gitlabRoutes";
import { type ForgeCall, type ForgeSorter, forgeSorter } from "./routes";

/**
 * A forge's REST API as named actions (docs/integrations.md, "GitHub"):
 * each takes a path of its own routes, and the sorter refuses a path another
 * action owns, so a rule on one action holds whatever name a call uses.
 */

/** One action's input once checked: the call to send, its method always named. */
export type ForgeActionInput = {
  method: ApiReadMethod | ApiWriteMethod;
  path: string;
  body?: string;
  /** A file of the calling task's working copy, which is then the whole request. */
  file?: string;
};

export type ForgeAction = Omit<IntegrationActionSpec, "label" | "group" | "scope"> & {
  groupId: ForgeGroup;
};

export type ForgeActionSet = {
  sorter: ForgeSorter;
  actions: readonly ForgeAction[];
  splits: readonly IntegrationSplit[];
};

const ROUTES = {
  github: GITHUB_ROUTES,
  gitlab: GITLAB_ROUTES,
  bitbucket: BITBUCKET_ROUTES,
  "bitbucket-data-center": DATA_CENTER_ROUTES,
} as const satisfies Record<ApiDialect, unknown>;

const EFFECTS = { R: "reads", C: "changes", S: "sends", U: "changes" } as const satisfies Record<
  ForgeActionKind,
  IntegrationActionSpec["effect"]
>;

/** Fields an action's name already says, filled in when a call leaves them out. */
const SAID: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "github close_issue": { state: "closed" },
  "github reopen_issue": { state: "open" },
  "github create_release": { draft: true },
  "github publish_release": { draft: false },
  "gitlab close_issue": { state_event: "close" },
  "gitlab reopen_issue": { state_event: "reopen" },
};

/** Actions whose request is a file, not JSON. */
const FILES = new Set(["upload_download"]);

const WRITE_METHODS = ["DELETE", "POST", "PATCH", "PUT"] as const;
const pathSchema = z.string().min(1).max(2048);
const bodySchema = z.string().max(API_REQUEST_MAX_BYTES);

const sets = new Map<ApiDialect, ForgeActionSet>();

/** A dialect's actions, built once: they depend on nothing but the dialect. */
export function forgeActions(dialect: ApiDialect): ForgeActionSet {
  const kept = sets.get(dialect);
  if (kept) return kept;
  const sorter = forgeSorter(dialect, ROUTES[dialect]);
  const actions = FORGE_CATALOGS[dialect].flatMap(({ group, actions: named }) =>
    Object.entries(named).map(([name, [kind, words]]): ForgeAction => {
      const routes = sorter.routesOf(name);
      return {
        name,
        groupId: group,
        effect: EFFECTS[kind],
        ...(kind === "U" ? { startsOff: true as const } : {}),
        description: name.startsWith("other_") ? words : `${words} ${routeWords(routes)}`,
        input: FILES.has(name)
          ? fileInput(sorter, name)
          : kind === "R"
            ? readInput(sorter, name)
            : writeInput(sorter, name, SAID[`${dialect} ${name}`] ?? {}),
      };
    }),
  );
  const set = { sorter, actions, splits: splitsOf(dialect, sorter, actions) };
  sets.set(dialect, set);
  return set;
}

/** `GET /a, /b. PUT /c.`: each method once, with its paths. */
function routeWords(routes: readonly string[]): string {
  const byMethod = new Map<string, string[]>();
  for (const route of routes) {
    const [method = "", path = ""] = route.split(" ");
    byMethod.set(method, [...(byMethod.get(method) ?? []), path]);
  }
  return [...byMethod].map(([method, paths]) => `${method} ${paths.join(", ")}.`).join(" ");
}

/** Why a call is not `action`'s, or undefined when it is. */
function notIts(sorter: ForgeSorter, action: string, call: ForgeCall): string | undefined {
  const meaning = sorter.sort(call);
  if ("refused" in meaning) return meaning.refused;
  if (meaning.action === action || meaning.or === action) return undefined;
  // i18n-exempt: words served to the crew, which stay English
  return `${call.method} ${call.path.split("?")[0]} is ${meaning.action}, not ${action}. Call ${meaning.action} for it.`;
}

function refuse(context: z.RefinementCtx, message: string): typeof z.NEVER {
  context.addIssue({ code: "custom", message });
  return z.NEVER;
}

function readInput(sorter: ForgeSorter, action: string): z.ZodType<ForgeActionInput> {
  return z
    .strictObject({ path: pathSchema, method: z.enum(["GET", "HEAD"]).optional() })
    .transform((input, context): ForgeActionInput => {
      const call = { method: input.method ?? ("GET" as const), path: input.path };
      const why = notIts(sorter, action, call);
      return why === undefined ? call : refuse(context, why);
    });
}

function writeInput(
  sorter: ForgeSorter,
  action: string,
  said: Readonly<Record<string, unknown>>,
): z.ZodType<ForgeActionInput> {
  return z
    .strictObject({
      path: pathSchema,
      method: z.enum(WRITE_METHODS).optional(),
      body: bodySchema.optional(),
    })
    .transform((input, context): ForgeActionInput => {
      const body = bodyOf(input.body, unsaid(said, input.path));
      if (typeof body === "object") return refuse(context, body.refused);
      const call = (method: ApiWriteMethod) => ({
        method,
        path: input.path,
        ...(body === undefined ? {} : { body }),
      });
      const asked = input.method === undefined ? WRITE_METHODS : [input.method];
      const fits = asked.filter(
        (method) =>
          notIts(sorter, action, call(method)) === undefined &&
          (input.method !== undefined || sorter.names(method, input.path)),
      );
      // A removal nothing names is a DELETE unless the call says otherwise.
      const [method, ...more] =
        action === "other_delete" && fits.length === 0 && input.method === undefined
          ? (["DELETE"] as const)
          : fits;
      if (method === undefined || notIts(sorter, action, call(method)) !== undefined)
        return refuse(context, whyNot(sorter, action, asked.map(call)));
      if (more.length > 0)
        // i18n-exempt: words served to the crew, which stay English
        return refuse(context, `Name the method: ${fits.join(" or ")}.`);
      return call(method);
    });
}

/** The first method's own reason, or that the path takes none of this action's. */
function whyNot(sorter: ForgeSorter, action: string, calls: readonly ForgeCall[]): string {
  const [only, ...more] = calls;
  const known =
    more.length === 0 ? only : calls.find((call) => sorter.names(call.method, call.path));
  if (known) {
    const why = notIts(sorter, action, known);
    if (why !== undefined) return why;
  }
  // A path no method may take, such as one a server reads apart, says why itself.
  const meanings = calls.map((call) => sorter.sort(call));
  const [first] = meanings;
  if (first && "refused" in first && meanings.every((meaning) => "refused" in meaning))
    return first.refused;
  // i18n-exempt: words served to the crew, which stay English
  return action === "other_change"
    ? "Name the method: POST, PATCH or PUT."
    : `This path is none of ${action}'s. Read its paths in its description.`;
}

/** What `said` still has to fill in: a field the path's query names is already said there. */
function unsaid(
  said: Readonly<Record<string, unknown>>,
  path: string,
): Readonly<Record<string, unknown>> {
  const query = new URLSearchParams(path.split("#")[0]?.split("?").slice(1).join("?"));
  return Object.fromEntries(Object.entries(said).filter(([field]) => !query.has(field)));
}

/** The body as it will be sent, with what the action's name says filled in: JSON read once and written back, so a repeated field cannot hide. */
function bodyOf(
  text: string | undefined,
  said: Readonly<Record<string, unknown>>,
): string | undefined | { refused: string } {
  if (text === undefined) return Object.keys(said).length === 0 ? undefined : JSON.stringify(said);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // i18n-exempt: words served to the crew, which stay English
    return { refused: "body must be JSON text." };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return JSON.stringify(parsed);
  const missing = Object.entries(said).filter(([field]) => !Object.hasOwn(parsed, field));
  return JSON.stringify({ ...parsed, ...Object.fromEntries(missing) });
}

function fileInput(sorter: ForgeSorter, action: string): z.ZodType<ForgeActionInput> {
  return z
    .strictObject({
      path: pathSchema,
      file: z.string().min(1).max(1024),
      method: z.literal("POST").optional(),
    })
    .transform((input, context): ForgeActionInput => {
      const call = { method: "POST" as const, path: input.path };
      const why = notIts(sorter, action, call);
      return why === undefined ? { ...call, file: input.file } : refuse(context, why);
    });
}

/**
 * The two broad actions these were split from (docs/integrations.md,
 * "Splitting an action"), with every description they were shipped with.
 */
function splitsOf(
  dialect: ApiDialect,
  sorter: ForgeSorter,
  actions: readonly ForgeAction[],
): IntegrationSplit[] {
  const reads = actions.filter((action) => action.effect === "reads").map(({ name }) => name);
  const resolve: IntegrationSplit["resolve"] = (input) => {
    const parsed = oldInput.safeParse(input);
    if (!parsed.success)
      // i18n-exempt: words served to the crew, which stay English
      return {
        refused: "Give path, and for a change method and body, or call the smaller action.",
      };
    const { path, method = "GET", body } = parsed.data;
    const meaning = sorter.sort({ method, path, ...(body === undefined ? {} : { body }) });
    return "refused" in meaning
      ? meaning
      : { action: meaning.action, input: { ...parsed.data, method } };
  };
  return [
    {
      name: "read",
      was: { descriptions: [OLD_WORDS[dialect].read], effect: "reads" },
      covers: reads,
      resolve,
    },
    {
      name: "write",
      was: { descriptions: [OLD_WORDS[dialect].write], effect: "changes" },
      covers: actions.filter((action) => action.effect !== "reads").map(({ name }) => name),
      resolve,
    },
  ];
}

const oldInput = z.strictObject({
  path: pathSchema,
  method: z.enum(["GET", "HEAD", ...WRITE_METHODS]).optional(),
  body: bodySchema.optional(),
});

/** The broad actions' own descriptions, which a yes kept for them is bound to. */
// i18n-exempt: words served to the crew, which stay English
const OLD_WORDS: Record<ApiDialect, { read: string; write: string }> = {
  github: {
    read: "GET or HEAD one path of GitHub's REST API through the captain's GitHub sign-in, such as /user/repos?sort=updated&per_page=100 or /search/issues?q=...; it reaches whatever that sign-in may read. JSON only, no GraphQL; the answer's nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in; body is JSON text. The integration approval rule decides when it runs. Merges and default-branch moves are refused; they use the merge card.",
  },
  gitlab: oldRestWords("GitLab", "/api/v4", "/projects?membership=true", "/user"),
  bitbucket: oldRestWords(
    "Bitbucket Cloud",
    "/2.0",
    "/repositories/{workspace}?role=member",
    "/user",
  ),
  "bitbucket-data-center": oldRestWords(
    "Bitbucket Data Center",
    "the server's address, starting with /rest/",
    "/rest/api/latest/repos?permission=REPO_WRITE",
    "/rest/api/latest/dashboard/pull-requests",
  ),
};

function oldRestWords(name: string, after: string, example: string, another: string) {
  // i18n-exempt: words served to the crew, which stay English
  return {
    read: `GET or HEAD one relative ${name} REST API path (the part after ${after}), such as ${example} or ${another}. JSON only; nextPath reads the next page.`,
    write: `POST, PATCH, PUT or DELETE one relative ${name} REST API path, with body as JSON text. The integration approval rule decides when it runs. Merges and default-branch moves require the merge card.`,
  };
}
