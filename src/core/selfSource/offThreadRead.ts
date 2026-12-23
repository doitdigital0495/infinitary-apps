import { Worker } from "node:worker_threads";
import { readSelfSourceAsync, type SelfSourceFacts, selfSourceStamp } from "./resolve";

type Location = Parameters<typeof readSelfSourceAsync>[0];

/** Reads whose walk has not started yet, by the stamp each was asked under. */
const gathering = new Map<string, Promise<SelfSourceFacts>>();

/**
 * The app's source facts, checked file by file off the main thread: what a
 * conversation's opening and the first mate's turns read
 * (docs/architecture.md, "Self-source"). Callers that ask under the same
 * stamp before their walk starts share it. A walk that has started takes no
 * more callers: it may already have passed a file lost since, and the stamp
 * does not show that, so every opening's facts come from a walk that started
 * after it asked. `workerPath` is the built `selfSourceWorker` entry; without one,
 * as in a script or a test, the walk runs in this thread, a bounded number
 * of files at a time.
 */
export function readSelfSourceOffThread(
  location: Location,
  workerPath: string | undefined,
): Promise<SelfSourceFacts> {
  const stamp = selfSourceStamp(location);
  const gathered = gathering.get(stamp);
  if (gathered) return gathered;
  // A worker that fails after its walk started seals again, when a later
  // caller's walk may already be gathering under the same stamp.
  const seal = () => {
    if (gathering.get(stamp) === walk) gathering.delete(stamp);
  };
  const walk = check(location, workerPath, seal);
  gathering.set(stamp, walk);
  return walk;
}

/** Calls `seal` before any file is checked, and never before it first yields. */
async function check(
  location: Location,
  workerPath: string | undefined,
  seal: () => void,
): Promise<SelfSourceFacts> {
  if (workerPath) {
    try {
      return await checkInWorker(location, workerPath, seal);
    } catch (error) {
      // A thread that could not run says nothing about the source, so the
      // facts still come from a walk rather than reading unavailable.
      console.warn("[self-source] the worker could not check the source:", error);
    }
  } else await undefined;
  seal();
  return readSelfSourceAsync(location);
}

function checkInWorker(
  location: Location,
  workerPath: string,
  seal: () => void,
): Promise<SelfSourceFacts> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: location });
    worker.once("online", () => {
      seal();
      worker.postMessage("walk");
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`It exited with ${code} before answering.`)));
  });
}
