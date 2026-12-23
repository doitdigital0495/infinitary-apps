import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type TestInfo, test } from "@playwright/test";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { TASK_BROWSER_PAGE } from "../../src/shared/taskBrowser";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { closeSite, pageSays } from "./taskBrowser";

const SITE = `<!doctype html><title>Browser actions</title>
<style>body{font:20px sans-serif;padding:24px}button,input{font:inherit}#menu{display:none}#hover:hover+#menu{display:block}#source,#target{display:inline-block;padding:30px;border:2px solid;margin:20px}#pad{height:1800px}</style>
<h1>Browser actions</h1><button id="hover">Show menu</button><p id="menu">Menu opened</p>
<label>Name <input id="name"></label><label>City <input id="city"></label>
<button id="source">Drag item</button><button id="target">Drop here</button><p id="result">Not dropped</p>
<div id="pad"></div><button id="bottom">End of page</button>
<script>let down=false;source.onpointerdown=e=>{down=e.isTrusted};target.onpointerup=e=>{if(down&&e.isTrusted)result.textContent='Dropped with real input';down=false};if(location.search==='?native'){source.draggable=true;target.ondragover=e=>e.preventDefault();target.ondrop=e=>{e.preventDefault();if(e.isTrusted)result.textContent='Dropped with native drag'};}</script>`;

/**
 * A page shaped as an Angular bookkeeping site's booking form is: its open-item
 * picker opens from a box and an icon that only a click handler makes usable,
 * and its import controls are drawn as text. Around them stands what must get
 * no ref: an app root that listens for every click, wrappers of a real control,
 * a label of a visible field, hidden boxes and plain text.
 */
const PICKER = `<!doctype html><title>Kies een open post</title><button id="choose">Factuur 1001</button>
<script>choose.onclick=()=>{opener.postMessage({type:'select-op',data:'Factuur 1001'},'*');close()}</script>`;
const CLICKABLES = `<!doctype html><title>Factuurbetaling</title>
<style>body{font:18px sans-serif;padding:24px}.hand{cursor:pointer}.eb-icon-search::before{content:"\\e900"}.icon-bin{display:inline-block;width:16px;height:16px;background:#a33}.tile{cursor:pointer;border:1px solid;padding:8px;margin:8px 0}.off{visibility:hidden}</style>
<div id="app"><h1>Factuurbetaling</h1><p>Kies de post die bij deze betaling hoort.</p>
<div id="picker"><div>Selecteer een open post</div></div><span id="icon" class="eb-icon-search hand"></span>
<p>Gekozen: <b id="chosen">niets</b></p>
<div id="lines"><div id="manual">Handmatig invoeren</div><div id="book" class="hand"><span>Geselecteerde regels</span> <b>wegboeken</b></div>
<p><span id="undo" class="hand">Ongedaan maken</span> of <i id="bin" class="hand icon-bin" aria-hidden="true"></i></p></div>
<div class="hand" id="wrap"><button id="save">Opslaan</button></div>
<div class="tile" id="card"><h2>Bankregel</h2><p>Voorbeeld BV, 12,50 af</p></div>
<div class="tile"><p>Lees de uitleg</p><a href="#uitleg">Uitleg</a></div>
<label class="hand" for="note">Notitie</label><input id="note">
<label for="agree">Akkoord</label><input id="agree" type="checkbox" style="display:none">
<div class="hand off" id="hidden">Verborgen</div>
<p>Alleen tekst.</p><p id="log"></p></div>
<script>const say=(e,w)=>{log.textContent=w+(e.isTrusted?' met echte invoer':' nagebootst');e.stopPropagation()};
const pick=e=>{say(e,e.currentTarget.id);chosen.textContent='niets';window.open('/openposten','_blank','popup,width=600,height=400')};
picker.addEventListener('click',pick);icon.addEventListener('click',pick);
manual.addEventListener('click',e=>say(e,'manual'));
lines.addEventListener('click',e=>say(e,e.target.closest('.hand')?.id??'lines'));
card.addEventListener('click',e=>say(e,'card'));
wrap.addEventListener('click',()=>{});app.addEventListener('click',()=>{});
addEventListener('message',e=>{if(e.data.type==='select-op')chosen.textContent=e.data.data});</script>`;

