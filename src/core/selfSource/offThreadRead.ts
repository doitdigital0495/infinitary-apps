import { Worker } from "node:worker_threads";
import { readSelfSourceAsync, type SelfSourceFacts, selfSourceStamp } from "./resolve";

type Location = Parameters<typeof readSelfSourceAsync>[0];

/** Reads still walking, by the stamp each was started under. */
const walking = new Map<string, Promise<SelfSourceFacts>>();

/**
 * The app's source facts, checked file by file off the main thread: what a
 * conversation's opening and the first mate's turns read
 * (docs/architecture.md, "Self-source"). Callers that ask while a walk under
 * the same stamp still runs share it; a finished walk is never handed to a
 * later caller, so every opening's facts come from a walk that ended after
 * it asked. `workerPath` is the built `selfSourceWorker` entry; without one,
 * as in a script or a test, the walk runs in this thread, a bounded number
 * of files at a time.
 */
export function readSelfSourceOffThread(
  location: Location,
  workerPath: string | undefined,
): Promise<SelfSourceFacts> {
  const stamp = selfSourceStamp(location);
  const running = walking.get(stamp);
  if (running) return running;
  const walk = check(location, workerPath).finally(() => walking.delete(stamp));
  walking.set(stamp, walk);
  return walk;
}

async function check(location: Location, workerPath: string | undefined): Promise<SelfSourceFacts> {
  if (workerPath) {
    try {
      return await checkInWorker(location, workerPath);
    } catch (error) {
      // A thread that could not run says nothing about the source, so the
      // facts still come from a walk rather than reading unavailable.
      console.warn("[self-source] the worker could not check the source:", error);
    }
  }
  return readSelfSourceAsync(location);
}

function checkInWorker(location: Location, workerPath: string): Promise<SelfSourceFacts> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: location });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`It exited with ${code} before answering.`)));
  });
}
