import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostBrowserFrame, HostPageEvents } from "@core/host";
import { describe, expect, it } from "vitest";
import {
  AskGrants,
  type ProtocolPage,
  pageDrawn,
  protocolCommands,
  protocolMessage,
  protocolState,
  restream,
  screencast,
  streamAgain,
  streamCapture,
  streamUnwatched,
  whileStreamed,
} from "./pageProtocol";
import { cropPng } from "./pngCrop";

/**
 * Pointer input on a page Chrome does not draw. The goal: on Windows, a
 * crewmate's click and hover in a task browser running in installed Chrome
 * answer about as fast as a key press, with the page's window still
 * minimized. Chrome on Windows never draws a minimized window, so the page
 * soon gets about one frame a second, and a mouse move and the wait for two
 * frames each wait for the next one. The engine is a stand-in that answers
 * the protocol as that Chrome does: while the page's picture stream runs,
 * every request waiting for a frame answers at once; otherwise it waits for
 * Chrome's next frame, which no case here lets come. Real Chrome on Windows
 * and Linux is driven by chromeEngine.pointer.integration.test.ts.
 */

const SIZE = { width: 640, height: 400 };
const LARGER = { width: 800, height: 500 };
const POINT = { x: 320, y: 200 };
/** The start of a JPEG, as the page's own stream sends. */
const JPEG = "/9j/4AAQSkZJRgABAQ";
/** A real frame Chrome's stream sent, cut to the page's size. */
const PNG = cropPng(
  readFileSync(join(__dirname, "../../../tests/fixtures/chrome-stream-frame/quadrants.png")),
  { x: 0, y: 0, ...SIZE },
);
const WAITING = "still waiting for Chrome's next frame";

function chrome() {
  const calls: string[] = [];
  const watched: HostBrowserFrame[] = [];
  let streaming: string | undefined;
  let started: (format: string) => void = () => undefined;
  let frame = 0;
  /** Requests that answer with the page's next frame. */
  const waiting: (() => void)[] = [];
  const events = new Proxy({} as HostPageEvents, { get: () => () => undefined });
  /** Chrome draws the page: what waited for a frame answers, and a running stream sends it. */
  const draw = (): void => {
    for (const answer of waiting.splice(0)) answer();
    if (!streaming) return;
    frame += 1;
    protocolMessage(shared, state, "Page.screencastFrame", {
      data: streaming === "png" ? PNG.toString("base64") : JPEG,
      sessionId: frame,
      metadata: { deviceWidth: state.size.width, deviceHeight: state.size.height },
    });
  };
  /** The page's next frame: at once while its stream runs, since Chrome draws a captured page. */
  const nextFrame = (): Promise<void> =>
    streaming ? Promise.resolve() : new Promise((answer) => waiting.push(answer));
  const shared: ProtocolPage = {
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) => {
      if (method === "Page.screencastFrameAck") return {} as T;
      if (method === "Page.startScreencast") {
        if (streaming) {
          calls.push("refused stream");
          throw new Error("Screencast is already active");
        }
        streaming = String(params.format);
        calls.push(`stream ${streaming} ${params.maxWidth}x${params.maxHeight}`);
        started(streaming);
        queueMicrotask(draw);
        return {} as T;
      }
      if (method === "Page.stopScreencast") {
        if (streaming) calls.push("stop");
        streaming = undefined;
        return {} as T;
      }
      if (
        method === "Runtime.evaluate" &&
        String(params.expression).includes("requestAnimationFrame")
      ) {
        calls.push("two frames");
        await nextFrame();
        await nextFrame();
        return { result: { value: true } } as T;
      }
      if (method === "Input.dispatchMouseEvent") {
        calls.push(String(params.type));
        // A move waits for the page's next frame; a press and a release do not.
        if (params.type === "mouseMoved") await nextFrame();
        return {} as T;
      }
      return {} as T;
    },
    events,
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(async () => undefined),
    alive: () => true,
    url: () => "https://tasks.example/",
    clipboard: {
      readText: () => "",
      keep: () => undefined,
      clear: () => undefined,
      empty: () => true,
    },
  };
  const state = protocolState(shared, SIZE);
  const send = <T>(method: string, params?: Record<string, unknown>) =>
    shared.sendTo<T>(method, params);
  return {
    state,
    send,
    calls,
    watched,
    commands: protocolCommands(shared, state),
    streaming: () => streaming,
    draw,
    /** Run as each stream starts, before its first frame. */
    onStream: (run: (format: string) => void) => {
      started = run;
    },
    /** A new document commits; a stream asked for while it did may go with the old one. */
    commit: (endsStream: boolean) => {
      calls.push("new document");
      if (endsStream) streaming = undefined;
    },
    watch: () => {
      state.watcher = (seen) => watched.push(seen);
      screencast(send, state);
    },
    unwatch: () => {
      state.watcher = undefined;
      streamUnwatched(send, state);
    },
  };
}

/** What the input answered by the next turn of the event loop, before any frame Chrome sends a second apart. */
function answeredAtOnce<T>(input: Promise<T>): Promise<T | typeof WAITING> {
  return Promise.race([
    input,
    new Promise<typeof WAITING>((resolve) => setTimeout(() => resolve(WAITING), 0)),
  ]);
}

