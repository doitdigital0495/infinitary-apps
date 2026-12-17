import {
  type IntegrationsView,
  integrationsViewSchema,
  integrationViewSchema,
} from "@shared/integrations";
import { secretHistorySchema, secretMetadataSchema, secretsViewSchema } from "@shared/secrets";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import type { CoreDispatch } from "../dispatcher";

// 1Password linked credentials (`secrets-onepassword.md`):
// an older view reads integration kinds strictly and does not know about
// `onepassword` connections, `onepassword` addable entries, `onepasswordConnected`,
// or `linked` fields on Secrets entries and history.

const olderIntegrationsView = integrationsViewSchema.extend({
  integrations: z.array(integrationViewSchema.omit({ onepassword: true }).strict()),
});

const olderSecrets = secretsViewSchema
  .omit({ onepasswordConnected: true })
  .extend({
    entries: z.array(secretMetadataSchema.omit({ linked: true }).strict()),
    history: z.array(secretHistorySchema.omit({ linked: true }).strict()),
  })
  .strict();

async function setup() {
  const listed: IntegrationsView = {
    integrations: [
      {
        id: "github-main",
        kind: "github",
        name: "GitHub",
        account: "octocat",
        health: "ok",
        paused: false,
        actions: [],
      },
      {
        id: "onepassword",
        kind: "onepassword",
        name: "1Password",
        account: "Dev, Staging",
        health: "ok",
        paused: false,
        actions: [],
        onepassword: {
          vaults: [
            { id: "v-1", name: "Dev", writable: true },
            { id: "v-2", name: "Staging", writable: false },
          ],
          canWrite: true,
          multiVault: true,
        },
      },
    ],
    addable: [
      { kind: "google", name: "Google" },
      { kind: "onepassword", name: "1Password" },
    ],
  };
  const secrets = integrationKeys();
  const baseView = await secrets.keys.view();
  const secretsView = {
    ...baseView,
    onepasswordConnected: true,
    entries: [
      ...baseView.entries,
      {
        ref: "prod-api-key",
        label: "Prod API key",
        version: 1,
        revision: "a".repeat(64),
        updatedAt: 1_760_000_000_000,
        environment: "staging",
        lastRequest: 0,
        linked: {
          source: "onepassword" as const,
          connection: "onepassword",
          vaultName: "Dev",
          itemName: "Acme API",
          fieldName: "credential",
        },
      },
    ],
    history: [
      {
        request: "req-1",
        intent: "Call API",
        reason: "Check status",
        program: "curl",
        secrets: ["prod-api-key"],
        requestedAt: 1_760_000_000_000,
        state: "completed" as const,
        linked: [
          {
            ref: "prod-api-key",
            source: "onepassword" as const,
            vaultId: "v-1",
            vaultName: "Dev",
            itemId: "i-1",
            itemName: "Acme API",
            fieldId: "f-1",
            fieldName: "credential",
            itemUpdatedAt: 1_760_000_000_000,
          },
        ],
      },
    ],
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return listed;
      if (channel === "inf:secrets:view") return secretsView;
      throw new Error(`Unexpected request: ${channel}`);
    }) as CoreDispatch,
  });
  return { grant: await at.join(), listed, secretsView };
}

it("hides 1Password connections and addable chip from older views", async () => {
  const { grant, listed } = await setup();
  const changes = ["mcp-command-edit", "integration-sign-in-attempts", "integration-runs-at"];
  const older = await connectClient(grant, { changes });
  const current = await connectClient(grant, { changes: [...changes, "secrets-onepassword"] });
  const read = olderIntegrationsView.parse(await older.invoke("inf:integrations:list", []));
  expect(read.integrations.map((row) => row.id)).toEqual(["github-main"]);
  expect(read.addable.map((row) => row.kind)).toEqual(["google"]);
  expect(integrationsViewSchema.parse(await current.invoke("inf:integrations:list", []))).toEqual(
    listed,
  );
  await older.close();
  await current.close();
});

it("strips 1Password linked fields from Secrets for older views", async () => {
  const { grant, secretsView } = await setup();
  const older = await connectClient(grant, {
    changes: ["secrets-from-a-view", "web-search-services"],
  });
  const current = await connectClient(grant, {
    changes: ["secrets-from-a-view", "web-search-services", "secrets-onepassword"],
  });
  const read = await older.invoke("inf:secrets:view", []);
  expect(olderSecrets.safeParse(read).success).toBe(true);
  expect(read.onepasswordConnected).toBeUndefined();
  expect(read.entries[0]?.linked).toBeUndefined();
  expect(read.history[0]?.linked).toBeUndefined();
  expect(secretsViewSchema.parse(await current.invoke("inf:secrets:view", []))).toEqual(
    secretsView,
  );
  await older.close();
  await current.close();
});
