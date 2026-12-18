import type { ActionActor } from "@shared/actions";

/**
 * Bound each queued Settings change below the first mate's 2-minute tool
 * limit so a stuck change fails cleanly and releases the Settings queue for
 * later writes instead of holding every caller behind it.
 */
export const CATALOG_QUEUE_TIMEOUT_MS = 60_000;

/**
 * Log when a single Settings change holds the queue past this mark so logs
 * name the channel and actor responsible before a stall compounds.
 */
export const CATALOG_QUEUE_SLOW_MS = 5_000;

export type CatalogQueueOptions = {
  timeoutMs?: number;
  slowMs?: number;
  log?: (line: string) => void;
  now?: () => number;
};

function formatDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped >= 1_000 && clamped % 1_000 === 0) return `${clamped / 1_000}s`;
  return `${clamped}ms`;
}

export function describeCatalogActor(actor: ActionActor | undefined): string {
  if (!actor || actor.kind === "captain") {
    // i18n-exempt: log line actor label in the home's own log, never shown in the app
    if (actor?.panel) return `captain (panel: ${actor.panel})`;
    // i18n-exempt: log line actor label in the home's own log, never shown in the app
    if (actor?.view) return `captain (view: ${actor.view})`;
    return "captain";
  }
  return actor.action
    ? // i18n-exempt: log line actor label in the home's own log, never shown in the app
      `firstmate (${actor.action}, wake: ${actor.wake})`
    : // i18n-exempt: log line actor label in the home's own log, never shown in the app
      `firstmate (wake: ${actor.wake})`;
}

/**
 * Serializes catalog Settings writes one at a time while bounding how long any
 * single write can hold the queue and logging the channel and actor of slow or
 * timed-out writes.
 */
export function createCatalogQueue(options: CatalogQueueOptions = {}) {
  const timeoutMs = options.timeoutMs ?? CATALOG_QUEUE_TIMEOUT_MS;
  const slowMs = options.slowMs ?? CATALOG_QUEUE_SLOW_MS;
  const log = options.log ?? ((line: string) => console.warn(line));
  const now = options.now ?? Date.now;
  let tail = Promise.resolve();

  function runBounded<T>(
    channel: string,
    actor: ActionActor | undefined,
    run: () => Promise<T> | T,
  ): Promise<T> {
    const startedAt = now();
    const who = describeCatalogActor(actor);
    let settled = false;
    let timedOut = false;
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (slowTimer !== undefined) {
        clearTimeout(slowTimer);
        slowTimer = undefined;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };

    return new Promise<T>((resolve, reject) => {
      if (slowMs > 0 && (timeoutMs <= 0 || slowMs < timeoutMs)) {
        slowTimer = setTimeout(() => {
          if (settled) return;
          log(
            // i18n-exempt: a log line in the home's own log, never shown in the app
            `[dispatcher] Settings change ${channel} by ${who} is still holding the queue after ${formatDuration(now() - startedAt)}`,
          );
        }, slowMs);
        slowTimer.unref?.();
      }

      if (timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          timedOut = true;
          clearTimers();
          log(
            // i18n-exempt: a log line in the home's own log, never shown in the app
            `[dispatcher] Settings change ${channel} by ${who} exceeded the ${formatDuration(timeoutMs)} queue time limit; releasing queue`,
          );
          // Avoid "timed out after" phrasing so callers never conflate a
          // dispatcher queue limit with a provider runaway timeout.
          reject(
            new Error(
              `Settings change "${channel}" exceeded the ${formatDuration(timeoutMs)} queue time limit; its outcome may be unknown and the queue moved on.`,
            ),
          );
        }, timeoutMs);
        timeoutTimer.unref?.();
      }

      const work = Promise.resolve().then(() => run());
      work.then(
        (value) => {
          if (timedOut) {
            log(
              // i18n-exempt: a log line in the home's own log, never shown in the app
              `[dispatcher] Settings change ${channel} by ${who} settled after ${formatDuration(now() - startedAt)} (past the queue time limit)`,
            );
            return;
          }
          if (settled) return;
          settled = true;
          clearTimers();
          resolve(value);
        },
        (error) => {
          if (timedOut) {
            log(
              // i18n-exempt: a log line in the home's own log, never shown in the app
              `[dispatcher] Settings change ${channel} by ${who} failed after ${formatDuration(now() - startedAt)} (past the queue time limit)`,
            );
            return;
          }
          if (settled) return;
          settled = true;
          clearTimers();
          reject(error);
        },
      );
    });
  }

  function enqueue<T>(
    channel: string,
    actor: ActionActor | undefined,
    run: () => Promise<T> | T,
  ): Promise<T> {
    const result = tail.then(() => runBounded(channel, actor, run));
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return { enqueue };
}
