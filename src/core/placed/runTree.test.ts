import { describe, expect, it } from "vitest";
import { linuxProcess, type ProcessReading } from "./processResources";
import { RunTree, runMemory } from "./runTree";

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

  it("counts whole resident memory where the table has no shared figure", () => {
    const rows = [leader, { ...shell, sharedBytes: undefined }];
    const owners = new RunTree().owners(rows, [run]);
    expect(runMemory(rows, owners).get("run-a")).toBe(8 * MIB);
  });
});
