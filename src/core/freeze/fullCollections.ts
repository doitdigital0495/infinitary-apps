import { constants, type PerformanceEntry, PerformanceObserver } from "node:perf_hooks";

/** The full collections since the last take: how many, and the smallest heap seen after one. */
export type FullCollections = { count: number; lowestUsedBytes: number };

/**
 * Watches V8's full collections of this thread, which Node reports as `gc`
 * entries, so the memory reading can say what a collection left without ever
 * forcing one. The heap is read when the entry arrives, shortly after the
 * collection, so a single figure can be above what was left; the lowest of
 * several is closest.
 */
export class FullCollectionWatch {
  private observer: PerformanceObserver | undefined;
  private count = 0;
  private lowest = Number.POSITIVE_INFINITY;

  start(): void {
    if (this.observer) return;
    this.observer = new PerformanceObserver((list) => this.note(list.getEntries()));
    this.observer.observe({ entryTypes: ["gc"] });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = undefined;
  }

  /** What was seen since the last take; undefined when no full collection ran. */
  take(): FullCollections | undefined {
    this.note(this.observer?.takeRecords() ?? []);
    if (this.count === 0) return undefined;
    const taken = { count: this.count, lowestUsedBytes: this.lowest };
    this.count = 0;
    this.lowest = Number.POSITIVE_INFINITY;
    return taken;
  }

  private note(entries: readonly PerformanceEntry[]): void {
    const full = entries.filter(
      (entry) =>
        (entry as { detail?: { kind?: number } }).detail?.kind ===
        constants.NODE_PERFORMANCE_GC_MAJOR,
    ).length;
    if (full === 0) return;
    this.count += full;
    this.lowest = Math.min(this.lowest, process.memoryUsage().heapUsed);
  }
}
