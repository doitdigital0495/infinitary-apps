/** What a task's own commands reach of its computer's load line (`LoadLine.forTask`), and the shapes a claim carries each way. */
import type { LoadAskSource, LoadRun, LoadSnapshot, LoadSuggestion } from "@shared/load";
import type { JobStop } from "../jobs/jobManager";
import type { LoadCancel, LoadPeak, LoadReceipt } from "./loadRunCalls";

/**
 * `caller` is the wrapper's own caller where the system cannot say who
 * started the leader: on Windows the leader's parent reads as none, so the
 * wrapper names the outer program it was started by (docs/heavy-runs.md, "On Windows").
 */
export type LoadClaim = {
  pid: number;
  demand: { cpu: number; memoryBytes?: number };
  kind?: string;
  parent?: string;
  caller?: number;
};
/**
 * A claim's answer: its run, or, when the process table could not be read
 * and the caller holds no verified place, a wait with no hold that the
 * wrapper answers by asking again (INF-3192). It grants nothing.
 */
export type LoadClaimAnswer =
  | (LoadRun & {
      large?: LoadLarge;
      kind?: string;
      askSource?: LoadAskSource;
      suggestedRuns?: number;
    })
  | { id?: undefined; state: "waiting"; ahead: number; reason: "unavailable" };
/**
 * A waiting run whose ask is more than half of what this computer gives one
 * run with nothing else running (INF-10863): that room, for each amount the
 * ask takes over half of. Such a run starts only when the line is nearly
 * empty, and once its passing window ends nothing starts behind it, so its
 * wrapper warns the caller, who alone knows whether the run can use less.
 */
export type LoadLarge = { cpu?: number; memoryBytes?: number; windowMs?: number };
/**
 * What lets the line keep a repeated claim until its run changes: `signal`
 * ends the wait early, answering what the claim first found, and
 * `permitted` says whether the task still has its command once the wait ends.
 */
export type ClaimHold = { signal?: AbortSignal; permitted?: () => boolean };
/** A task's own run as its shell finds it: its hold, state and group leader's process number. */
export type LoadGroup = { id: string; state: "waiting" | "running"; pid: number };
export type TaskLoad = {
  receipt: (input: LoadReceipt, permitted?: () => boolean) => Promise<void>;
  claim: (input: LoadClaim, hold?: ClaimHold) => Promise<LoadClaimAnswer>;
  read: () => LoadSnapshot;
  groups: () => LoadGroup[];
  cancel: (hold: string) => Promise<LoadCancel>;
  /** The peak of this task's run whose recorded caller is this live process. */
  peak: (caller: number) => Promise<LoadPeak>;
  /** Learned memory suggestion for a named run kind on this computer, capped to its max; undefined when fewer than 5 runs exist. */
  suggest?: (kind: string) => (LoadSuggestion & { capped?: boolean }) | undefined;
  /** Marks holds of this task in the given verified process groups as cancelled before a background-job stop signals them. */
  markCancelledGroups?: (groups: readonly { id: number; started?: string }[]) => void;
  /**
   * Stops one of this task's own background jobs by its id
   * (`JobManager.stopOwned`), on the computer whose shell runs it; none
   * when the job is another task's or has ended. Absent where no job
   * manager runs this task's shell.
   */
  stopJob?: (jobId: string) => Promise<JobStop | undefined>;
};
