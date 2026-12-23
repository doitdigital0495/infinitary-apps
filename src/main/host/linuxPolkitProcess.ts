import { polkitPort, servePolkit } from "./linuxPolkitHelper";
import { systemPolkit } from "./linuxPolkitProbe";

servePolkit(polkitPort(), systemPolkit());
