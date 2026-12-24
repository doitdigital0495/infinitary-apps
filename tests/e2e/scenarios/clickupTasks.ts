import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { LIST, TASK } from "../../helpers/clickupStandIn";
import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate reads ClickUp's short list, reads one task and archives it,
 * first naming a List the task is not in (`integrations-clickup.spec.ts`),
 * all in one shell whose output goes to the file the brief names. The shell
 * runs in the background: a waiting one answers within three seconds, and a
 * command past that keeps its answer for the next command, which never comes.
 */
export const CLICKUP_TASKS_MARKER = "put the finished ClickUp task away and write what you read to";

const call = (action: string, input: object) =>
  `call ClickUp ${action} '${JSON.stringify(input)}' --reason 'Put the finished task away.'`;

/** Each command in order; the transcript opens each answer with `$ ` and its words. */
export const CLICKUP_TASKS_COMMANDS = {
  show: "show ClickUp",
  one: "show ClickUp archive_task",
  read: call("get_task", { task_id: TASK }),
  elsewhere: call("archive_task", { task_id: TASK, list_id: "555" }),
  delete: call("delete_task", { task_id: TASK, list_id: LIST }),
  archive: call("archive_task", { task_id: TASK, list_id: LIST }),
} as const;

const script = (file: string) =>
  `{ ${Object.entries(CLICKUP_TASKS_COMMANDS)
    .map(([name, args]) => `echo '$ ${name}'; ${INTEGRATIONS_COMMAND} ${args} || true`)
    .join("; ")}; } > '${file}' 2>&1`;

export const clickupTasks: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    const file = new RegExp(`${CLICKUP_TASKS_MARKER} ([^\\s"\\\\]+)`).exec(body)?.[1];
    if (isFirstmate || !wantsStream || !file) return undefined;
    if (calledTool(body, "report")) return { text: "The task is archived." };
    if (!calledTool(body, "bash"))
      return { calls: [{ name: "bash", args: { command: script(file), background: true } }] };
    if (browserShellMessages(providerMessages(body)).pending)
      return { text: "The integrations command is still running." };
    return {
      calls: [
        {
          name: "report",
          args: { text: "Archived the finished task.", summary: "The task is archived." },
        },
      ],
    };
  };
