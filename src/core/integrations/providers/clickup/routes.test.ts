import { describe, expect, it } from "vitest";
import { CLICKUP_ROUTES, matchClickUpRoute } from "./routes";

/**
 * INA-236: the captain asked for one broker that sends only to an allow-list of
 * ClickUp v2 and v3 routes and has no route that deletes a task, List, comment or Doc.
 */
describe("ClickUp route allow-list", () => {
  it("matches a read and names its ids", () => {
    const found = matchClickUpRoute("GET", "/v2/list/901/task");
    expect(found?.route.effect).toBe("reads");
    expect(found?.params).toEqual({ list: "901" });
  });

  it("matches a v3 route and reads the workspace out of it", () => {
    const found = matchClickUpRoute("PUT", "/v3/workspaces/42/tasks/abc/home_list/777");
    expect(found?.route.place).toBe("move");
    expect(found?.params).toMatchObject({ workspace: "42", task: "abc", target: "777" });
  });

  it("has no route that deletes a task, List, comment or Doc", () => {
    const deletes = CLICKUP_ROUTES.filter((route) => route.method === "DELETE").map(
      (route) => route.template,
    );
    expect(deletes.every((template) => /\/(field|tag)\//.test(template))).toBe(true);
    for (const path of [
      "/v2/task/abc",
      "/v2/list/901",
      "/v2/comment/55",
      "/v3/workspaces/42/docs/9",
      "/v3/workspaces/42/docs/9/pages/1",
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
    ])
      expect(matchClickUpRoute("GET", path)).toBeUndefined();
  });
});
