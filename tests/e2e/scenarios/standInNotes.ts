import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate reads the stand-in's list, its actions and one action, then
 * calls its notes by the names a script from before the split uses
 * (`integration-groups.spec.ts`), all in one shell whose output goes to the
 * file the brief names after the marker.
 */
export const STAND_IN_NOTES_MARKER = "tidy the stand-in notes and write what you read to";
export const STAND_IN_NOTES_REASON = "Rename the packing note you asked about.";

const call = (action: string, input: object) =>
  `call stand-in ${action} '${JSON.stringify(input)}' --reason '${STAND_IN_NOTES_REASON}'`;

/** Each command in order; the transcript opens each answer with `$ ` and its words. */
export const STAND_IN_NOTES_COMMANDS = {
  list: "",
  show: "show stand-in",
  one: "show stand-in rename_note",
  read: call("read_notes", { note: "Packing" }),
  comment: call("share_notes", { note: "Packing", say: "Done" }),
  unclear: call("change_notes", { note: "Packing" }),
  rename: call("change_notes", { do: "rename", note: "Packing", to: "Luggage" }),
} as const;

const script = (file: string) =>
  Object.entries(STAND_IN_NOTES_COMMANDS)
    .map(([name, args]) => `echo '$ ${name}'; ${INTEGRATIONS_COMMAND} ${args} || true`)
    .join("; ")
    .replace(/^/, "{ ")
    .concat(`; } > '${file}' 2>&1`);

export const standInNotes: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    const file = new RegExp(`${STAND_IN_NOTES_MARKER} ([^\\s"\\\\]+)`).exec(body)?.[1];
    if (isFirstmate || !wantsStream || !file) return undefined;
    if (calledTool(body, "report")) return { text: "The rename waits on the captain." };
    if (!calledTool(body, "bash"))
      return { calls: [{ name: "bash", args: { command: script(file) } }] };
    if (browserShellMessages(providerMessages(body)).pending)
      return { text: "The integrations command is still running." };
    return {
      calls: [
        {
          name: "report",
          args: { text: "Read the notes; the rename waits.", summary: "The rename waits." },
        },
      ],
    };
  };
