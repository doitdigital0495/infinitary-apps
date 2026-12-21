import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ConnectionGuardHandle, startConnectionGuard } from "@core/browser/connectionGuard";
import { TaskBrowsers } from "@core/browser/taskBrowsers";
import type { HostBrowserOpen, HostBrowserPage } from "@core/host";
import { readPicture } from "@core/pictureFormat";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, createChromeEngine, pressRaisesWindow } from "./chromeEngine";
import { findChrome } from "./findChrome";

/**
 * A crewmate's pointer input in Google Chrome as the task browser's second
 * engine (docs/task-browser.md, "Installed browser engines"), driven for
 * real: the Chrome installed on this computer, its window minimized, a busy
 * local page that counts the input reaching it, and the browser's own
 * connection guard. A computer without Chrome has nothing to drive, so the
 * file is a probe and its cases say so rather than pass.
 */

// Each case starts its own Chrome (docs/test-cohorts.md budget).
vi.setConfig({ testTimeout: 15_000 });

/**
 * The Chrome to drive: this computer's, where it can draw. Chrome opens
 * real windows, so a Linux computer with no display has nothing to drive
 * even when Chrome is installed.
 */
const chrome =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
    ? undefined
    : findChrome(process.platform, process.env, homedir());
/**
 * Where Chrome holds a minimized window's page back to about one frame a
 * second, which each pointer input waits for: Chrome on Windows never draws
 * a minimized window, and Google Chrome on Linux holds its page back too.
 */
const HELD_BACK = process.platform === "win32" || process.platform === "linux";
const site = { server: undefined as Server | undefined, port: 0 };
/** No page here pastes or copies: an empty clipboard that keeps nothing, so the computer's own is never touched. */
const NO_CLIPBOARD = {
  readText: () => "",
  keep: () => undefined,
  clear: () => undefined,
  empty: () => true,
};

const PAGES: Record<string, string> = {
  // A busy page, drawing a frame of its own every frame as a web app's page
  // does, that counts the input reaching each of its parts: pointer moves
  // over two spots, clicks on the first, a drag from it to the second, keys,
  // and the scrolls of a list beside them, whose wheel moves neither spot.
  "/pointer": `<!doctype html><title>Pointer</title><style>body{margin:0} .spot{width:300px;height:120px;margin:20px;background:#30a46c} #list{position:fixed;left:400px;top:0;width:600px;height:800px;overflow:auto} #list div{height:4000px}</style>
<div class="spot" id="here" role="button" aria-label="Here"></div><div class="spot" id="there" role="button" aria-label="There"></div><p id="tick"></p><div id="list"><div></div></div>
<script>
window.counts = { here: 0, there: 0, clicks: 0, drags: 0, keys: 0, scrolls: 0 };
let held = false;
for (const id of ["here", "there"]) document.getElementById(id).addEventListener("mousemove", () => { counts[id]++; });
document.getElementById("here").addEventListener("click", () => { counts.clicks++; });
document.getElementById("here").addEventListener("mousedown", () => { held = true; });
addEventListener("mouseup", (event) => { if (held && event.target.id === "there") counts.drags++; held = false; });
addEventListener("keydown", () => { counts.keys++; });
document.getElementById("list").addEventListener("scrollend", () => { counts.scrolls++; });
let n = 0; (function tick() { document.getElementById("tick").textContent = String(n++); requestAnimationFrame(tick); })();
</script>`,
  // The busy page's first spot, which the page puts in as it draws its
  // first frame, as a page built by its own script does, and which counts
  // the clicks that reach it.
  "/pointer-late": `<!doctype html><title>Pointer late</title><style>body{margin:0} .spot{width:300px;height:120px;margin:20px;background:#30a46c}</style><script>window.counts = { clicks: 0 }; addEventListener("click", (event) => { if (event.target.id === "here") counts.clicks++; }); requestAnimationFrame(() => { const spot = document.createElement("div"); spot.className = "spot"; spot.id = "here"; spot.setAttribute("role", "button"); spot.setAttribute("aria-label", "Here"); (document.body ?? document.documentElement).append(spot); });</script>`,
};

function serve(request: IncomingMessage, response: ServerResponse): void {
  const page = PAGES[(request.url ?? "/").replace(/^https?:\/\/[^/]+/, "")];
  response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html" });
  response.end(page ?? "not here");
}

beforeAll(async () => {
  const server = createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  site.server = server;
  site.port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => site.server?.close(() => resolve()) ?? resolve());
});

const engines: ChromeEngine[] = [];
const guards: ConnectionGuardHandle[] = [];

afterEach(async () => {
  // Chrome lets go of its profile only when it exits, before the scratch folder goes.
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  for (const guard of guards.splice(0)) guard.close();
});

