import { describe, expect, it } from "vitest";
import { judgeResults } from "../scripts/android-journeys";

const file = (tests: number, failures = 0, errors = 0, skipped = 0) =>
  `<?xml version='1.0' encoding='UTF-8' ?>\n<testsuites tests="${tests}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="0.000">\n</testsuites>`;

describe("judgeResults", () => {
  it("passes a result file whose test ran and did not fail", () => {
    expect(judgeResults([file(1)])).toEqual({ passed: true, reason: "" });
  });
  it("fails when the runner lost the emulator and wrote no tests or no file", () => {
    expect(judgeResults([file(0)])).toMatchObject({
      passed: false,
      reason: expect.stringContaining("no test ran"),
    });
    expect(judgeResults([])).toMatchObject({
      passed: false,
      reason: expect.stringContaining("no test ran"),
    });
  });
  it("fails on a failure or error, and when every test was skipped", () => {
    expect(judgeResults([file(1, 1)]).passed).toBe(false);
    expect(judgeResults([file(1, 0, 1)]).passed).toBe(false);
    expect(judgeResults([file(1, 0, 0, 1)]).passed).toBe(false);
  });
  it("fails on a file without counts", () => {
    expect(judgeResults(["<testsuites/>"]).passed).toBe(false);
  });
});
