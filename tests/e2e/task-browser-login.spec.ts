import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import type { WebLogins } from "../../src/core/browser/webLogins";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { closeSite } from "./taskBrowser";

/**
 * A kept website login typed by a crewmate's browser (docs/task-browser.md,
 * "A kept login"; the captain's ask: the e-Boekhouden sign-in form sits in a
 * frame of the site, and the crewmate never reads the values): the page's
 * own script reports each field's value to the journey's server, which is
 * the only place the values are read back, and the crewmate's answers, its
 * outline and its capture are read for them.
 */

const USERNAME = "crew-user@bookkeeper.example";
const PASSWORD = "Tr0ub4dor&3-horse";

// biome-ignore lint/plugin/e2e-frame-door: the site's own frame is this journey's subject, read by the crewmate's browser, never by the spec.
const SHELL = `<!doctype html><title>Sign in</title>
<style>body{font:18px sans-serif;padding:20px}iframe{width:520px;height:260px;border:2px solid #888}</style>
<h1>Sign in</h1><h2 id="echo">Nobody yet</h2><iframe title="Sign-in form" src="/login"></iframe>`;

/** The form in the frame: it tells the server what each field holds and whether a person's input put it there. */
const LOGIN = `<!doctype html><title>Form</title>
<style>body{font:18px sans-serif;margin:12px}input,button{font:inherit;display:block;margin:6px 0}</style>
<form id="f"><label>Username <input id="u" name="u" autocomplete="off"></label>
<label>Password <input id="p" name="p" type="password" autocomplete="off"></label>
<button>Log in</button></form>
<script>
const tell = (id, e) => { console.log('typed ' + document.getElementById(id).value);
  parent.document.getElementById('echo').textContent = 'Hello ' + document.getElementById(id).value;
  return fetch('/seen', { method: 'POST', body: JSON.stringify({
  id, value: document.getElementById(id).value, trusted: e.isTrusted, type: e.inputType }) }); };
for (const id of ['u', 'p']) document.getElementById(id).addEventListener('input', (e) => tell(id, e));
document.getElementById('f').addEventListener('submit', (e) => {
  e.preventDefault();
  fetch('/submitted', { method: 'POST' });
});
</script>`;

test("a crewmate types a kept login into a frame's form without ever reading it", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  const dir = scratchDir("infinitary-browser-login-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers';
export { createTaskBrowserHost } from './src/main/host/taskBrowser';
export { WebLogins } from './src/core/browser/webLogins';
export { WebSignIns } from './src/core/browser/webSignIns';
export { integrationKeys } from './tests/helpers/integrationKeys';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const seen: { id: string; value: string; trusted: boolean }[] = [];
  let submitted = 0;
  const site = createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (req.url === "/seen") seen.push(JSON.parse(body));
        if (req.url === "/submitted") submitted += 1;
        res.end("ok");
      });
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end(req.url?.startsWith("/login") ? LOGIN : SHELL);
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const address = site.address();
  if (!address || typeof address === "string") throw new Error("no site address");
  const kept = `127.0.0.1:${address.port}`;
  const launched = await launchApp();
  const transcript: string[] = [];
  try {
    const keptOk = await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost, WebLogins, WebSignIns, integrationKeys } =
          require(input.bundle);
        const secrets = integrationKeys();
        const signIns = new WebSignIns(input.dir, () => Date.now());
        const logins: WebLogins = new WebLogins(secrets.keys, signIns);
        const g = globalThis as typeof globalThis & { __loginProbe: TaskBrowsers };
        g.__loginProbe = new TaskBrowsers({
          host: createTaskBrowserHost(),
          evidenceDir: () => input.dir,
          signIns,
          logins,
        });
        const result = await logins.add({
          site: input.site,
          username: input.username,
          password: input.password,
          automatic: true,
        });
        return result.ok;
      },
      { bundle, dir, site: kept, username: USERNAME, password: PASSWORD },
    );
    expect(keptOk).toBe(true);
    const call = async (method: keyof CrewmateBrowser, input: unknown = {}) => {
      const result = await launched.app.evaluate(
        async (_electron, args) => {
          const probe = (globalThis as typeof globalThis & { __loginProbe: TaskBrowsers })
            .__loginProbe;
          const invoke = probe.forTask("login")[args.method] as (
            input: unknown,
          ) => Promise<{ text: string; image?: unknown }>;
          return invoke(args.input);
        },
        { method, input },
      );
      transcript.push(`${method} ${JSON.stringify(input)}\n${result.text}`);
      return result as { text: string; image?: unknown };
    };
    await call("navigate", { url: `http://${kept}/` });
    let outline = "";
    await expect
      .poll(async () => {
        outline = (await call("inspect")).text;
        return outline;
      })
      .toContain('textbox "Password"');
    const typed = await call("act", { action: "signin" });
    expect(typed.text).toContain("without sending the form");
    // The values reached the frame's two fields as a person's input, in order, and nothing was sent.
    await expect.poll(() => seen.some((one) => one.id === "p")).toBe(true);
    expect(seen.at(-1)).toEqual({ id: "p", value: PASSWORD, trusted: true, type: "insertText" });
    expect(seen.find((one) => one.id === "u")?.value).toBe(USERNAME);
    expect(submitted).toBe(0);
    // The crewmate reads the fields as hidden and cannot take a picture of them.
    const after = (await call("inspect")).text;
    expect(after).toMatch(/textbox "Username" \[g\d+:e\d+\] \(value hidden\)/);
    expect(after).toMatch(/textbox "Password" \[g\d+:e\d+\] \(value hidden\)/);
    // The page echoed both values in its own heading and its console, and neither reaches the crewmate.
    expect(after).toContain("[kept login]");
    const logged = await call("inspect", { show: "console" });
    // The whole answer, not only its words: the shell also prints the title and the page facts. A signed-in browser keeps console counts only, so the row scrub is proved in outline.test.ts.
    expect(JSON.stringify(logged)).not.toContain(USERNAME);
    expect(JSON.stringify(logged)).not.toContain(PASSWORD);
    const picture = await call("capture", {});
    expect(picture.image).toBeUndefined();
    // Another site gets nothing: the same server under another name holds no kept login.
    await call("navigate", { url: `http://localhost:${address.port}/` });
    const other = await call("act", { action: "signin" });
    expect(other.text).toMatch(/kept no login|only into the site/);
    expect(seen.filter((one) => one.id === "p")).toHaveLength(1);
    const all = transcript.join("\n");
    expect(all).not.toContain(USERNAME);
    expect(all).not.toContain(PASSWORD);
    await call("close");
  } finally {
    writeFileSync(info.outputPath("login-transcript.txt"), transcript.join("\n\n"));
    if (process.env.FM_LOGIN_EVIDENCE)
      writeFileSync(
        join(process.env.FM_LOGIN_EVIDENCE, "login-transcript.txt"),
        transcript.join("\n\n"),
      );
    await launched.app.evaluate(() =>
      (globalThis as typeof globalThis & { __loginProbe: TaskBrowsers }).__loginProbe.closeAll(),
    );
    await launched.close();
    await closeSite(site);
  }
});
