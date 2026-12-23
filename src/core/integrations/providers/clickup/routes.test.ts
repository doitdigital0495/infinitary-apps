import { describe, expect, it } from "vitest";
import { CLICKUP_ROUTES, matchClickUpRoute } from "./routes";

/**
 * The person asked for one broker that sends only to an allow-list of ClickUp v2 and v3
 * routes, and for tasks to be archived: no route deletes a task, List, folder, comment or Doc.
 */
describe("ClickUp route allow-list", () => {
  it("matches a read and names its ids", () => {
    const found = matchClickUpRoute("GET", "/v2/list/901/task");
    expect(found?.route.template).toBe("/v2/list/{list}/task");
    expect(found?.params).toEqual({ list: "901" });
  });

  it("matches a v3 route and reads the workspace out of it", () => {
    const found = matchClickUpRoute("PUT", "/v3/workspaces/42/tasks/abc/home_list/777");
    expect(found?.route.template).toBe(
      "/v3/workspaces/{workspace}/tasks/{task}/home_list/{target}",
    );
    expect(found?.params).toMatchObject({ workspace: "42", task: "abc", target: "777" });
  });

  it("has no route that deletes a task, List, folder, comment or Doc", () => {
    // Each empties, unlinks or takes something off a task, or is a checklist or a time entry.
    expect(
      CLICKUP_ROUTES.filter((route) => route.method === "DELETE").map((route) => route.template),
    ).toEqual([
      "/v2/list/{list}/task/{task}",
      "/v2/task/{task}/field/{field}",
      "/v2/task/{task}/tag/{tag}",
      "/v2/task/{task}/dependency",
      "/v2/task/{task}/link/{target}",
      "/v2/checklist/{checklist}",
      "/v2/checklist/{checklist}/checklist_item/{item}",
      "/v2/team/{team}/time_entries/{entry}",
    ]);
    for (const path of [
      "/v2/task/abc",
      "/v2/list/901",
      "/v2/folder/70",
      "/v2/space/60",
      "/v2/space/60/tag/Launch",
      "/v2/view/3c-1",
      "/v2/goal/g-1",
      "/v2/comment/55",
      "/v3/workspaces/42/docs/9",
      "/v3/workspaces/42/docs/9/pages/1",
      "/v3/workspaces/42/chat/messages/8",
      "/v3/workspaces/42/chat/channels/4",
    ])
      expect(matchClickUpRoute("DELETE", path)).toBeUndefined();
  });

  it("refuses paths that escape the allow-list", () => {
    for (const path of [
      "/v2/list/901/../../team",
      "/v2/list//task",
      "/v2/list/9%2f01/task",
      "/v2/list/901/task?x=1",
      "/v2/list/901/task#a",
      "/v2/list/90 1/task",
      "/v2/team/1/webhook",
      "/v2/task/abc/tag/.%2e",
      "/v2/task/abc/tag/%2e.",
      "/v2/task/abc/tag/.%2E",
      "/v2/task/abc/tag/..",
      "/v2/task/abc/tag/%2e",
    ])
      expect(matchClickUpRoute(path.includes("/tag/") ? "DELETE" : "GET", path)).toBeUndefined();
  });

  it("still matches a tag with a dot inside its name", () => {
    expect(matchClickUpRoute("DELETE", "/v2/task/abc/tag/v1.2")?.params.tag).toBe("v1.2");
  });
});
