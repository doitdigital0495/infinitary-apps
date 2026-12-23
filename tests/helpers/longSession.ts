import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** A recorded crew session of the Claude client's, nearly all of it tool output, as a long one is. */
const RECORDED = resolve(
  __dirname,
  "../fixtures/replay/handoff-approval/crewmates/8c300001/sessions/8c300001-235a-429d-a3ec-f812f73b4e00.jsonl",
);

/** The recorded session `times` over as one conversation, each entry and call under its own id. */
export function longSession(times: number): string {
  const recorded = readFileSync(RECORDED, "utf8");
  return Array.from({ length: times }, (_, part) =>
    recorded.replace(
      /"(uuid|id|tool_use_id|sourceToolAssistantUUID)":"([^"]+)"/g,
      `"$1":"$2-${part}"`,
    ),
  ).join("");
}
