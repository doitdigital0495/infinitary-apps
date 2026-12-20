import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { startEboekhoudenStandIn } from "../helpers/eboekhoudenStandIn";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { runFromSearch } from "./windowKeys";

const API_TOKEN = "eb_invented_e2e_api_token_5521";

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

// Intent: connect e-Boekhouden in Settings -> Integrations with one token field, see a wrong
// token refused with no row, a good token add one row, the API see a
// session started with the token and a bearer read of one ledger to check it, and the token appear in no saved file.
test("e-Boekhouden: a wrong token is refused, a right one adds a row, and the token is kept only hidden", async () => {
  const standIn = await startEboekhoudenStandIn({ apiToken: API_TOKEN });
  const launched = await launchSecrets({ env: { INFINITARY_EBOEKHOUDEN_URL: standIn.url } });
  const { app, page, userDataDir } = launched;
  try {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    await tab.locator('[data-forge-chip="eboekhouden"]').click();
    await expect(tab.locator("[data-eboekhouden-setup]")).toBeVisible();

    await tab.locator("[data-eboekhouden-token]").fill("eb_invented_wrong_token");
    await tab.locator("[data-eboekhouden-submit]").click();
    await expect(tab.locator("[data-eboekhouden-setup]")).toBeVisible();
    await expect(tab.locator("[data-eboekhouden-setup]")).toContainText(
      m.integrationsEboekhoudenErrorRejected(),
    );
    await expect(tab.locator("[data-eboekhouden-setup]")).not.toContainText("Error invoking");
    await expect(tab.locator('[data-integration-row="eboekhouden"]')).toHaveCount(0);

    await tab.locator("[data-eboekhouden-token]").fill(API_TOKEN);
    await tab.locator("[data-eboekhouden-submit]").click();
    const row = tab.locator('[data-integration-row="eboekhouden"]');
    await expect(row).toBeVisible();
    await expect(tab.locator("[data-eboekhouden-setup]")).toHaveCount(0);

    // Replace token opens beside an open Bank form: only the token form stays.
    await tab.locator('[data-forge-chip="bank"]').click();
    await expect(tab.locator("[data-bank-step]")).toBeVisible();
    await row
      .getByRole("button", { name: m.settingsIntegrationsActionsLabel({ name: "e-Boekhouden" }) })
      .click();
    await page.getByRole("menuitem", { name: m.integrationsEboekhoudenReplace() }).click();
    await expect(tab.locator("[data-eboekhouden-setup]")).toBeVisible();
    await expect(tab.locator("[data-bank-step]")).toHaveCount(0);

    expect(standIn.sessions).toContain(API_TOKEN);
    expect(standIn.requests.some((r) => r.method === "GET" && r.path === "/v1/ledger")).toBe(true);
    expect(standIn.requests.some((r) => r.path === "/v1/administration")).toBe(false);

    for (const file of filesUnder(userDataDir)) {
      expect(readFileSync(file).includes(API_TOKEN), file).toBe(false);
    }
  } finally {
    await launched.close();
    await standIn.close();
  }
});
