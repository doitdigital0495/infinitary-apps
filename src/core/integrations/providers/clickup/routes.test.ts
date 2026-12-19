import { describe, expect, it } from "vitest";
import { clickupScope } from "./actions";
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

  it("keys a lasting yes to one place: a List, a task's List, a message, a Doc, a channel or a workspace's time entries", () => {
    const reply = (message: string) =>
      clickupScope({
        method: "POST",
        path: `/v3/workspaces/42/chat/messages/${message}/replies`,
        body: { content: "hi" },
      });
    expect(reply("m1").key).not.toBe(reply("m2").key);
    expect(reply("m1").words).toContain("m1");
    expect(reply("m1").words).not.toContain("undefined");
    const page = clickupScope({ method: "POST", path: "/v3/workspaces/42/docs/d1/pages" });
    const other = clickupScope({ method: "POST", path: "/v3/workspaces/42/docs/d2/pages" });
    const time = clickupScope({ method: "POST", path: "/v2/team/42/time_entries" });
    expect(new Set([page.key, other.key, time.key]).size).toBe(3);
    expect(page.words).toContain("d1");
    const channel = (id: string) =>
      clickupScope({
        method: "POST",
        path: `/v3/workspaces/42/chat/channels/${id}/messages`,
        body: { content: "hi" },
      });
    expect(channel("c1").key).not.toBe(channel("c2").key);
    expect(channel("c1").words).toContain("c1");
    const list = (id: string) => clickupScope({ method: "POST", path: `/v2/list/${id}/task` });
    expect(list("901").key).not.toBe(list("902").key);
    const onTask = clickupScope({ method: "PUT", path: "/v2/task/abc", list_id: "901" });
    expect(onTask).toEqual(list("901"));
  });
});
