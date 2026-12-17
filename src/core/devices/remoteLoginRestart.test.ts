import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkOutcome } from "@shared/remoteLogin";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addChecked,
  closeEach,
  escapeRegExp,
  home,
  otherUser,
  server,
  THEIR_UID,
} from "../../../tests/helpers/remoteLoginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SSH_SERVER_AVAILABLE } from "../../../tests/helpers/sshServer";
import { sshWithStandInCopy } from "../../../tests/helpers/sshStandInCopy";
import { STAND_IN_APP, standInFirstmate } from "../../../tests/helpers/standInFirstmate";

/**
 * Restarting Infinitary on a computer added by its address, over a real SSH
 * server (docs/devices.md, "Restarting"; the captain's ask on INF-7554): the
 * copy kept there is asked to restart its run, checked to be this home's
 * computer, and what it answers is read back as the restart's outcome.
 */

// Real processes: sshd, ssh, tar and openssl, as remoteLoginUpdate.test.ts
// (docs/test-cohorts.md "Budgets").
vi.setConfig({ testTimeout: 15_000 });

afterEach(closeEach);

async function added(restarted: WorkOutcome | "usage" | undefined, keepCopy = true) {
  const sshd = await server();
  const them = otherUser();
  const record = join(scratchDir("infinitary-remote-record-"), "started");
  const bundle = standInFirstmate(record, THEIR_UID, {
    joined: "at-login",
    updated: "running",
    ...(restarted ? { restarted } : {}),
  });
  const ssh = sshWithStandInCopy(sshd.ssh)({ remote: them.env });
  const at = await home({ ssh, bundle });
  const device = await addChecked(at.remote, sshd.address);
  if (keepCopy) cpSync(bundle, join(them.work, "app", STAND_IN_APP), { recursive: true });
  const started = () => (existsSync(record) ? readFileSync(record, "utf8") : "");
  return { at, device, started };
}

describe.runIf(SSH_SERVER_AVAILABLE)(
  "restarting Infinitary on a computer added by its address",
  () => {
    it("asks the copy kept there to restart as this home's computer, and reads restarted", async () => {
      const { at, device, started } = await added({ firstmate: "restarted" });
      expect(await at.remote.restartThere(device)).toBe("restarted");
      const expected = `--home ${at.pairing.identity().pin} --device ${device.id}`;
      expect(started()).toMatch(
        new RegExp(`^started: work restart --from-home ${escapeRegExp(expected)}$`, "m"),
      );
    });

    it("reads a copy from before the restart, which answers its usage, as one to update instead", async () => {
      const { at, device } = await added("usage");
      expect(await at.remote.restartThere(device)).toBe("update-instead");
    });

    it("reads a computer that runs work for another home now as out of reach", async () => {
      const { at, device } = await added({ firstmate: "refused", reason: "other-home" });
      expect(await at.remote.restartThere(device)).toBe("out-of-reach");
    });

    it("reads a computer whose account there is not logged in as not logged in", async () => {
      const { at, device } = await added({ firstmate: "refused", reason: "not-logged-in" });
      expect(await at.remote.restartThere(device)).toBe("not-logged-in");
    });
  },
);
