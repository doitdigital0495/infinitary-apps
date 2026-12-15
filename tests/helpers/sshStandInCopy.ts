import { FIRSTMATE_PACKAGE_BIN, UBUNTU_PACKAGE_BIN } from "../../src/core/devices/ubuntuPackage";
import type { SshServer } from "./sshServer";

/** A loopback SSH session's scratch HOME still sees the runner's installed package. */
export function sshWithStandInCopy(ssh: SshServer["ssh"]): SshServer["ssh"] {
  if (process.platform !== "linux") return ssh;
  return (options) =>
    ssh({
      ...options,
      programs: {
        ...options?.programs,
        [UBUNTU_PACKAGE_BIN]: "/dev/null/infinitary",
        [FIRSTMATE_PACKAGE_BIN]: "/dev/null/firstmate-3000",
      },
    });
}
