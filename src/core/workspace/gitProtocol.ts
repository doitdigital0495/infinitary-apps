/** What passes between `gitProcess.ts` and the process that starts git for it. */
import type { GitRunOptions } from "./gitRun";

export type GitParentMessage =
  | ({ type: "run"; id: number; file: string; args: readonly string[] } & GitRunOptions)
  | { type: "abort"; id: number };

export type GitChildMessage =
  | { type: "started"; id: number; pid: number | undefined }
  | { type: "done"; id: number; stdout: string }
  /** `aborted`: the parent's abort is what failed it, so the parent words that error. */
  | { type: "failed"; id: number; aborted: boolean; error: GitFailure };

/** An error as data: a message port keeps no error's own fields. */
export type GitFailure = { name: string; message: string; fields: Record<string, unknown> };
