import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLICKUP_BROKER, clickUpSecretBroker, isAllowedClickUpBaseUrl } from "./broker";

/**
 * INA-236: the token reaches only api.clickup.com, as the whole Authorization
 * header, and a redirect never carries it elsewhere.
 */
describe("clickup-api Secrets broker", () => {
  const seen: { method: string; url: string; auth?: string; body: string }[] = [];
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";

  beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        auth: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (req.url?.startsWith("/api/v2/team/1/space")) {
        res.writeHead(302, { Location: `${baseUrl}/api/v2/user` });
        res.end();
        return;
      }
      if (req.url === "/api/v2/team") {
        res.writeHead(429, { "X-RateLimit-Reset": String(1_700_000_030) });
        res.end("{}");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  const run = async (
    input: Record<string, unknown>,
    options: { allowLoopbackBaseUrl?: boolean; baseUrl?: string } = {},
  ) => {
    const broker = clickUpSecretBroker({
      baseUrl: options.baseUrl ?? baseUrl,
      allowLoopbackBaseUrl: options.allowLoopbackBaseUrl ?? true,
      now: () => 1_700_000_000_000,
    });
    const prepared = await broker.prepare(input as never);
    if (!prepared) return undefined;
    return prepared.run({ key: Buffer.from("pk_test_token") } as never);
  };

  it("declares sign-in use under its name", () => {
    const broker = clickUpSecretBroker({ now: () => 0 });
    expect(broker.id).toBe(CLICKUP_BROKER);
    expect(broker.signIn).toBe(true);
  });

  it("pins production to api.clickup.com and allows loopback only when composed to", () => {
    expect(isAllowedClickUpBaseUrl("https://api.clickup.com")).toBe(true);
    expect(isAllowedClickUpBaseUrl("https://api.clickup.com.evil.example")).toBe(false);
    expect(isAllowedClickUpBaseUrl("http://api.clickup.com")).toBe(false);
    expect(isAllowedClickUpBaseUrl("http://127.0.0.1:9")).toBe(false);
    expect(isAllowedClickUpBaseUrl("http://127.0.0.1:9", true)).toBe(true);
  });

  it("sends the bare token as Authorization and the body as JSON", async () => {
    seen.length = 0;
    const answer = (await run({
      keyRef: "k",
      method: "POST",
      path: "/v2/list/9/task",
      body: { name: "A" },
    })) as { status: number };
    expect(answer.status).toBe(200);
    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "/api/v2/list/9/task",
      auth: "pk_test_token",
      body: JSON.stringify({ name: "A" }),
    });
  });

  const file = {
    name: "plan 1.txt",
    type: "text/plain",
    base64: Buffer.from("the plan").toString("base64"),
  };

  it("sends a file as the form field ClickUp reads it from, with the token", async () => {
    seen.length = 0;
    await run({ keyRef: "k", method: "POST", path: "/v2/task/abc/attachment", file });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "/api/v2/task/abc/attachment",
      auth: "pk_test_token",
    });
    expect(seen[0]?.body).toContain(
      'Content-Disposition: form-data; name="attachment"; filename="plan 1.txt"',
    );
    expect(seen[0]?.body).toContain("the plan");
  });

  it("takes a file on the attachment route alone, and nothing else there", async () => {
    seen.length = 0;
    const attach = { keyRef: "k", method: "POST", path: "/v2/task/abc/attachment" };
    expect(await run({ ...attach, path: "/v2/task/abc/comment", file })).toBeUndefined();
    expect(await run({ ...attach })).toBeUndefined();
    expect(await run({ ...attach, body: { a: 1 } })).toBeUndefined();
    expect(await run({ ...attach, body: { a: 1 }, file })).toBeUndefined();
    expect(await run({ ...attach, file: { ...file, name: "" } })).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it("names the file a use sends by its contents, so another file is another use", async () => {
    const broker = clickUpSecretBroker({ now: () => 0 });
    const digest = async (words: string) => {
      const base64 = Buffer.from(words).toString("base64");
      const prepared = await broker.prepare({
        keyRef: "k",
        method: "POST",
        path: "/v2/task/abc/attachment",
        file: { ...file, base64 },
      });
      return prepared?.facts.inputDigest;
    };
    expect(await digest("the plan")).toBeDefined();
    expect(await digest("the plan")).not.toBe(await digest("another plan"));
  });

  it("refuses a route off the allow-list without calling out", async () => {
    seen.length = 0;
    expect(await run({ keyRef: "k", method: "DELETE", path: "/v2/task/abc" })).toBeUndefined();
    expect(await run({ keyRef: "k", method: "GET", path: "/v2/team/1/webhook" })).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it("refuses a tag segment the URL parser would collapse into the delete-task route", async () => {
    seen.length = 0;
    for (const tag of [".%2e", "%2e.", ".%2E", "..", "%2e%2e"])
      expect(
        await run({ keyRef: "k", method: "DELETE", path: `/v2/task/abc/tag/${tag}` }),
      ).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it("sends a tag with an accent or a symbol encoded, to the same route", async () => {
    seen.length = 0;
    for (const tag of ["café", "a<b"])
      await run({ keyRef: "k", method: "DELETE", path: `/v2/task/abc/tag/${tag}` });
    expect(seen.map((request) => request.url)).toEqual([
      "/api/v2/task/abc/tag/caf%C3%A9",
      "/api/v2/task/abc/tag/a%3Cb",
    ]);
  });

  it("refuses a redirect, so the token goes nowhere else", async () => {
    seen.length = 0;
    await expect(run({ keyRef: "k", method: "GET", path: "/v2/team/1/space" })).rejects.toThrow();
    expect(seen.map((request) => request.url)).toEqual(["/api/v2/team/1/space"]);
  });

  it("reads the rate-limit reset as a wait of the seconds left", async () => {
    const answer = (await run({ keyRef: "k", method: "GET", path: "/v2/team" })) as {
      status: number;
      retryAfterMs?: number;
    };
    expect(answer).toMatchObject({ status: 429, ok: false, retryAfterMs: 30_000 });
  });

  it("refuses a base URL that production does not allow", () => {
    expect(() => clickUpSecretBroker({ baseUrl, now: () => 0 })).toThrow();
  });
});
