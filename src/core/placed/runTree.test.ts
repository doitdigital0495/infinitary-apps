import { describe, expect, it } from "vitest";
import { linuxProcess, type ProcessReading, withProportional } from "./processResources";
import { RunTree, runMeasure, runMemory } from "./runTree";

// Intent (MIKO-167 part fork-whole-tree-peak): a heavy run's measured memory covers every
// process the run started, not only its process group; a process belongs to one run.
// Fixture: a full check measured on a Linux work computer: the run's leader (group 5000) runs
// a shell, which starts `timeout` (its own group) and a database started with setsid (its own
// group and session), whose server and workers share one block of memory.
const PAGE = 4096;
const MIB = 1024 * 1024;

/** A row as the Linux table reads it from /proc stat and statm. */
function proc(
  pid: number,
  parent: number,
  group: number,
  born: number,
  residentMib: number,
  sharedMib = 0,
): ProcessReading {
  // Fields after the name: state, parent, group, session, then zeros to starttime (index 19).
  const fields = ["S", parent, group, group, ...Array<number>(15).fill(0), born, 0];
  const stat = `${pid} (x) ${fields.join(" ")}`;
  const statm = `0 ${(residentMib * MIB) / PAGE} ${(sharedMib * MIB) / PAGE} 0 0 0 0`;
  const row = linuxProcess(pid, stat, statm, PAGE, 100, 1_000_000);
  if (!row) throw new Error("the fixture row parses");
  return row;
}

const run = { id: "run-a", pid: 5000, started: "linux:100" };
const leader = proc(5000, 4900, 5000, 100, 3);
const shell = proc(5001, 5000, 5000, 101, 5);

describe("the processes a run owns", () => {
  it("counts a child that started its own group and session", () => {
    const rows = [leader, shell, proc(5100, 5001, 5100, 110, 400)];
    const owners = new RunTree().owners(rows, [run]);
    expect(owners.get(5100)).toBe("run-a");
    expect(runMemory(rows, owners).get("run-a")).toBe(408 * MIB);
  });

  it("counts a child behind timeout, which makes its own group", () => {
    const rows = [
      leader,
      shell,
      proc(5200, 5001, 5200, 120, 2),
      proc(5201, 5200, 5200, 121, 250),
      proc(5202, 5201, 5202, 122, 60),
    ];
    const owners = new RunTree().owners(rows, [run]);
    expect([5200, 5201, 5202].map((pid) => owners.get(pid))).toEqual(["run-a", "run-a", "run-a"]);
  });

  it("keeps a child that was reparented to init after its parent exited", () => {
    const tree = new RunTree();
    const child = proc(5300, 5001, 5300, 130, 900);
    expect(tree.owners([leader, shell, child], [run]).get(5300)).toBe("run-a");
    const orphan = proc(5300, 1, 5300, 130, 900);
    expect(tree.owners([leader, orphan], [run]).get(5300)).toBe("run-a");
  });

  it("does not give a reused process number to the run that held it before", () => {
    const tree = new RunTree();
    tree.owners([leader, shell, proc(5300, 5001, 5300, 130, 900)], [run]);
    const stranger = proc(5300, 1, 5300, 999, 70);
    expect(tree.owners([leader, stranger], [run]).has(5300)).toBe(false);
  });

  it("does not follow a parent number that now belongs to a younger program", () => {
    const child = proc(5400, 6000, 5400, 140, 80);
    const youngerParent = proc(6000, 5001, 6000, 500, 10);
    const owners = new RunTree().owners([leader, shell, youngerParent, child], [run]);
    expect(owners.get(6000)).toBe("run-a");
    expect(owners.has(5400)).toBe(false);
  });

  it("rejects a parent number reused one start tick after the child, which a whole second would allow", () => {
    const child = proc(5400, 6000, 5400, 140, 80);
    const reused = proc(6000, 5001, 6000, 141, 10);
    expect(new RunTree().owners([leader, shell, reused, child], [run]).has(5400)).toBe(false);
  });

  it("attributes a child whose parent only the window's first table shows", () => {
    const tree = new RunTree();
    const child = proc(5500, 5001, 5500, 150, 600);
    tree.seed([leader, shell, child], [run]);
    // By the newest table the shell is gone and the child belongs to init.
    const orphan = proc(5500, 1, 5500, 150, 600);
    expect(tree.owners([leader, orphan], [run]).get(5500)).toBe("run-a");
  });

  it("gives a process to one run only, the one whose group it is in", () => {
    const other = { id: "run-b", pid: 7000, started: "linux:200" };
    const rows = [
      leader,
      proc(7000, 4900, 7000, 200, 3),
      proc(7001, 5000, 7000, 201, 50), // a child of run-a that joined run-b's group
    ];
    const owners = new RunTree().owners(rows, [run, other]);
    expect(owners.get(7001)).toBe("run-b");
    expect(runMemory(rows, owners).get("run-a")).toBe(3 * MIB);
  });

  it("ignores a group whose leader number was reused by another program", () => {
    const reborn = proc(5000, 4900, 5000, 777, 3);
    const owners = new RunTree().owners([reborn, proc(5001, 5000, 5000, 778, 5)], [run]);
    expect(owners.size).toBe(0);
  });
});

