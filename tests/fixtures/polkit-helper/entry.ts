import { polkitPort, servePolkit } from "../../../src/main/host/linuxPolkitHelper";
import { type PolkitPrograms, systemPolkit } from "../../../src/main/host/linuxPolkitProbe";

// The app's own process (src/main/host/linuxPolkitProcess.ts), reading a test's stand-ins.
servePolkit(
  polkitPort(),
  systemPolkit(JSON.parse(process.env.POLKIT_STAND_INS ?? "") as PolkitPrograms),
);
