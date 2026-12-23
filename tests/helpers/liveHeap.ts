import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

let collect: (() => void) | undefined;

/** The bytes the heap still holds after a full collection, in a process not started with `--expose-gc`. */
export function liveHeapNow(): number {
  if (!collect) {
    setFlagsFromString("--expose-gc");
    collect = runInNewContext("gc") as () => void;
  }
  collect();
  return process.memoryUsage().heapUsed;
}

/** As `liveHeapNow`, once what the turns of the event loop before it held is let go of too. */
export async function liveHeap(): Promise<number> {
  for (let round = 0; round < 2; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    liveHeapNow();
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  return liveHeapNow();
}
