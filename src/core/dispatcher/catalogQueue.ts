import type { ActionActor } from "@shared/actions";

/**
 * Release the Settings queue after this limit so one stuck or long-running
 * change (such as a browser sign-in) cannot hold later Settings writes behind
 * it, while still letting the caller's own promise settle with its real result.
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
 * long-running writes.
 */
export function createCatalogQueue(options: CatalogQueueOptions = {}) {
  const timeoutMs = options.timeoutMs ?? CATALOG_QUEUE_TIMEOUT_MS;
  const slowMs = options.slowMs ?? CATALOG_QUEUE_SLOW_MS;
  const log = options.log ?? ((line: string) => console.warn(line));
  let tail = Promise.resolve();

  function enqueue<T>(
    channel: string,
    actor: ActionActor | undefined,
    run: () => Promise<T> | T,
  ): Promise<T> {
    let releaseTail!: () => void;
    const nextTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    const prevTail = tail;
    tail = nextTail;

    return prevTail.then(() => {
      const startedAt = Date.now();
      const who = describeCatalogActor(actor);

      const slowTimer = setTimeout(() => {
        log(
          // i18n-exempt: a log line in the home's own log, never shown in the app
          `[dispatcher] Settings change ${channel} by ${who} is still holding the queue after ${formatDuration(Date.now() - startedAt)}`,
        );
      }, slowMs);
      slowTimer.unref?.();

      const limitTimer = setTimeout(() => {
        log(
          // i18n-exempt: a log line in the home's own log, never shown in the app
          `[dispatcher] Settings change ${channel} by ${who} exceeded the ${formatDuration(timeoutMs)} queue time limit; releasing queue`,
        );
        releaseTail();
      }, timeoutMs);
      limitTimer.unref?.();

      const work = Promise.resolve().then(() => run());
      const finish = () => {
        clearTimeout(slowTimer);
        clearTimeout(limitTimer);
        releaseTail();
      };
      work.then(finish, finish);
      return work;
    });
  }

  return { enqueue };
}