type Act = (method: keyof CrewmateBrowser, input?: unknown) => Promise<{ text: string }>;
type Bench = { app: ElectronApplication; url: string; evidence: string; call: Act };

/**
 * The real core delegate and Electron host inside the hermetic launcher, not a
 * stand-in. The small bundle is test-only and gives the test no new production
 * IPC or model tool.
 */
async function withActions(
  pages: Record<string, string>,
  info: TestInfo,
  use: (bench: Bench) => Promise<void>,
): Promise<void> {
  const dir = scratchDir("infinitary-browser-actions-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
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
  const server = createServer((req, res) =>
    res
      .setHeader("content-type", "text/html; charset=utf-8")
      .end(pages[new URL(req.url ?? "/", "http://site").pathname] ?? ""),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no site address");
  const url = `http://127.0.0.1:${address.port}/`;
  const launched = await launchApp();
  const transcript: string[] = [];
  const evidence = process.env.FM_ACTION_EVIDENCE ?? info.outputPath("pictures");
  try {
    await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }).__actionProbe =
          new TaskBrowsers({
            host: createTaskBrowserHost(),
            evidenceDir: () => input.evidence,
          });
      },
      { bundle, evidence: resolve(evidence) },
    );
    const call: Act = async (method, input = {}) => {
      const result = await launched.app.evaluate(
        async (_electron, args) => {
          const probe = (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers })
            .__actionProbe;
          const driver = probe.forTask("actions");
          const invoke = driver[args.method] as (input: unknown) => Promise<{ text: string }>;
          return invoke(args.input);
        },
        { method, input },
      );
      transcript.push(`${method} ${JSON.stringify(input)}\n${result.text}`);
      return result as { text: string };
    };
    await use({ app: launched.app, url, evidence, call });
  } finally {
    writeFileSync(info.outputPath("actions-transcript.txt"), transcript.join("\n\n"));
    if (process.env.FM_ACTION_EVIDENCE)
      writeFileSync(join(evidence, "after-transcript.txt"), transcript.join("\n\n"));
    await launched.app.evaluate(() =>
      (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }).__actionProbe.closeAll(),
    );
    await launched.close();
    await closeSite(server);
  }
}

test("guarded browser actions use real input and photograph one element", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  await withActions({ "/": SITE }, info, async ({ app, url, evidence, call }) => {
    let outline = (await call("navigate", { url })).text;
    const ref = (name: string) => {
      const found = outline
        .split("\n")
        .find((line) => line.includes(`"${name}"`))
        ?.match(/\[(g\d+:e\d+)\]/)?.[1];
      if (!found) throw new Error(`No ref for ${name}: ${outline}`);
      return found;
    };
    await call("capture", { name: "actions-initial" });
    await call("act", { action: "hover", ref: ref("Show menu") });
    expect(await pageSays(app, url, "menu")).toBe("Menu opened");
    outline = (await call("inspect")).text;
    expect(outline).toContain("Menu opened");
    await call("capture", { name: "hover-after" });
    await call("act", {
      action: "fill",
      fields: [
        { ref: ref("Name"), text: "Ada" },
        { ref: ref("City"), text: "Paris" },
      ],
    });
    expect(await pageSays(app, url, "name", "value")).toBe("Ada");
    expect(await pageSays(app, url, "city", "value")).toBe("Paris");
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(app, url, "result")).toBe("Dropped with real input");
    await call("capture", { name: "actions-after" });
    const picture = await call("capture", { name: "element-after", ref: ref("Drop here") });
    expect(picture.text).toContain("Saved");
    const png = readFileSync(join(evidence, "element-after.png"));
    // PNG dimensions demonstrate a crop, not the page-sized photograph.
    expect(png.readUInt32BE(16)).toBeGreaterThan(0);
    expect(png.readUInt32BE(16)).toBeLessThan(TASK_BROWSER_PAGE.width);
    const bottom = (await call("act", { action: "scroll", direction: "bottom" })).text;
    expect(bottom).toContain("End of page");
    expect(bottom).not.toContain('button "Show menu"');
    await call("capture", { name: "bottom-after" });
    const top = (await call("act", { action: "scroll", direction: "top" })).text;
    expect(top).toContain('button "Show menu"');
    expect(top).not.toContain('button "End of page"');
    await call("capture", { name: "top-after" });
    outline = (await call("navigate", { url: `${url}?native` })).text;
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(app, url, "result")).toBe("Dropped with native drag");
    const stale = ref("Name");
    outline = (await call("navigate", { url: `${url}?new-page` })).text;
    expect(
      (
        await call("act", {
          action: "fill",
          fields: [
            { ref: ref("City"), text: "Changed" },
            { ref: stale, text: "wrong" },
          ],
        })
      ).text,
    ).toContain("ref");
    expect(await pageSays(app, url, "city", "value")).toBe("");
    await call("close");
  });
});

