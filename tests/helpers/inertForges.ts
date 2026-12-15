import type { ComputerForges } from "@shared/signIns";
import type { HeldForges } from "../../src/core/helper/forges";

/**
 * A computer's sign-ins where projects live (`startComputerForges`) that
 * hold none and start none: no GitHub CLI there, and no server that signs in
 * with a key. A test that hands a computer's `startSignIns` its own accounts
 * passes these, so nothing reads this machine's own GitHub CLI or sign-ins.
 */
export function inertForges(
  view: () => ComputerForges = () => ({ signIns: [], hosts: [] }),
): HeldForges {
  return {
    view,
    start: async () => {},
    startBrowser: async () => {},
    signInWithKey: async () => ({ ok: false, problem: "not-server", host: null }),
    signInWithCli: async (host) => ({ ok: false, problem: "missing", host }),
    cancel: () => {},
    setCommitIdentity: () => {
      throw new Error("No hosted connection here.");
    },
    signOut: () => {},
    checkHealth: async () => {},
    close: () => {},
  };
}
