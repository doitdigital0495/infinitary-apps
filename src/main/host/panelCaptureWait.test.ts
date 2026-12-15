import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_WAIT_MS, CaptureDeadline } from "./panelCaptureWait";

// Outside issue #1111: capture_panel waited more than 20 minutes with no
// picture and no failure; the reporter expected "a capture to end within a
// bounded time". INF-12575 found Chromium's screenshot command on the hidden
// copy never answering under Wayland, with nothing bounding the wait.
describe("one panel picture's bound", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends a screenshot that never answers at the bound, saying which step it was", async () => {
    vi.useFakeTimers();
    const deadline = new CaptureDeadline();
    const draw = deadline.step("draw", new Promise<never>(() => {}));
    const ended = expect(draw).rejects.toThrow(
      "the window stopped waiting after 60 seconds: the hidden copy of the panel never drew a frame for its picture",
    );
    await vi.advanceTimersByTimeAsync(CAPTURE_WAIT_MS);
    await ended;
  });

  it("gives each step its own 60-second bound, as SCR-379 requests", async () => {
    vi.useFakeTimers();
    const deadline = new CaptureDeadline();
    const read = deadline.step(
      "read",
      new Promise<string>((resolve) => setTimeout(() => resolve("box"), 15_000)),
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(read).resolves.toBe("box");
    const load = deadline.step("load", new Promise<never>(() => {}));
    const ended = expect(load).rejects.toThrow(
      "the window stopped waiting after 60 seconds: the hidden copy of the panel never finished loading",
    );
    let settled = false;
    void load.catch(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(CAPTURE_WAIT_MS - 15_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    await ended;
  });

  it("stops a pending step when the caller aborts, as SCR-379 requests", async () => {
    const controller = new AbortController();
    const deadline = new CaptureDeadline(CAPTURE_WAIT_MS, controller.signal);
    const pending = deadline.step("fonts", new Promise<never>(() => {}));
    controller.abort(new Error("capture stopped"));
    await expect(pending).rejects.toThrow("capture stopped");
  });

  it("passes on a step's own failure as it came", async () => {
    const deadline = new CaptureDeadline();
    await expect(
      deadline.step("fonts", Promise.reject(new Error("the page went away"))),
    ).rejects.toThrow("the page went away");
  });
});
