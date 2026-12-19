import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { StandInOnePasswordData } from "../../src/core/integrations/providers/onepassword/client";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import type { LaunchedApp } from "./launch";
import type { SecretsJourneyGlobal } from "./secretsHarness";
import { showCard, shownCard } from "./stack";

/**
 * One invented 1Password account and one credential linked from it, as the
 * journeys that carry a link to another home use it. `fixture` is the file the
 * stand-in 1Password reads live (`INFINITARY_STAND_IN_ONEPASSWORD`), which
 * stands for the account itself: both homes of a journey reach the same one.
 */
export const LINKED = {
  label: "Grafana token",
  environment: "Staging",
  token: "ops_invented_e2e_carried_service_account_5127",
  value: "op_invented_e2e_carried_value_8d2f61",
  target: {
    source: "onepassword" as const,
    vaultId: "vault-staging",
    vaultName: "Infinitary Staging",
    itemId: "item-grafana",
    itemName: "Grafana Read-Only",
    fieldId: "field-token",
    fieldName: "credential",
  },
};

export function linkedAccount(): string {
  const path = join(scratchDir("infinitary-linked-account-"), "onepassword.json");
  const data: StandInOnePasswordData = {
    token: LINKED.token,
    vaults: [
      {
        id: LINKED.target.vaultId,
        name: LINKED.target.vaultName,
        items: [
          {
            id: LINKED.target.itemId,
            title: LINKED.target.itemName,
            updatedAt: 1_760_000_000_000,
            fields: [
              { id: LINKED.target.fieldId, label: LINKED.target.fieldName, value: LINKED.value },
            ],
          },
        ],
      },
    ],
  };
  writeFileSync(path, JSON.stringify(data));
  return path;
}

/** Connects the invented account through the window's own call. */
export async function connectAccount(home: LaunchedApp): Promise<void> {
  await home.page.evaluate(
    (token) => window.infinitary.integrations.onepassword.connect({ token }),
    LINKED.token,
  );
}

/** Links the credential on a home that has the account connected; gives its reference. */
export async function linkCredential(home: LaunchedApp): Promise<string> {
  const ref = await home.page.evaluate(async ({ label, environment, target }) => {
    const view = await window.infinitary.secrets.link({ label, environment, target });
    return view.saved?.ref;
  }, LINKED);
  if (!ref) throw new Error("The credential was not linked.");
  return ref;
}

/**
 * Runs a script with the linked credential as `GRAFANA_TOKEN`, allows its card
 * once and gives the ended receipt. The script exits 11 only when the variable
 * holds the value 1Password has, so the value itself never reaches the test.
 */
export async function runWithLinked(home: LaunchedApp, ref: string, id: string) {
  const cwd = realpathSync(scratchDir("infinitary-linked-use-"));
  const script = join(cwd, "check-linked.sh");
  writeFileSync(
    script,
    `#!/bin/sh\n[ "$GRAFANA_TOKEN" = "${LINKED.value}" ] && exit 11\nexit 99\n`,
  );
  chmodSync(script, 0o755);
  const asked = await home.app.evaluate(
    async (_electron, { id, ref, cwd, script }) =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
        .commandFor({ task: "" })
        .inject({
          id,
          reason: "Read the staging dashboard",
          argv: [script],
          cwd,
          env: { GRAFANA_TOKEN: ref },
        }),
    { id, ref, cwd, script },
  );
  expect(asked.state).toBe("waiting");
  const title = SECRET_APPROVAL_CARD_WORDS.titleProgram([LINKED.label], "check-linked.sh");
  // A home that took over has cards of its own waiting, so this one may join behind them.
  await expect
    .poll(() =>
      home.page.evaluate(
        async (title) =>
          (await window.infinitary.cards.list()).some((open) => open.title === title),
        title,
      ),
    )
    .toBe(true);
  await showCard(home.page, title);
  const card = shownCard(home.page, title);
  await card.getByRole("button", { name: SECRETS_WORDS.once, exact: true }).click();
  await expect(card).toHaveCount(0);
  const receipt = () =>
    home.app.evaluate(
      async (_electron, request) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
          .commandFor({ task: "" })
          .status(request),
      asked.request,
    );
  await expect.poll(async () => (await receipt())?.state).not.toMatch(/^(waiting|executing)$/);
  const ended = await receipt();
  return { state: ended?.state, exitCode: ended?.exitCode };
}
