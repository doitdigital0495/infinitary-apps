import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { holdsMount } from "./containerFiles";

/** A volume mounted inside container storage is never entered or changed (INA-415). */
describe.runIf(process.platform === "linux")("whether a mount lies at or below a folder", () => {
  it("reads it from the system's own table", async () => {
    // Every Linux system mounts its terminals at /dev/pts.
    expect(await holdsMount("/dev")).toBe(true);
    expect(await holdsMount("/dev/pts")).toBe(true);
    expect(await holdsMount(scratchDir("infinitary-no-mount-"))).toBe(false);
  });
});
