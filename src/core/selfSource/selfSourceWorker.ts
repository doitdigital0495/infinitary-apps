import { parentPort, workerData } from "node:worker_threads";
import { readSelfSource } from "./resolve";

/**
 * One whole check of the app's own source, on a thread of its own
 * (`./offThreadRead.ts`). It walks synchronously: nothing else runs on this
 * thread, and the asynchronous walk takes about three times as long here and
 * fills the filesystem thread pool the app's other reads share. It waits to
 * be told to walk, so the main thread first stops adding callers to it.
 */
parentPort?.once("message", () => parentPort?.postMessage(readSelfSource(workerData)));
