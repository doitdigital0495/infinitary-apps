import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate works on one Drive file through the Google row
 * (`integrations-google.spec.ts`): it reads the file's details, tries the
 * trash, which is off, then shares the file and asks for access to another, all in one shell whose output goes to the
 * file the brief names after the marker.
 */
export const GOOGLE_CREW_MARKER = "hand the shot list to Lena and write what Google said to";
export const GOOGLE_CREW_REASON = "Lena checks the shot list before the shoot.";
export const GOOGLE_CREW_FILE = "1DoCsHoTlIsT";
export const GOOGLE_CREW_CLOSED_FILE = "1NoTmInEyEt";
export const GOOGLE_CREW_GUEST = "lena@ortiz-studio.com";

const call = (action: string, input: object) =>
  `call Google ${action} '${JSON.stringify(input)}' --reason '${GOOGLE_CREW_REASON}'`;

/** Each command in order; the transcript opens each answer with `$ ` and its words. */
export const GOOGLE_CREW_COMMANDS = {
  details: call("read_file_details", { id: GOOGLE_CREW_FILE }),
  trash: call("trash_file", { id: GOOGLE_CREW_FILE }),
  share: call("share_file", {
    id: GOOGLE_CREW_FILE,
    email: GOOGLE_CREW_GUEST,
    role: "commenter",
  }),
  access: call("request_access", { id: GOOGLE_CREW_CLOSED_FILE, role: "reader" }),
} as const;

const script = (file: string) =>
  Object.entries(GOOGLE_CREW_COMMANDS)
    .map(([name, args]) => `echo '$ ${name}'; ${INTEGRATIONS_COMMAND} ${args} || true`)
    .join("; ")
    .replace(/^/, "{ ")
    .concat(`; } > '${file}' 2>&1`);

export const googleCrew: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    const file = new RegExp(`${GOOGLE_CREW_MARKER} ([^\\s"\\\\]+)`).exec(body)?.[1];
    if (isFirstmate || !wantsStream || !file) return undefined;
    if (calledTool(body, "report")) return { text: "The share waits on the captain." };
    if (!calledTool(body, "bash"))
      return { calls: [{ name: "bash", args: { command: script(file) } }] };
    if (browserShellMessages(providerMessages(body)).pending)
      return { text: "The integrations command is still running." };
    return {
      calls: [
        {
          name: "report",
          args: { text: "Read the shot list; the share waits.", summary: "The share waits." },
        },
      ],
    };
  };
