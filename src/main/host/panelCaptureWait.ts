/**
 * The bound on one panel picture (`captureDockedPanel`): every step that
 * waits on Chromium shares one deadline, and the step still waiting when it
 * passes names itself in the refusal, so a crewmate hears why there is no
 * picture instead of waiting with no end (outside issue #1111).
 */

/** The steps of one picture that wait on Chromium, as the refusal names them. */
export type CaptureStep = "read" | "load" | "fonts" | "draw";

// i18n-exempt: served to the crewmate's capture_panel result, which model-served text keeps in English.
const STEP_WORDS: Record<CaptureStep, string> = {
  read: "the window never answered a read of the panel",
  load: "the hidden copy of the panel never finished loading",
  fonts: "the hidden copy's fonts never finished loading",
  draw: "the hidden copy of the panel never drew a frame for its picture",
};

/**
 * How long one picture may take, from the first read to its drawn frame.
 */
export const CAPTURE_WAIT_MS = 20_000;

export function captureStopped(step: CaptureStep, waitMs: number): string {
  // i18n-exempt: served to the crewmate's capture_panel result, which model-served text keeps in English.
  return `the window stopped waiting after ${Math.round(waitMs / 1000)} seconds: ${STEP_WORDS[step]}`;
}

export class CaptureDeadline {
  private readonly ends: number;

  constructor(
    private readonly waitMs = CAPTURE_WAIT_MS,
    private readonly signal?: AbortSignal,
  ) {
    this.ends = Date.now() + waitMs;
  }

  /** `work`'s answer, or a refusal naming `step` once the picture's deadline passes. */
  async step<T>(step: CaptureStep, work: Promise<T>): Promise<T> {
    this.signal?.throwIfAborted();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(captureStopped(step, this.waitMs))),
            Math.max(0, this.ends - Date.now()),
          );
          abort = () => reject(this.signal?.reason ?? new Error("Panel capture was stopped"));
          this.signal?.addEventListener("abort", abort, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (abort) this.signal?.removeEventListener("abort", abort);
    }
  }
}
