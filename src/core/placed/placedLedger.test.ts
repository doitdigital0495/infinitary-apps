import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type CallLine, PlacedLedger } from "./placedLedger";

/**
 * The answers the home keeps for a task on a computer that runs work
 * (`calls.jsonl`): only a missing file holds none. One that cannot be read
 * fails whatever reads it, rather than reading as no answer yet (INF-6032).
 */

const answered: CallLine = {
  callId: "progress-kept",
  channel: "inf:work:progress",
  after: 3,
  answer: { ok: true },
};
const refused: CallLine = {
  callId: answered.callId,
  channel: answered.channel,
  after: 4,
  error: "Refused.",
};

const reported: CallLine = {
  callId: "report-kept",
  channel: "inf:work:report",
  after: 3,
  answer: null,
  report: { text: "The footer holds." },
};

function failure(read: () => unknown): string | undefined {
  try {
    read();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
  return undefined;
}

describe("a placed task's kept answers", () => {
  it("holds none before its first answer, and keeps that answer for the next read", () => {
    const dir = join(scratchDir("placed-ledger-"), "placed");
    const ledger = new PlacedLedger(dir);
    expect(ledger.answered(answered.callId)).toBeUndefined();
    expect(ledger.reports()).toEqual([]);
    ledger.keep(answered);
    expect(new PlacedLedger(dir).answered(answered.callId)).toEqual(answered);
  });

  it("fails to answer or keep while its file cannot be read, and answers once it can", () => {
    const dir = scratchDir("placed-ledger-");
    const calls = join(dir, "calls.jsonl");
    // A folder where the file belongs cannot be read on macOS, Linux or Windows.
    mkdirSync(calls);
    const ledger = new PlacedLedger(dir);
    expect(failure(() => ledger.answered(answered.callId))).toBe("EISDIR");
    expect(failure(() => ledger.reports())).toBe("EISDIR");
    expect(failure(() => ledger.keep(refused))).toBe("EISDIR");
    rmSync(calls, { recursive: true });
    writeFileSync(calls, `${JSON.stringify(answered)}\n${JSON.stringify(reported)}\n`);
    expect(ledger.answered(answered.callId)).toEqual(answered);
    expect(ledger.reports()).toEqual([reported]);
  });

  // The home held every live task's kept answers in memory, over 400 MB of
  // them; an answer now stays in its file until its call is asked again.
  it("answers a call asked again from its file, whichever way that file was left", () => {
    const dir = scratchDir("placed-ledger-");
    const calls = join(dir, "calls.jsonl");
    const read: CallLine = {
      callId: 'read "footer"\n',
      channel: "inf:work:tasks",
      after: 5,
      // It names another call the way its own line does, and is longer than one read of the file.
      answer: { callId: answered.callId, text: "Naïve résumé — ✓ ".repeat(80_000) },
    };
    const report: CallLine = {
      callId: "report-1",
      channel: "inf:work:report",
      after: 6,
      answer: null,
      report: { text: "The footer holds.", summary: "Held." },
    };
    writeFileSync(calls, `${JSON.stringify(refused)}\n{"callId":"cut","chan`);
    const ledger = new PlacedLedger(dir);
    for (const line of [read, answered, report]) ledger.keep(line);
    // Another run kept one more, and a stop cut that line's newline alone.
    appendFileSync(calls, JSON.stringify({ ...report, callId: "report-2" }));
    for (const each of [ledger, new PlacedLedger(dir)]) {
      expect(each.answered(read.callId)).toEqual(read);
      // Kept twice, a call has its newest answer.
      expect(each.answered(answered.callId)).toEqual(answered);
      expect(each.answered(report.callId)).toEqual(report);
      expect(each.answered("cut")).toBeUndefined();
    }
    expect(new PlacedLedger(dir).answered("report-2")).toEqual({ ...report, callId: "report-2" });
    // Only its file holds an answer: what the file says now is what a call gets.
    const cleared = { ...answered, answer: { ok: false } };
    writeFileSync(calls, `${JSON.stringify(cleared)}\n`);
    expect(ledger.answered(answered.callId)).toEqual(cleared);
  });

  // A restart here gives an unfinished turn its reports again (docs/helper.md, "Work requests").
  it("finds each report's newest answer among the other answers, however long its line", () => {
    const dir = scratchDir("placed-ledger-");
    const calls = join(dir, "calls.jsonl");
    // Longer than one piece of the file, with characters of more than one byte.
    const long: CallLine = {
      ...reported,
      callId: "report-long",
      report: { text: "Naïve résumé — ✓ ".repeat(80_000) },
    };
    const again: CallLine = { ...reported, after: 9 };
    // Another call whose answer says the word a report is found by.
    const mentions: CallLine = { ...answered, answer: { kind: "report", report: "weekly" } };
    writeFileSync(
      calls,
      [reported, mentions, long, again].map((line) => `${JSON.stringify(line)}\n`).join(""),
    );
    expect(new PlacedLedger(dir).reports()).toEqual([again, long]);
  });

  // Read as never answered, the call would be done a second time.
  it("fails a call it knows it answered when its file no longer holds the answer", () => {
    const dir = scratchDir("placed-ledger-");
    const ledger = new PlacedLedger(dir);
    ledger.keep(answered);
    rmSync(join(dir, "calls.jsonl"));
    expect(() => ledger.answered(answered.callId)).toThrow(
      "can no longer read the answer it kept for this call",
    );
    expect(ledger.answered("never-asked")).toBeUndefined();
  });

  // Windows has no write-only file, and root reads any file.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps no refusal over an answer it could not read",
    () => {
      const dir = scratchDir("placed-ledger-");
      const calls = join(dir, "calls.jsonl");
      writeFileSync(calls, `${JSON.stringify(answered)}\n`);
      chmodSync(calls, 0o200);
      const ledger = new PlacedLedger(dir);
      try {
        expect(failure(() => ledger.answered(answered.callId))).toBe("EACCES");
        expect(failure(() => ledger.keep(refused))).toBe("EACCES");
      } finally {
        chmodSync(calls, 0o600);
      }
      expect(readFileSync(calls, "utf8")).toBe(`${JSON.stringify(answered)}\n`);
      expect(ledger.answered(answered.callId)).toEqual(answered);
    },
  );
});