function engine(dir = scratchDir("chrome-pointer-")): ChromeEngine {
  const made = createChromeEngine({
    executable: () => chrome,
    platform: process.platform,
    profileDir: join(dir, "profile"),
    downloadsDir: join(dir, "downloads"),
    // What Chrome leaves in its own temporary folder goes with the run's
    // Chromium folder (tests/helpers/browserChromiumTemp.ts).
    env: chromiumTempEnv,
    clipboard: NO_CLIPBOARD,
    log: () => undefined,
  });
  engines.push(made);
  return made;
}

/** A browser open as the core asks for one, reaching only the local site, on either of its names. */
async function opening(): Promise<{ open: HostBrowserOpen; recorded: { navigated: string[] } }> {
  const recorded = { navigated: [] as string[] };
  const guard = await startConnectionGuard({
    onRefused: () => undefined,
    lookup: async () => [],
    local: (_host, port) => port === site.port,
  });
  guards.push(guard);
  const open: HostBrowserOpen = {
    onNavigated: (url) => recorded.navigated.push(url),
    onLoadFailed: () => undefined,
    onDialog: () => undefined,
    onFileChooser: () => undefined,
    onPicker: () => undefined,
    onPopup: () => undefined,
    onPageError: () => undefined,
    onConsole: () => undefined,
    onNetwork: () => undefined,
    onGone: () => undefined,
    onClosed: () => undefined,
    onAsk: async () => false,
    viewport: { width: 1280, height: 800 },
    proxy: {
      host: guard.host,
      port: guard.port,
      username: guard.username,
      password: guard.password,
    },
    allow: () => true,
    onRefused: () => undefined,
    onDownload: () => undefined,
  };
  return { open, recorded };
}

const local = (path: string): string => `http://127.0.0.1:${site.port}${path}`;

async function until<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  for (let round = 0; round < 100; round++) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the page never showed it");
}

async function targetNamed(page: HostBrowserPage, name: string, role?: string): Promise<number> {
  const nodes = await page.nodes();
  const node = nodes.find((n) => n.name === name && (!role || n.role === role) && n.target);
  if (!node?.target) throw new Error(`no ${name} on the page`);
  return node.target;
}

/**
 * How a case waits until Chrome holds its page back again, as after any
 * stretch of frames nobody sees: a frame the page asks for then takes half a
 * second or more. Chrome on Windows always does. A Linux display whose Chrome
 * keeps drawing a minimized page has no wait for input to show, so there a
 * case whose page Chrome never held back skips, saying so, but only while the
 * window is minimized: a window that was never minimized draws too, and fails.
 * Once Chrome held the page back, it must again before each later input, so a
 * stream an input left running still fails the case.
 */
function holdBack(
  reading: ReturnType<ChromeEngine["pages"]>[number],
  skip: (note: string) => never,
): () => Promise<void> {
  let held = false;
  return async () => {
    for (const ends = performance.now() + 8_000; performance.now() < ends; ) {
      const at = performance.now();
      await reading.evaluate("new Promise((done) => requestAnimationFrame(() => done(true)))");
      if (performance.now() - at >= 500) {
        held = true;
        return;
      }
    }
    if (!held && process.platform === "linux" && !(await reading.shown())) {
      return skip(
        "Chrome on this Linux display keeps drawing a minimized page, so no input here shows the wait",
      );
    }
    throw new Error("Chrome never held the page back, so no input here shows the wait");
  };
}

/**
 * The busy page in its minimized window, and how a pointer case times one
 * input on it.
 */
