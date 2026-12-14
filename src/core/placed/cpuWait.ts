import { readFileSync } from "node:fs";
import { hostPlatform } from "../platform";

/** Cumulative clock ticks from Linux's aggregate `cpu` line in `/proc/stat`. */
export type CpuWaitTimes = { ioWait: number; total: number };

/**
 * The aggregate line's iowait and the sum of user, nice, system, idle,
 * iowait, irq, softirq and steal, as top and vmstat count them. Guest time is
 * already inside user and nice, so it is left out. A kernel without the
 * iowait field, or a line that does not parse, gives nothing.
 */
export function cpuWaitFromStat(text: string): CpuWaitTimes | null {
  const fields = (text.split("\n", 1)[0] ?? "").trim().split(/\s+/);
  if (fields[0] !== "cpu") return null;
  const ticks = fields.slice(1, 9).map(Number);
  if (ticks.length < 5 || !ticks.every((tick) => Number.isSafeInteger(tick) && tick >= 0))
    return null;
  const total = ticks.reduce((sum, tick) => sum + tick, 0);
  return Number.isSafeInteger(total) ? { ioWait: ticks[4] ?? 0, total } : null;
}

/**
 * This computer's counters, or null where no system counts I/O wait: only
 * Linux does, and macOS and Windows count that time as idle. The read is
 * synchronous on purpose, so it lands right beside `os.cpus()`, which reads
 * the same file the same way, and the two measure one window.
 */
export function readCpuWait(): CpuWaitTimes | null {
  if (hostPlatform() !== "linux") return null;
  try {
    return cpuWaitFromStat(readFileSync("/proc/stat", "utf8"));
  } catch {
    return null;
  }
}

/**
 * The share of all processor time across the window spent waiting on I/O.
 * Linux's iowait counter can step backwards on an idle processor, so a
 * window where it did, or where no time passed, has no share.
 */
export function ioWaitShare(
  first: CpuWaitTimes | null | undefined,
  last: CpuWaitTimes | null | undefined,
): number | undefined {
  if (!first || !last) return undefined;
  const wait = last.ioWait - first.ioWait;
  const total = last.total - first.total;
  if (!(total > 0) || !(wait >= 0) || wait > total) return undefined;
  return wait / total;
}