test("clicks boxes and icons that only a click handler or a pointer cursor makes usable", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  await withActions({ "/": CLICKABLES, "/openposten": PICKER }, info, async (bench) => {
    const { app, url, call } = bench;
    const opened = (await call("navigate", { url })).text;
    await call("capture", { name: "clickables" });
    const lines = opened.slice(opened.indexOf('heading "Factuurbetaling"')).split("\n");
    const ref = (words: string) => {
      const found = lines.find((line) => line.includes(words))?.match(/\[(g\d+:e\d+)\]/)?.[1];
      if (!found) throw new Error(`No ref for ${words}: ${opened}`);
      return found;
    };
    // Each control once, and nothing else: no root, wrapper, label, hidden box or plain text.
    expect(lines.map((line) => line.replace(/\[g\d+:e\d+\]/, "[ref]"))).toEqual([
      'heading "Factuurbetaling" (level 1)',
      'text "Kies de post die bij deze betaling hoort."',
      'clickable "Selecteer een open post" [ref]',
      "clickable [ref] (class: eb-icon-search hand)",
      'text "Gekozen:"',
      'text "niets"',
      'clickable "Handmatig invoeren" [ref]',
      'clickable "Geselecteerde regels wegboeken" [ref]',
      'clickable "Ongedaan maken" [ref]',
      'text "of"',
      "clickable [ref] (class: hand icon-bin)",
      'button "Opslaan" [ref]',
      "clickable [ref]",
      '  heading "Bankregel" (level 2)',
      '  text "Voorbeeld BV, 12,50 af"',
      'text "Lees de uitleg"',
      'link "Uitleg" [ref] → /#uitleg',
      'textbox "Notitie" [ref]',
      'clickable "Akkoord" [ref]',
      'text "Alleen tekst."',
    ]);

    // The box opens the picker, whose choice comes back to the form.
    for (const [control, id] of [
      ["Selecteer een open post", "picker"],
      ["eb-icon-search", "icon"],
    ] as const) {
      const picker = (await call("act", { action: "click", ref: ref(control) })).text;
      const choose = /button "Factuur 1001" \[(g\d+:e\d+)\]/.exec(picker)?.[1];
      expect(choose, picker).toBeDefined();
      await call("act", { action: "click", ref: choose });
      await expect.poll(async () => (await call("inspect")).text).toContain('text "Factuur 1001"');
      expect(await pageSays(app, url, "log")).toBe(`${id} met echte invoer`);
    }
    for (const [control, id] of [
      ["Handmatig invoeren", "manual"],
      ["Geselecteerde regels wegboeken", "book"],
      // Neither of these is in the accessibility tree.
      ["Ongedaan maken", "undo"],
      ["icon-bin", "bin"],
    ] as const) {
      await call("act", { action: "click", ref: ref(control) });
      expect(await pageSays(app, url, "log")).toBe(`${id} met echte invoer`);
    }
    await call("capture", { name: "clickables-after" });
    await call("close");
  });
});