async function pointerPage() {
  const { open, recorded } = await opening();
  const running = engine();
  const page = await running.open(open);
  await page.load(local("/pointer"));
  const reading = running.pages()[0];
  if (!reading) throw new Error("no page");
  const counts = async (): Promise<Record<string, number>> =>
    JSON.parse(String(await reading.evaluate("JSON.stringify(window.counts)")));
  const centre = async (name: string): Promise<{ x: number; y: number }> => {
    const box = await page.box(await targetNamed(page, name, "button"));
    if (!box) throw new Error(`${name} has no box`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /**
   * One input, timed alone: it answers within its bound, the count it should
   * raise rises, and Chrome's window is minimized as it starts and stays so
   * all through it. On Linux a press brings the window out until the host
   * minimizes it again (`pressRaisesWindow`), and the window manager acts on
   * both after the press has answered, so there a click or drag must find the
   * window minimized again once half a second has passed, as the engine
   * probe's press case waits.
   */
  const trial = async (
    action: string,
    count: string,
    bound: number,
    run: () => Promise<unknown>,
    presses = false,
  ): Promise<void> => {
    const before = (await counts())[count] ?? 0;
    expect({ action, shownBefore: await reading.shown() }).toEqual({ action, shownBefore: false });
    let ended = false;
    let shown = 0;
    const watching = (async () => {
      while (!ended) if (await reading.shown()) shown += 1;
    })();
    const at = performance.now();
    try {
      await run();
    } finally {
      ended = true;
    }
    const ms = Math.round(performance.now() - at);
    await watching;
    const landed = ((await counts())[count] ?? 0) > before;
    // The run's own transcript of each input's time, read on the computer that ran it.
    console.info(JSON.stringify({ action, ms, landed, shown }));
    expect({ action, slow: ms >= bound, landed }).toEqual({ action, slow: false, landed: true });
    if (presses && pressRaisesWindow(process.platform)) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect({ action, shownAfter: await reading.shown() }).toEqual({ action, shownAfter: false });
    } else {
      expect({ action, shown }).toEqual({ action, shown: 0 });
    }
  };
  return { page, reading, recorded, counts, centre, trial };
}

describe.skipIf(!chrome)("a crewmate's pointer input in Google Chrome", () => {
  // The goal: on Windows and Linux a crewmate's click and hover in installed
  // Chrome answer about as fast as a key press, with the page's window still
  // minimized. Chrome there holds a minimized window's busy page back to
  // about one frame a second, and the wait for the page to draw, each mouse
  // move and each wheel wait for its next frame. Each input starts from a
  // page Chrome holds back again, so none rides the frames the input before
  // it left. Pointer input holds the picture stream there
  // (`pointerHoldsStream`), so these cases run there.
  it.runIf(HELD_BACK)(
    "answers each hover on a busy page within half a second, its window minimized",
    { timeout: 30_000 },
    async (ctx) => {
      const { page, reading, centre, trial } = await pointerPage();
      const slowed = holdBack(reading, (note) => ctx.skip(note));
      const here = await centre("Here");
      const there = await centre("There");
      for (const [count, point] of [
        ["here", here],
        ["there", there],
        ["here", here],
      ] as const) {
        await slowed();
        await trial("hover", count, 500, () => page.hover(point));
      }
      page.close();
    },
  );

  it.runIf(HELD_BACK)(
    "answers each click on a busy page within half a second, as a key press does, its window minimized",
    { timeout: 30_000 },
    async (ctx) => {
      const { page, reading, centre, trial } = await pointerPage();
      const slowed = holdBack(reading, (note) => ctx.skip(note));
      const here = await centre("Here");
      for (let round = 0; round < 3; round++) {
        await slowed();
        await trial("click", "clicks", 500, () => page.click(here), true);
      }
      await slowed();
      await trial("key", "keys", 500, () => page.press("Escape"));
      page.close();
    },
  );

  // A drag's fourteen moves and a scroll's own end take longer than one move.
  it.runIf(HELD_BACK)(
    "answers each drag and wheel scroll on a busy page within a second, its window minimized",
    { timeout: 30_000 },
    async (ctx) => {
      const { page, reading, trial } = await pointerPage();
      const slowed = holdBack(reading, (note) => ctx.skip(note));
      const from = await targetNamed(page, "Here", "button");
      const to = await targetNamed(page, "There", "button");
      await slowed();
      await trial("drag", "drags", 1_000, () => page.drag(from, to), true);
      await slowed();
      await trial("scroll", "scrolls", 1_000, () => page.scroll("down"));
      await slowed();
      await trial("scroll", "scrolls", 1_000, () => page.scroll("up"));
      page.close();
    },
  );

  // The crewmate waits for the whole answer, which reads the page again a
  // moment after a key press or a hover, and after a click only once up to
  // two seconds pass with no page change (docs/task-browser.md, "Reading what
  // changed"). Each answer starts from a page Chrome holds back again, where a
  // held-back hover or click would add a second or two of its own.
  it.runIf(HELD_BACK)(
    "answers a crewmate's hover about as soon as its key press, and its click within its wait for a page change, its window minimized",
    { timeout: 30_000 },
    async (ctx) => {
      const running = engine();
      const evidence = scratchDir("chrome-reply-evidence-");
      const browsers = new TaskBrowsers({
        host: { open: (input) => running.open(input) },
        evidenceDir: () => evidence,
      });
      try {
        const browser = browsers.forTask("t1");
        const opened = await browser.navigate({ url: local("/pointer") });
        const ref = /button "Here" \[(g\d+:e\d+)\]/.exec(opened.text)?.[1];
        if (!ref) throw new Error(`no ref for Here in: ${opened.text}`);
        const reading = running.pages()[0];
        if (!reading) throw new Error("no page");
        const slowed = holdBack(reading, (note) => ctx.skip(note));
        const counts = async (): Promise<Record<string, number>> =>
          JSON.parse(String(await reading.evaluate("JSON.stringify(window.counts)")));
        const replies: Record<string, number> = {};
        for (const [action, count, input, lead] of [
          ["key", "keys", { action: "press", key: "Escape" }, "Pressed Escape."],
          ["hover", "here", { action: "hover", ref }, `Hovered over button "Here" [${ref}].`],
          ["click", "clicks", { action: "click", ref }, `Clicked button "Here" [${ref}].`],
        ] as const) {
          await slowed();
          const before = (await counts())[count] ?? 0;
          const at = performance.now();
          const answer = await browser.act(input);
          replies[action] = Math.round(performance.now() - at);
          const landed = ((await counts())[count] ?? 0) > before;
          // An input can land and its answer still be a refusal, as when the
          // page cannot be read again after it, so each answer must be the
          // page read again, where it was.
          expect({
            action,
            landed,
            refused: answer.refused,
            did: answer.page?.did,
            url: answer.page?.url,
          }).toEqual({
            action,
            landed: true,
            refused: undefined,
            did: `${lead} The page did not move.`,
            url: local("/pointer"),
          });
        }
        // The run's own transcript of each answer's time, read on the computer that ran it.
        console.info(JSON.stringify({ replies }));
        const { key = 0, hover = 0, click = 0 } = replies;
        expect(hover - key).toBeLessThan(500);
        expect(click - key).toBeLessThan(2_500);
        expect(await reading.shown()).toBe(false);
      } finally {
        browsers.closeAll();
      }
    },
  );

  // Chrome drops a pointer event that reaches a new document before its
  // first frame, so pointer input waits for the page to draw. Each click
  // goes as soon as Chrome tells of the new document, from the same site and
  // from another, which Chrome opens in a process of its own. Without the
  // wait most of these clicks still land, so there are twelve.
  it("holds a click sent as a new document comes in until the page draws, then lands it within half a second", {
    timeout: 30_000,
  }, async () => {
    const { page, reading, recorded, counts, centre } = await pointerPage();
    const here = await centre("Here");
    const sites = [local(""), `http://localhost:${site.port}`];
    for (let round = 0; round < 12; round++) {
      const told = recorded.navigated.length;
      let loaded = false;
      const loading = page.load(`${sites[round % 2]}/pointer-late`).finally(() => {
        loaded = true;
      });
      // Read with no pause between reads, so the click goes before the page
      // can draw; a load that ends with no new document, or none in five
      // seconds, ends the case.
      for (const ends = performance.now() + 5_000; recorded.navigated.length === told; ) {
        if (loaded) throw new Error(`no new document: ${JSON.stringify(await loading)}`);
        if (performance.now() > ends) throw new Error("no new document in five seconds");
        await new Promise((resolve) => setImmediate(resolve));
      }
      const at = performance.now();
      await page.click(here);
      const ms = Math.round(performance.now() - at);
      expect(await loading).toEqual({ ok: true, status: 200 });
      const { clicks } = await counts();
      // The run's own transcript of each click's time, read on the computer that ran it.
      console.info(JSON.stringify({ action: "click on a new document", ms, clicks }));
      expect({ round, slow: ms >= 500, clicks }).toEqual({ round, slow: false, clicks: 1 });
    }
    if (process.platform !== "linux") expect(await reading.shown()).toBe(false);
    page.close();
  });

  // While a view watches the page, a crewmate's hover and click leave the
  // view's stream running at the page's size.
  it("keeps a watched page's pictures coming through a crewmate's hover and click", async () => {
    const { open } = await opening();
    const page = await engine().open(open);
    await page.load(local("/pointer"));
    const frames: string[] = [];
    const stop = page.watch((frame) => {
      const drawn = readPicture(Buffer.from(frame.data, "base64"));
      frames.push(drawn ? `${drawn.format.label} ${drawn.size.width}x${drawn.size.height}` : "");
    });
    await until(() => frames.length > 0 || undefined);
    const box = await page.box(await targetNamed(page, "Here", "button"));
    if (!box) throw new Error("Here has no box");
    const here = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const from = frames.length;
    await page.hover(here);
    await page.click(here);
    const after = frames.length;
    // The busy page draws every frame, so a running stream keeps sending.
    await until(() => frames.length > after + 2 || undefined);
    stop();
    // The view draws JPEG frames at the page's size all through the input and
    // after it. That the input never stops or restarts the view's stream is
    // pageProtocol.pointer.test.ts's to show.
    expect(new Set(frames.slice(from))).toEqual(new Set(["JPEG 1280x800"]));
    page.close();
  });
});
