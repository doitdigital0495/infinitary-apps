import type { IntegrationActionSpec } from "../../binding";
import { EBOEKHOUDEN_READS, readActions } from "./reads";
import { EBOEKHOUDEN_WRITES, writeActions } from "./writes";

/** The 45 actions of the approved plan, in the order of their eight groups (docs/integrations.md, "e-Boekhouden"). */
export function eboekhoudenActions(): readonly IntegrationActionSpec[] {
  return [...readActions(), ...writeActions()];
}

export const readNamed = (name: string) => EBOEKHOUDEN_READS.find((read) => read.name === name);
export const writeNamed = (name: string) => EBOEKHOUDEN_WRITES.find((write) => write.name === name);