describe("a run's resident memory", () => {
  it("counts a database's shared block once", () => {
    // Server and four workers each show 300 MiB resident, of which 250 MiB is the shared block.
    const rows = [
      leader,
      proc(5100, 5000, 5100, 110, 300, 250),
      ...[1, 2, 3, 4].map((n) => proc(5100 + n, 5100, 5100, 110 + n, 300, 250)),
    ];
    const owners = new RunTree().owners(rows, [run]);
    expect(runMemory(rows, owners).get("run-a")).toBe((3 + 5 * 50 + 250) * MIB);
  });

  it("counts independent shared allocations separately once their proportional memory is read", () => {
    // Four programs each map their own 1 GiB block: statm's shared figure alone cannot tell them apart.
    const rows = [
      { ...leader, proportionalBytes: 3 * MIB },
      ...[1, 2, 3, 4].map((n) => ({
        ...proc(5100 + n, 5000, 5100 + n, 110 + n, 1100, 1024),
        proportionalBytes: 1100 * MIB,
      })),
    ];
    const owners = new RunTree().owners(rows, [run]);
    expect(runMemory(rows, owners).get("run-a")).toBe((3 + 4 * 1100) * MIB);
  });

  it("estimates the whole run when any program's proportional memory was not read", () => {
    // Mixing would count the shared 250 MiB block in the read program's share and again in the estimate.
    const read = { ...proc(5101, 5000, 5101, 111, 300, 250), proportionalBytes: 140 * MIB };
    const rows = [leader, read, proc(5102, 5000, 5102, 112, 300, 250)];
    const owners = new RunTree().owners(rows, [run]);
    const measure = runMeasure(rows, owners).get("run-a");
    expect(measure).toEqual({ bytes: (3 + 50 + 50 + 250) * MIB, basis: "estimate" });
  });

  it("lets an exited program's missing proportional figure leave the run's basis alone", () => {
    const zombie = { ...proc(5103, 5000, 5103, 113, 0), exited: true };
    const rows = [{ ...leader, proportionalBytes: 3 * MIB }, zombie];
    const owners = new RunTree().owners(rows, [run]);
    expect(runMeasure(rows, owners).get("run-a")).toEqual({
      bytes: 3 * MIB,
      basis: "proportional",
    });
  });

  it("counts whole resident memory where the table has no shared figure", () => {
    const rows = [leader, { ...shell, sharedBytes: undefined }];
    const owners = new RunTree().owners(rows, [run]);
    expect(runMemory(rows, owners).get("run-a")).toBe(8 * MIB);
  });
});

describe("a proportional figure's join", () => {
  // Intent: a figure read for one program never lands on another that reuses its process number.
  it("takes a figure for the same number and birth stamp only", () => {
    const figures = new Map([["5000:linux:100", 700 * MIB]]);
    expect(withProportional(proc(5000, 4900, 5000, 100, 800), figures).proportionalBytes).toBe(
      700 * MIB,
    );
    expect(
      withProportional(proc(5000, 1, 5000, 101, 800), figures).proportionalBytes,
    ).toBeUndefined();
  });
});
