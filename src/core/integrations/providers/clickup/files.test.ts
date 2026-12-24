import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMMENT,
  comment,
  LIST,
  Reply,
  SAM,
  TASK,
  task,
} from "../../../../../tests/helpers/clickupStandIn";
import {
  type ConnectedClickUp,
  connectedClickUp,
} from "../../../../../tests/helpers/connectedClickUp";
import { CLICKUP_FILE_MAX } from "./action";
import { clickUpFile, isClickUpFileHost } from "./clickupCall";

/**
 * The accepted plan's two file actions, with its security: the token goes to
 * no address but the API's, an address in a task is anyone's words, and a
 * file that leaves is the one the person said yes to.
 */

const FILE = Buffer.from("%PDF-1.4 the plan");
/** sha256 of `%PDF-1.4 the plan`, as sha256sum prints it. */
const FILE_SHA = "371eafd1477d4c0ca79840d00516eecd672db3469a0efd423e4d11602c7c878a";

let clickup: ConnectedClickUp;
let asked: { taskId: string; path: string; most: number }[];
let local: () => Promise<{ name: string; path: string; bytes: Buffer; sha256: string }>;
beforeEach(async () => {
  asked = [];
  local = async () => ({ name: "plan.pdf", path: "/work/plan.pdf", bytes: FILE, sha256: FILE_SHA });
  clickup = await connectedClickUp({
    localFile: (taskId, path, most) => {
      asked.push({ taskId, path, most });
      return local();
    },
  });
});
afterEach(() => clickup.close());

const attach = (over: Record<string, unknown> = {}) => ({
  task_id: TASK,
  list_id: LIST,
  path: "/work/plan.pdf",
  sha256: FILE_SHA,
  ...over,
});
const uploads = () => clickup.seen.filter((one) => one.method === "POST");

describe("attaching a file to a ClickUp task", () => {
  it("reads it where the task runs and sends it under the name asked for", async () => {
    clickup.answers[`POST /v2/task/${TASK}/attachment`] = {
      id: "a-9.pdf",
      title: "Plan 2026.pdf",
      date: 1797700000123,
    };
    const answer = await clickup.ask("attach_file_to_task", attach({ name: "Plan 2026.pdf" }));
    expect(asked).toEqual([{ taskId: "task-1", path: "/work/plan.pdf", most: 25 * 1024 * 1024 }]);
    expect(uploads()).toMatchObject([
      { file: { field: "attachment", name: "Plan 2026.pdf", text: "%PDF-1.4 the plan" } },
    ]);
    expect(answer.facts).toMatchObject({
      task_id: TASK,
      attachment: { id: "a-9.pdf", name: "Plan 2026.pdf", date: "1797700000123" },
    });
  });

  it.each([
    "/work/.env",
    "/work/server.pem",
    "/home/sam/.ssh/config",
    "/home/sam/.aws/credentials",
    "/work/id_ed25519",
    "C:\\Users\\sam\\.ssh\\known_hosts",
    "/proc/self/environ",
  ])("never sends %s, which may hold a key or a sign-in", async (path) => {
    const answer = await clickup.ask("attach_file_to_task", attach({ path }));
    expect(answer.refused).toBe("invalid");
    expect(answer.text).toContain("may hold a key or a sign-in");
    expect(asked).toEqual([]);
    expect(clickup.seen).toEqual([]);
  });

  it.each([
    ["id_rsa", "/work/keys/id_rsa"],
    ["credentials", "/home/sam/.aws/credentials"],
    ["config", "/home/sam/.ssh/config"],
  ])("refuses a private file behind an ordinary name: %s", async (name, path) => {
    // The path given was a link: the reader answers where it leads.
    local = async () => ({ name, path, bytes: FILE, sha256: FILE_SHA });
    const answer = await clickup.ask("attach_file_to_task", attach());
    expect(answer.text).toContain("may hold a key or a sign-in");
    expect(uploads()).toEqual([]);
  });

  it("refuses a file that is not the one approved, a path that is not whole and one that cannot be read", async () => {
    const other = await clickup.ask("attach_file_to_task", attach({ sha256: "0".repeat(64) }));
    expect(other.text).toContain("changed or is another file");
    const relative = await clickup.ask("attach_file_to_task", attach({ path: "plan.pdf" }));
    expect(relative.refused).toBe("invalid");
    local = async () => {
      throw new Error("/work/plan.pdf does not exist.");
    };
    const missing = await clickup.ask("attach_file_to_task", attach());
    expect(missing.text).toContain("/work/plan.pdf does not exist.");
    expect(uploads()).toEqual([]);
  });

  it("is a crewmate's alone: nobody else has a computer the path is on", async () => {
    const answer = await clickup.ask("attach_file_to_task", attach(), { kind: "firstmate" });
    expect(answer.refused).toBeTruthy();
    expect(answer.text).toContain("Only a task's crewmate");
    expect(asked).toEqual([]);
    expect(uploads()).toEqual([]);
  });
});

