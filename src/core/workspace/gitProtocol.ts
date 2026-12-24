/** What passes between `gitProcess.ts` and the process that starts git for it. */
import type { GitRunOptions } from "./gitRun";

export type GitParentMessage =
  | ({
      type: "run";
      id: number;
      file: string;
      args: readonly string[];
      /** Stdout comes back in `chunk` messages, one for each `more`. */
      streamed: boolean;
    } & GitRunOptions)
  /** The app can now end what this run starts: start it. */
  | { type: "go"; id: number }
  | { type: "abort"; id: number }
  | { type: "more"; id: number };

export type GitChildMessage =
  | { type: "started"; id: number; pid: number | undefined }
  /** Nothing can hold this run back (`gateFor`): the app is to start it itself. */
  | { type: "ungated"; id: number }
  /** A Buffer as the port carries it: bytes under Electron, its JSON form under `fork`. */
  | { type: "chunk"; id: number; chunk: Uint8Array }
  | { type: "done"; id: number; stdout: string }
  /** `aborted`: the parent's abort is what failed it, so the parent words that error. */
  | { type: "failed"; id: number; aborted: boolean; error: GitFailure };

/** An error as data: a message port keeps no error's own fields. */
export type GitFailure = { name: string; message: string; fields: Record<string, unknown> };
