import { secretHistorySchema, secretQuestionSchema, secretsViewSchema } from "@shared/secrets";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import type { CoreDispatch } from "../dispatcher";

// Always allowed on a Secrets row (`secrets-always-allowed.md`): an older view
// reads the Secrets view strictly and knows neither `grants`, `grantChoices`
// nor the `grant` mark on a history line or on an open question, so it is
// sent none of them.
const olderSecrets = secretsViewSchema
  .omit({ grants: true, grantChoices: true, question: true })
  .extend({
    question: secretQuestionSchema.omit({ grant: true }).strict().nullable().optional(),
    history: secretsViewSchema.shape.history.element.omit({ grant: true }).strict().array(),
  })
  .strict();

async function setup() {
  const base = await integrationKeys().keys.view();
  const secretsView = {
    ...base,
    grants: [
      { id: "grant-1", secret: "staging", projects: ["WEB"], computers: ["home", "work-1"] },
    ],
    grantChoices: {
      projects: [{ key: "WEB", name: "Website" }],
      computers: [
        { id: "home", label: "Studio" },
        { id: "work-1", label: "Workstation" },
      ],
    },
    // A handed-off Always allowed change, placed on the row as a Forget question.
    question: {
      grant: true as const,
      about: { kind: "forget" as const, ref: "staging" },
      title: "Confirm that the crew may always use Staging where you picked.",
      lines: ["Confirm the change below."],
      confirm: { label: "Confirm", pass: "pass-1" },
      keep: { label: "Keep", pass: "pass-2" },
    },
    history: [
      {
        request: "req-1",
        intent: "Run the script",
        reason: "Check the staging build",
        program: "/bin/sh",
        secrets: ["staging"],
        requestedAt: 1_760_000_000_000,
        state: "completed" as const,
        approval: "rule" as const,
        grant: "WEB",
      },
    ],
  };
  secretHistorySchema.parse(secretsView.history[0]);
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:secrets:view") return secretsView;
      throw new Error(`Unexpected request: ${channel}`);
    }) as CoreDispatch,
  });
  return { grant: await at.join(), secretsView };
}

it("sends an older view the Secrets view without Always allowed, and a current view all of it", async () => {
  const { grant, secretsView } = await setup();
  const changes = ["secrets-from-a-view", "web-search-services"];
  const older = await connectClient(grant, { changes });
  const current = await connectClient(grant, { changes: [...changes, "secrets-always-allowed"] });
  const read = await older.invoke("inf:secrets:view", []);
  expect(olderSecrets.safeParse(read).success).toBe(true);
  expect(read.grants).toBeUndefined();
  expect(read.grantChoices).toBeUndefined();
  expect(read.question).not.toHaveProperty("grant");
  expect(read.question?.about).toEqual({ kind: "forget", ref: "staging" });
  expect(read.history[0]).not.toHaveProperty("grant");
  expect(read.history[0]?.approval).toBe("rule");
  expect(secretsViewSchema.parse(await current.invoke("inf:secrets:view", []))).toEqual(
    secretsView,
  );
  await older.close();
  await current.close();
});
