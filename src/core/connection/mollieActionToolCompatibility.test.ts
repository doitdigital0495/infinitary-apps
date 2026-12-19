import {
  type IntegrationsView,
  integrationActionViewSchema,
  integrationsViewSchema,
  integrationViewSchema,
} from "@shared/integrations";
import { MOLLIE_MCP_ADDRESS, MOLLIE_NAME } from "@shared/mollie";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// INA-182 (`mollie-connector`): an older paired view without `mollie-connector`
// reads the Mollie MCP row and its actions strictly without `action.tool`, while
// a view naming `mollie-connector` receives `action.tool` on both replies and pushes.
it("strips action.tool for views without mollie-connector while keeping the Mollie MCP row", async () => {
  const listed: IntegrationsView = {
    integrations: [
      {
        id: "mcp-mollie",
        kind: "mcp",
        name: MOLLIE_NAME,
        account: null,
        health: "ok",
        paused: false,
        runs: MOLLIE_MCP_ADDRESS,
        runsAt: { kind: "address", host: "mcp.mollie.com" },
        signIn: true,
        actions: [
          {
            name: "list_payments",
            label: "list_payments",
            effect: "reads",
            enabled: true,
            rule: "ask",
          },
          {
            name: "create_payment",
            label: "create_payment",
            effect: "changes",
            enabled: false,
            rule: "never",
            tool: "c-ref-1:create_payment@0123456789abcdef",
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
  const baseChanges = ["mcp-command-edit", "integration-sign-in-attempts", "integration-runs-at"];
  const older = await connectClient(grant, { changes: baseChanges });
  const current = await connectClient(grant, {
    changes: [...baseChanges, "mollie-connector"],
  });
  const olderView = integrationsViewSchema.extend({
    integrations: z.array(
      integrationViewSchema
        .extend({
          actions: z.array(integrationActionViewSchema.omit({ tool: true }).strict()),
        })
        .strict(),
    ),
  });
  const asOlder = {
    ...listed,
    integrations: listed.integrations.map((row) => ({
      ...row,
      actions: row.actions.map(({ tool: _tool, ...action }) => action),
    })),
  };

  expect(olderView.parse(await older.invoke("inf:integrations:list", []))).toEqual(asOlder);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);

  at.events.emit("inf:integrations", listed);
  const pushedOlder = await older.push((push) => push.channel === "inf:integrations");
  expect(olderView.parse(pushedOlder.payload)).toEqual(asOlder);
  const pushedCurrent = await current.push((push) => push.channel === "inf:integrations");
  expect(pushedCurrent.payload).toEqual(listed);

  await older.close();
  await current.close();
});