describe("pointer input on a page Chrome draws only while its picture stream runs", () => {
  it("answers a hover and a click at once, then stops the stream it started", async () => {
    const page = chrome();
    const input = whileStreamed(page.send, page.state, async () => {
      const drawn = await pageDrawn(page.send);
      await page.commands.hover(POINT);
      await page.commands.click(POINT);
      return drawn;
    });
    // The page's own answer to the frame wait, not the wait's one-second bound.
    expect(await answeredAtOnce(input)).toEqual({ result: { value: true } });
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "two frames",
      "mouseMoved",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
      "stop",
    ]);
    expect(page.streaming()).toBeUndefined();
  });

  it("leaves a watched page's stream running through the input, and the view keeps its frames", async () => {
    const page = chrome();
    page.watch();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.watched).toHaveLength(1);
    const input = whileStreamed(page.send, page.state, () => page.commands.click(POINT));
    expect(await answeredAtOnce(input)).toBeUndefined();
    page.draw();
    // No second stream asked of Chrome, and none stopped.
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]);
    expect(page.watched.map((frame) => [frame.data, frame.width, frame.height])).toEqual([
      [JPEG, 640, 400],
      [JPEG, 640, 400],
    ]);
  });

  it("keeps the stream a view leaves during the input until the input ends", async () => {
    const page = chrome();
    page.watch();
    let goOn = (): void => undefined;
    const paused = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const input = whileStreamed(page.send, page.state, async () => {
      await page.commands.hover(POINT);
      await paused;
      await page.commands.click(POINT);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    page.unwatch();
    expect(page.streaming()).toBe("jpeg");
    goOn();
    expect(await answeredAtOnce(input)).toBeUndefined();
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "mouseMoved",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
      "stop",
    ]);
  });

  it("starts the stream again for the input after a picture and a resize taken during it", async () => {
    const page = chrome();
    const input = whileStreamed(page.send, page.state, async () => {
      await page.commands.hover(POINT);
      const picture = await streamCapture(
        page.send,
        page.state,
        async () => null,
        { fullPage: false },
        new AbortController().signal,
      );
      page.state.size = LARGER;
      await restream(page.send, page.state);
      await page.commands.click(POINT);
      return picture;
    });
    const picture = await answeredAtOnce(input);
    expect(picture === WAITING ? WAITING : picture?.png.equals(PNG)).toBe(true);
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "mouseMoved",
      "two frames",
      "stop",
      "stream png 640x400",
      "stop",
      "stream jpeg 640x400",
      "stop",
      "stream jpeg 800x500",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
      "stop",
    ]);
  });

  it("asks for the stream again for the input once a new document is in, and for none once it ends", async () => {
    const page = chrome();
    const input = whileStreamed(page.send, page.state, async () => {
      await page.commands.hover(POINT);
      page.commit(true);
      // As the engine does when Chrome tells of the new document.
      streamAgain(page.send, page.state);
      await page.commands.click(POINT);
    });
    expect(await answeredAtOnce(input)).toBeUndefined();
    page.commit(true);
    streamAgain(page.send, page.state);
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "mouseMoved",
      "new document",
      "stream jpeg 640x400",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
      "stop",
      "new document",
    ]);
    expect(page.streaming()).toBeUndefined();
  });

  it("leaves a watched page's picture stream alone when a new document comes in, then streams to the view again", async () => {
    const page = chrome();
    page.watch();
    await new Promise((resolve) => setTimeout(resolve, 0));
    page.onStream((format) => {
      if (format !== "png") return;
      page.commit(false);
      streamAgain(page.send, page.state);
    });
    const picture = await answeredAtOnce(
      streamCapture(
        page.send,
        page.state,
        async () => null,
        { fullPage: false },
        new AbortController().signal,
      ),
    );
    expect(picture === WAITING ? WAITING : picture?.png.equals(PNG)).toBe(true);
    // No stream asked of Chrome over the picture's; the view's comes back after it.
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "two frames",
      "stop",
      "stream png 640x400",
      "new document",
      "stop",
      "stream jpeg 640x400",
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.watched.map((frame) => frame.data)).toEqual([JPEG, JPEG]);
  });

  it("leaves a picture's stream alone when a new document comes in during the input", async () => {
    const page = chrome();
    page.onStream((format) => {
      if (format !== "png") return;
      page.commit(false);
      streamAgain(page.send, page.state);
    });
    const input = whileStreamed(page.send, page.state, () =>
      streamCapture(
        page.send,
        page.state,
        async () => null,
        { fullPage: false },
        new AbortController().signal,
      ),
    );
    const picture = await answeredAtOnce(input);
    expect(picture === WAITING ? WAITING : picture?.png.equals(PNG)).toBe(true);
    // No stream asked of Chrome over the picture's.
    expect(page.calls).toEqual([
      "stream jpeg 640x400",
      "two frames",
      "stop",
      "stream png 640x400",
      "new document",
      "stop",
      "stream jpeg 640x400",
      "stop",
    ]);
  });
});
