/**
 * The ClickUp routes the app can reach (docs/integrations.md, "ClickUp"),
 * the only list the `clickup-api` broker, the binding and the crew's help
 * read. No route deletes a task, list, comment or doc: the only DELETEs
 * clear a custom field's value or take a tag off a task.
 */

export type ClickUpEffect = "reads" | "changes" | "sends";
export type ClickUpMethod = "GET" | "POST" | "PUT" | "DELETE";

/**
 * Where a change or a send lands, so one Allow covers one place: the
 * ClickUp List (`list`, or `task` with the List the task is in, checked at
 * the call), a task's move between two Lists, a workspace's time entries, one
 * Doc, a chat channel, or the chat message a reply answers.
 */
export type ClickUpPlace =
  | "none"
  | "list"
  | "task"
  | "move"
  | "time"
  | "doc"
  | "channel"
  | "message";

export type ClickUpRoute = {
  effect: ClickUpEffect;
  method: ClickUpMethod;
  /** The path after `/api`, with `{name}` for each id the path carries. */
  template: string;
  place: ClickUpPlace;
};

export type ClickUpMatch = { route: ClickUpRoute; params: Record<string, string> };

const read = (template: string): ClickUpRoute => ({
  effect: "reads",
  method: "GET",
  template,
  place: "none",
});
const change = (
  method: ClickUpMethod,
  template: string,
  place: Exclude<ClickUpPlace, "none">,
): ClickUpRoute => ({ effect: "changes", method, template, place });
const send = (template: string, place: Exclude<ClickUpPlace, "none">): ClickUpRoute => ({
  effect: "sends",
  method: "POST",
  template,
  place,
});

export const CLICKUP_ROUTES: readonly ClickUpRoute[] = [
  // The person and their workspaces.
  read("/v2/user"),
  read("/v2/team"),
  // Spaces, folders, lists.
  read("/v2/team/{team}/space"),
  read("/v2/space/{space}"),
  read("/v2/space/{space}/folder"),
  read("/v2/folder/{folder}"),
  read("/v2/folder/{folder}/list"),
  read("/v2/space/{space}/list"),
  read("/v2/list/{list}"),
  // Tasks and views.
  read("/v2/list/{list}/task"),
  read("/v2/task/{task}"),
  read("/v2/team/{team}/task"),
  read("/v2/task/{task}/time_in_status"),
  read("/v2/team/{team}/view"),
  read("/v2/space/{space}/view"),
  read("/v2/folder/{folder}/view"),
  read("/v2/list/{list}/view"),
  read("/v2/view/{view}"),
  read("/v2/view/{view}/task"),
  // Custom fields, tags, members.
  read("/v2/list/{list}/field"),
  read("/v2/folder/{folder}/field"),
  read("/v2/space/{space}/field"),
  read("/v2/team/{team}/field"),
  read("/v2/space/{space}/tag"),
  read("/v2/task/{task}/member"),
  read("/v2/list/{list}/member"),
  // Comments.
  read("/v2/task/{task}/comment"),
  read("/v2/list/{list}/comment"),
  read("/v2/view/{view}/comment"),
  read("/v2/comment/{comment}/reply"),
  // Time entries.
  read("/v2/team/{team}/time_entries"),
  read("/v2/team/{team}/time_entries/current"),
  read("/v2/team/{team}/time_entries/{entry}"),
  // Docs and chat (API v3).
  read("/v3/workspaces/{workspace}/docs"),
  read("/v3/workspaces/{workspace}/docs/{doc}"),
  read("/v3/workspaces/{workspace}/docs/{doc}/page_listing"),
  read("/v3/workspaces/{workspace}/docs/{doc}/pages"),
  read("/v3/workspaces/{workspace}/docs/{doc}/pages/{page}"),
  read("/v3/workspaces/{workspace}/chat/channels"),
  read("/v3/workspaces/{workspace}/chat/channels/{channel}"),
  read("/v3/workspaces/{workspace}/chat/channels/{channel}/members"),
  read("/v3/workspaces/{workspace}/chat/channels/{channel}/messages"),
  read("/v3/workspaces/{workspace}/chat/messages/{message}/replies"),
  read("/v3/workspaces/{workspace}/tasks/{task}/lists"),
  read("/v3/workspaces/{workspace}/tasks/{task}/tags"),

  // Changes: tasks, custom fields, tags, lists, time entries, doc pages.
  change("POST", "/v2/list/{list}/task", "list"),
  change("PUT", "/v2/task/{task}", "task"),
  change("POST", "/v2/task/{task}/field/{field}", "task"),
  change("DELETE", "/v2/task/{task}/field/{field}", "task"),
  change("POST", "/v2/task/{task}/tag/{tag}", "task"),
  change("DELETE", "/v2/task/{task}/tag/{tag}", "task"),
  change("PUT", "/v3/workspaces/{workspace}/tasks/{task}/home_list/{target}", "move"),
  change("PUT", "/v2/list/{list}", "list"),
  change("POST", "/v2/team/{team}/time_entries", "time"),
  change("PUT", "/v2/team/{team}/time_entries/{entry}", "time"),
  change("POST", "/v2/team/{team}/time_entries/start", "time"),
  change("POST", "/v2/team/{team}/time_entries/stop", "time"),
  change("POST", "/v3/workspaces/{workspace}/docs/{doc}/pages", "doc"),
  change("PUT", "/v3/workspaces/{workspace}/docs/{doc}/pages/{page}", "doc"),

  // Sends: they post as the person and can notify people.
  send("/v2/task/{task}/comment", "task"),
  send("/v2/list/{list}/comment", "list"),
  send("/v3/workspaces/{workspace}/chat/channels/{channel}/messages", "channel"),
  send("/v3/workspaces/{workspace}/chat/messages/{message}/replies", "message"),
];

const ID = "[A-Za-z0-9_-]{1,64}";
/** A tag's name as the caller percent-encoded it: any characters but a path break. */
const TAG = "[^/?#\\\\]{1,128}";

const COMPILED = CLICKUP_ROUTES.map((route) => {
  const names: string[] = [];
  const source = route.template
    .split("/")
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(name);
      return `(${name === "tag" ? TAG : ID})`;
    })
    .join("/");
  return { route, names, pattern: new RegExp(`^${source}$`) };
});

/** A path that could leave the routes above: a dot segment, an escaped slash or backslash, a query or fragment. */
function escapes(path: string): boolean {
  return (
    path.includes("//") ||
    path.split("/").some((part) => /^(\.|%2e){1,2}$/i.test(part)) ||
    /%2f|%5c|%2e%2e|%00|\\|[?#\s]/i.test(path)
  );
}

/** Which route a method and a path (after `/api`, without a query) is, or none. */
export function matchClickUpRoute(method: string, path: string): ClickUpMatch | undefined {
  if (!path.startsWith("/") || escapes(path)) return undefined;
  for (const { route, names, pattern } of COMPILED) {
    if (route.method !== method) continue;
    const found = pattern.exec(path);
    if (!found) continue;
    const params: Record<string, string> = {};
    names.forEach((name, index) => {
      params[name] = found[index + 1] as string;
    });
    return { route, params };
  }
  return undefined;
}

/** The workspace id a path names, when it names one. */
export function workspaceOf(params: Record<string, string>): string | undefined {
  return params.team ?? params.workspace;
}
