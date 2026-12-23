import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IntegrationCaller } from "../../src/core/integrations/binding";
import {
  type ClickUpIntegrationOptions,
  clickupIntegration,
} from "../../src/core/integrations/providers/clickup/clickupIntegration";
import { IntegrationsService } from "../../src/core/integrations/service";
import { IntegrationSettingsStore } from "../../src/core/integrations/store";
import { fencedSpans } from "../../src/shared/outsideData";
import { clickUpStandIn, NOW, TOKEN } from "./clickupStandIn";
import { integrationKeys } from "./integrationKeys";

export type Asked = {
  refused?: string;
  /** Every word the caller reads. */
  text: string;
  /** ClickUp's answer inside its fence, read back. */
  facts: Record<string, unknown>;
};

/** A ClickUp row on a stand-in with every action always allowed, and `ask`, which calls one as a crewmate does. */
export async function connectedClickUp(options: Pick<ClickUpIntegrationOptions, "localFile"> = {}) {
  const standIn = await clickUpStandIn();
  const root = mkdtempSync(join(tmpdir(), "inf-clickup-actions-"));
  /** Each file an action saved for the task that called it. */
  const saved: { taskId: string; name: string; text: string }[] = [];
  const service = new IntegrationsService({
    bindings: [
      clickupIntegration({
        root,
        keys: integrationKeys().keys,
        baseUrl: standIn.url,
        allowLoopbackBaseUrl: true,
        now: () => NOW,
        changed: () => {},
        sleep: async () => {},
        ...options,
      }),
    ],
    store: new IntegrationSettingsStore(root),
    now: () => NOW,
    files: {
      refusal: () => undefined,
      save: async (taskId, name, bytes) => {
        saved.push({ taskId, name, text: bytes.toString("utf8") });
        return { file: name, path: `/hand-over/${name}` };
      },
    },
  });
  await service.clickup.connect(Buffer.from(TOKEN));
  const row = () => {
    const found = service.view().integrations.find((one) => one.kind === "clickup");
    if (!found) throw new Error("the stand-in's workspace has no row");
    return found;
  };
  const starting = row();
  for (const { name, startsOff } of starting.actions) {
    if (startsOff) service.configure(starting.id, { actions: { [name]: true } });
    service.setRule(starting.id, name, true);
  }
  standIn.seen.length = 0;
  return {
    ...standIn,
    service,
    row,
    /** The row as it was before every action was allowed. */
    starting,
    saved,
    async ask(
      action: string,
      input: unknown,
      caller: IntegrationCaller = { kind: "task", taskId: "task-1" },
    ): Promise<Asked> {
      const answer = await service.call(caller, "ClickUp", action, input);
      const words = fencedSpans(answer.text)[0]?.words;
      return {
        ...(answer.refused ? { refused: answer.refused } : {}),
        text: answer.text,
        facts: words ? JSON.parse(words) : {},
      };
    },
    /** Forgets what was asked and any answer a test gave. */
    forget() {
      standIn.seen.length = 0;
      for (const key of Object.keys(standIn.answers)) delete standIn.answers[key];
    },
    async close() {
      await standIn.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export type ConnectedClickUp = Awaited<ReturnType<typeof connectedClickUp>>;
