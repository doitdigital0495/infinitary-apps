import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TaskStatus } from "@shared/tasks";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor, crewmatePlacedDir } from "../paths";
import { TaskService } from "../tasks/taskService";
import { type CallLine, PlacedLedger } from "./placedLedger";
import { loadPlaced, type Placed, type PlacedHome } from "./placedState";

/**
 * What loading a task held on a computer that runs work reads of its kept
 * answers. A closed task loads inside its own close and inside changes to the
 * tasks linked to it, on the main thread, where reading a long task's answers
 * froze the app and could run it out of memory (INA-533).
 */

const report: CallLine = {
  callId: "report-1",
  channel: "inf:work:report",
  after: 6,
  answer: null,
  report: { text: "The footer holds." },
};

function load(status: TaskStatus, keep: (dir: string) => void): { placed: Placed; log: string[] } {
  const paths = appPathsFor(scratchDir("placed-state-"));
  keep(crewmatePlacedDir(paths, "t-footer"));
  const home = {
    paths,
    now: Date.now,
    tasks: { get: () => ({ status }), isClosed: TaskService.isClosed },
  } as unknown as PlacedHome;
  const log: string[] = [];
  const placed = loadPlaced(new Map(), "t-footer", "mac-mini", home, (line) => log.push(line));
  return { placed, log };
}

describe("a placed task's load", () => {
  const unfinished = (dir: string) => new PlacedLedger(dir).keep(report);
  // A folder where the file belongs: any read of the answers fails and says so.
  const unreadable = (dir: string) => mkdirSync(join(dir, "calls.jsonl"), { recursive: true });

  it("takes an unfinished turn's reports for a task still open", () => {
    expect(load("active", unfinished).placed.replays).toEqual([report]);
    expect(load("active", unreadable).log).toEqual([
      expect.stringContaining("could not read t-footer's kept answers"),
    ]);
  });

  it.each(["done", "dropped"] as const)("reads none of a %s task's answers", (status) => {
    expect(load(status, unreadable).log).toEqual([]);
    expect(load(status, unfinished).placed.replays).toEqual([]);
  });
});
