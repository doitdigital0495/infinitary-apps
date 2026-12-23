import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** The bytes the heap still holds after full collections, in a process not started with `--expose-gc`. */
export async function liveHeap(): Promise<number> {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    collect();
  }
  return process.memoryUsage().heapUsed;
}
