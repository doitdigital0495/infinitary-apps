import {
  SECRETS_USE_ENDED_LEAD,
  SECRETS_USE_RESTARTED,
} from "../../../src/core/orchestrator/deliveryWakes";
import { SECRETS_COMMAND } from "../../../src/core/secrets/commandWords";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool } from "../providerRequest";

export const CUT_OFF_GOAL = "Upload the release through Secrets on the Mac mini.";
export const CUT_OFF_REPORT = "The second request ran; its output stayed private.";

const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** The wakes in a request that end a use of this crewmate with `state`. */
export const endings = (body: string, state: string) =>
  body
    .split(SECRETS_USE_ENDED_LEAD)
    .slice(1)
    .filter((wake) => new RegExp(`^ [\\w-]+: ${state}\\.`).test(wake));

/**
 * A crewmate on a computer that runs work asks Secrets to run `upload.sh`.
 * When it hears that the home's restart ended that use, it reads the use's
 * status there and asks again under a new id; when the second run completes,
 * it reports. Only the model's choices stand in.
 */
export function askAgainAfterCutOff(cwd: string, reference: string): Scenario {
  return () => {
    let asked = 0;
    const inject = (first: string): ScenarioAnswer => {
      asked += 1;
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `cd ${quote(cwd)} && ${first}${SECRETS_COMMAND} inject --env ${quote(JSON.stringify({ DEPLOY_KEY: reference }))} --reason ${quote(CUT_OFF_GOAL)} --id upload-${asked} -- /bin/sh ${quote(`${cwd}/upload.sh`)}`,
              description: "Upload the release through Secrets",
            },
          },
        ],
      };
    };
    return ({ body, isFirstmate, wantsStream, latestUserTail }) => {
      if (isFirstmate || !wantsStream || !body.includes(CUT_OFF_GOAL)) return undefined;
      if (asked === 0) return inject("");
      const [cutOff] = endings(body, "invalidated").filter((wake) =>
        wake.includes(SECRETS_USE_RESTARTED),
      );
      if (asked === 1 && cutOff) {
        const request = cutOff.trim().split(":")[0];
        return inject(`${SECRETS_COMMAND} status ${request} && `);
      }
      if (endings(body, "completed").length === 0)
        return { text: "The protected run waits; its end arrives as a wake." };
      if (!calledTool(latestUserTail, "report"))
        return {
          calls: [{ name: "report", args: { text: CUT_OFF_REPORT, summary: CUT_OFF_REPORT } }],
        };
      return { text: "Reported the run." };
    };
  };
}
