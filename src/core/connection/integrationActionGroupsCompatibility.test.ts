import {
  type IntegrationsView,
  integrationActionViewSchema,
  integrationsViewSchema,
  integrationViewSchema,
} from "@shared/integrations";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Source: AGENTS.md, "A new feature works in every setup": a paired window built before the
// groups reads its integrations strictly, so it is sent no field it cannot read
// (`integration-action-groups.md`).
it("sends an older view its actions without their group, on a reply and a push", async () => {
  const listed: IntegrationsView = {
    integrations: [
      {
        id: "planner",
        kind: "clickup",
        name: "Planner",
        account: "Studio",
        health: "ok",
        paused: false,
        actions: [
          {
            name: "delete_task",
            label: "Delete a task",
            effect: "changes",
            enabled: false,
            rule: "never",
            group: { id: "change_tasks", label: "Change tasks" },
            startsOff: true,
          },
        ],
      },
    ],
    addable: [],
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return listed;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  // What a view built just before the groups lists of the changes an integrations row passes through.
  const before = [
    "mcp-command-edit",
    "integration-sign-in-attempts",
    "integration-runs-at",
    "mollie-connector",
    "clickup-integration",
  ];
  const older = await connectClient(grant, { changes: before });
  const current = await connectClient(grant, { changes: [...before, "integration-action-groups"] });
  const olderView = integrationsViewSchema.extend({
    integrations: z.array(
      integrationViewSchema
        .extend({
          actions: z.array(
            integrationActionViewSchema.omit({ group: true, startsOff: true }).strict(),
          ),
        })
        .strict(),
    ),
  });
  const plain = {
    name: "delete_task",
    label: "Delete a task",
    effect: "changes",
    enabled: false,
    rule: "never",
  };

  const read = olderView.parse(await older.invoke("inf:integrations:list", []));
  expect(read.integrations.map((row) => row.actions)).toEqual([[plain]]);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);

  at.events.emit("inf:integrations", listed);
  const pushed = await older.push((push) => push.channel === "inf:integrations");
  expect(olderView.parse(pushed.payload).integrations[0]?.actions).toEqual([plain]);
  const whole = await current.push((push) => push.channel === "inf:integrations");
  expect(whole.payload).toEqual(listed);

  await older.close();
  await current.close();
});
