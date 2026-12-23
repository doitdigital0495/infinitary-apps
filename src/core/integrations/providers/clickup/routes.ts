/**
 * The ClickUp routes the app can reach (docs/integrations.md, "ClickUp"),
 * the only list the `clickup-api` broker sends to. No route deletes a task,
 * a List, a folder, a comment or a Doc: a DELETE empties a custom field,
 * takes a tag, a dependency or a link off a task, takes a task out of a
 * second List, or removes a checklist, a line of one or a time entry.
 */

export type ClickUpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ClickUpRoute = {
  method: ClickUpMethod;
  /** The path after `/api`, with `{name}` for each id the path carries. */
  template: string;
};

export type ClickUpMatch = { route: ClickUpRoute; params: Record<string, string> };

const ROUTES: readonly (readonly [ClickUpMethod, string])[] = [
  // Reads.
  ["GET", "/v2/user"],
  ["GET", "/v2/team"],
  ["GET", "/v2/team/{team}/space"],
  ["GET", "/v2/space/{space}"],
  ["GET", "/v2/space/{space}/folder"],
  ["GET", "/v2/folder/{folder}"],
  ["GET", "/v2/folder/{folder}/list"],
  ["GET", "/v2/space/{space}/list"],
  ["GET", "/v2/list/{list}"],
  ["GET", "/v2/list/{list}/task"],
  ["GET", "/v2/task/{task}"],
  ["GET", "/v2/team/{team}/task"],
  ["GET", "/v2/task/{task}/time_in_status"],
  ["GET", "/v2/team/{team}/view"],
  ["GET", "/v2/space/{space}/view"],
  ["GET", "/v2/folder/{folder}/view"],
  ["GET", "/v2/list/{list}/view"],
  ["GET", "/v2/view/{view}"],
  ["GET", "/v2/view/{view}/task"],
  ["GET", "/v2/list/{list}/field"],
  ["GET", "/v2/folder/{folder}/field"],
  ["GET", "/v2/space/{space}/field"],
  ["GET", "/v2/team/{team}/field"],
  ["GET", "/v2/space/{space}/tag"],
  ["GET", "/v2/task/{task}/member"],
  ["GET", "/v2/list/{list}/member"],
  ["GET", "/v2/task/{task}/comment"],
  ["GET", "/v2/list/{list}/comment"],
  ["GET", "/v2/view/{view}/comment"],
  ["GET", "/v2/comment/{comment}/reply"],
  ["GET", "/v2/team/{team}/time_entries"],
  ["GET", "/v2/team/{team}/time_entries/current"],
  ["GET", "/v2/team/{team}/time_entries/{entry}"],
  ["GET", "/v3/workspaces/{workspace}/docs"],
  ["GET", "/v3/workspaces/{workspace}/docs/{doc}"],
  ["GET", "/v3/workspaces/{workspace}/docs/{doc}/page_listing"],
  ["GET", "/v3/workspaces/{workspace}/docs/{doc}/pages"],
  ["GET", "/v3/workspaces/{workspace}/docs/{doc}/pages/{page}"],
  ["GET", "/v3/workspaces/{workspace}/chat/channels"],
  ["GET", "/v3/workspaces/{workspace}/chat/channels/{channel}"],
  ["GET", "/v3/workspaces/{workspace}/chat/channels/{channel}/members"],
  ["GET", "/v3/workspaces/{workspace}/chat/channels/{channel}/messages"],
  ["GET", "/v3/workspaces/{workspace}/chat/messages/{message}/replies"],
  ["GET", "/v3/workspaces/{workspace}/tasks/{task}/lists"],
  ["GET", "/v3/workspaces/{workspace}/tasks/{task}/tags"],
  ["GET", "/v2/team/{team}/custom_item"],
  ["GET", "/v2/team/{team}/taskTemplate"],
  ["GET", "/v2/team/{team}/goal"],
  ["GET", "/v2/goal/{goal}"],
  ["GET", "/v3/workspaces/{workspace}/chat/messages/{message}"],

  // Folders and Lists.
  ["POST", "/v2/space/{space}/folder"],
  ["PUT", "/v2/folder/{folder}"],
  ["POST", "/v2/folder/{folder}/list"],
  ["POST", "/v2/space/{space}/list"],
  ["PUT", "/v2/list/{list}"],

  // Tasks, the Lists they are in and their files.
  ["POST", "/v2/list/{list}/task"],
  ["POST", "/v2/list/{list}/taskTemplate/{template}"],
  ["PUT", "/v2/task/{task}"],
  ["PUT", "/v3/workspaces/{workspace}/tasks/{task}/home_list/{target}"],
  ["POST", "/v2/list/{list}/task/{task}"],
  ["DELETE", "/v2/list/{list}/task/{task}"],
  ["POST", "/v2/task/{task}/attachment"],
  ["POST", "/v2/task/{task}/field/{field}"],
  ["DELETE", "/v2/task/{task}/field/{field}"],

  // Tags, dependencies, links and checklists.
  ["POST", "/v2/space/{space}/tag"],
  ["POST", "/v2/task/{task}/tag/{tag}"],
  ["DELETE", "/v2/task/{task}/tag/{tag}"],
  ["POST", "/v2/task/{task}/dependency"],
  ["DELETE", "/v2/task/{task}/dependency"],
  ["POST", "/v2/task/{task}/link/{target}"],
  ["DELETE", "/v2/task/{task}/link/{target}"],
  ["POST", "/v2/task/{task}/checklist"],
  ["PUT", "/v2/checklist/{checklist}"],
  ["DELETE", "/v2/checklist/{checklist}"],
  ["POST", "/v2/checklist/{checklist}/checklist_item"],
  ["PUT", "/v2/checklist/{checklist}/checklist_item/{item}"],
  ["DELETE", "/v2/checklist/{checklist}/checklist_item/{item}"],

  // Comments.
  ["POST", "/v2/task/{task}/comment"],
  ["POST", "/v2/list/{list}/comment"],
  ["POST", "/v2/view/{view}/comment"],
  ["POST", "/v2/comment/{comment}/reply"],
  ["PUT", "/v2/comment/{comment}"],

  // Time entries.
  ["POST", "/v2/team/{team}/time_entries"],
  ["POST", "/v2/team/{team}/time_entries/start"],
  ["POST", "/v2/team/{team}/time_entries/stop"],
  ["PUT", "/v2/team/{team}/time_entries/{entry}"],
  ["DELETE", "/v2/team/{team}/time_entries/{entry}"],

  // Docs and chat (API v3).
  ["POST", "/v3/workspaces/{workspace}/docs"],
  ["POST", "/v3/workspaces/{workspace}/docs/{doc}/pages"],
  ["PUT", "/v3/workspaces/{workspace}/docs/{doc}/pages/{page}"],
  ["POST", "/v3/workspaces/{workspace}/chat/channels/direct_message"],
  ["POST", "/v3/workspaces/{workspace}/chat/channels/{channel}/messages"],
  ["POST", "/v3/workspaces/{workspace}/chat/messages/{message}/replies"],
  ["POST", "/v3/workspaces/{workspace}/chat/messages/{message}/reactions"],
  ["PATCH", "/v3/workspaces/{workspace}/chat/messages/{message}"],
];

export const CLICKUP_ROUTES: readonly ClickUpRoute[] = ROUTES.map(([method, template]) => ({
  method,
  template,
}));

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