describe("saving a file of a ClickUp task", () => {
  const withFile = (file: Record<string, unknown>) => {
    clickup.answers[`GET /v2/task/${TASK}`] = task(TASK, {
      attachments: [
        { id: "a-1.pdf", title: "a.pdf", url: `${clickup.url}/files/a-1.pdf`, ...file },
      ],
    });
  };

  it("saves it into the calling task's hand-over folder, asking for it without the token", async () => {
    withFile({});
    clickup.answers["GET /files/a-1.pdf"] = new Reply(200, Buffer.from("pdf"));
    const answer = await clickup.ask("save_task_attachment", {
      task_id: TASK,
      attachment_id: "a-1.pdf",
    });
    expect(clickup.saved).toEqual([{ taskId: "task-1", name: "a.pdf", text: "pdf" }]);
    expect(answer.text).toContain("/hand-over/a.pdf");
    const fetched = clickup.seen.find((one) => one.line === "GET /files/a-1.pdf");
    expect(fetched).toBeDefined();
    expect(fetched?.auth).toBeUndefined();
  });

  it("finds one inside a comment, by that comment's id", async () => {
    clickup.answers[`GET /v2/task/${TASK}/comment`] = {
      comments: [
        comment(COMMENT, SAM, {
          comment: [
            { text: "See " },
            {
              type: "attachment",
              attachment: { id: "c-1.png", title: "shot.png", url: `${clickup.url}/files/c-1.png` },
            },
          ],
        }),
      ],
    };
    clickup.answers["GET /files/c-1.png"] = new Reply(200, Buffer.from("png"));
    await clickup.ask("save_task_attachment", {
      task_id: TASK,
      attachment_id: "c-1.png",
      comment_id: COMMENT,
    });
    expect(clickup.saved).toEqual([{ taskId: "task-1", name: "shot.png", text: "png" }]);
  });

  it("refuses an id the task does not have, a file over 25 MB, and an address that is not ClickUp's", async () => {
    withFile({ size: 25 * 1024 * 1024 + 1 });
    const save = { task_id: TASK, attachment_id: "a-1.pdf" };
    expect(
      (await clickup.ask("save_task_attachment", { ...save, attachment_id: "b" })).text,
    ).toContain("has no file b");
    expect((await clickup.ask("save_task_attachment", save)).text).toContain("over the 25 MB");
    withFile({ url: "https://files.example.com/a-1.pdf" });
    expect((await clickup.ask("save_task_attachment", save)).text).toContain(
      "not at ClickUp's own attachment address",
    );
    expect(clickup.seen.some((one) => one.line.startsWith("GET /files/"))).toBe(false);
    expect(clickup.saved).toEqual([]);
  });

  it("knows ClickUp's own attachment addresses from the ones that only look like them", () => {
    for (const host of [
      "t42.p.clickup-attachments.com",
      "t42.g.eu.clickup-attachments.com",
      "attachments.clickup.com",
      "attachments2.clickup.com",
    ])
      expect(isClickUpFileHost(host), host).toBe(true);
    for (const host of [
      "clickup-attachments.com.example.com",
      "evilclickup-attachments.com",
      "attachments.clickup.com.example.com",
      "app.clickup.com",
      "api.clickup.com",
    ])
      expect(isClickUpFileHost(host), host).toBe(false);
  });

  /** A place that answers for ClickUp's attachment address, one answer per address. */
  const fetching = (answers: Record<string, Response>) => {
    const went: string[] = [];
    const get = (url: string) =>
      clickUpFile(url, {
        allowLoopback: false,
        fetch: (async (at: string) => {
          went.push(at);
          return answers[at];
        }) as unknown as typeof fetch,
      });
    return { get, went };
  };
  const AT = "https://t42.p.clickup-attachments.com/a.pdf";

  it.each([
    "http://t42.p.clickup-attachments.com/a.pdf",
    "https://t42.p.clickup-attachments.com:8443/a.pdf",
    "https://sam@t42.p.clickup-attachments.com/a.pdf",
    "https://127.0.0.1/a.pdf",
    "http://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "a.pdf",
  ])("never asks %s", async (url) => {
    const { get, went } = fetching({});
    await expect(get(url)).rejects.toThrow("not at ClickUp's own attachment address");
    expect(went).toEqual([]);
  });

  it("follows a redirect within ClickUp and none that leaves it", async () => {
    const to = (location: string) => new Response(null, { status: 302, headers: { location } });
    const inside = fetching({
      [AT]: to("/b.pdf"),
      "https://t42.p.clickup-attachments.com/b.pdf": new Response("pdf"),
    });
    expect((await inside.get(AT)).bytes.toString()).toBe("pdf");
    const outside = fetching({ [AT]: to("http://169.254.169.254/latest") });
    await expect(outside.get(AT)).rejects.toThrow("not at ClickUp's own attachment address");
    expect(outside.went).toEqual([AT]);
  });

  it("stops a file that turns out larger than ClickUp said", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const { get } = fetching({ [AT]: new Response(endless) });
    await expect(get(AT)).rejects.toThrow("over the 25 MB");
    expect(sent).toBeLessThan(CLICKUP_FILE_MAX + 4 * 1024 * 1024);
  });
});
