import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { startEboekhoudenStandIn } from "../helpers/eboekhoudenStandIn";
import { openActionGroups } from "./integrationActions";
import { resizeWindow } from "./layout";
import { heroShot } from "./pictures";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch, typeToOption } from "./windowKeys";

const API_TOKEN = "eb_invented_e2e_api_token_5521";

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

// Intent: connect e-Boekhouden in Settings -> Integrations with one token field, see a wrong
// token refused with no row, a good token add one row with its 45 actions in eight groups, the API
// see a session started with the token and a bearer read of one ledger to check it, and the token
// appear in no saved file.
test("e-Boekhouden: a wrong token is refused, a right one adds a row of grouped actions, and the token is kept only hidden", async () => {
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

    const cancel = tab
      .locator("[data-eboekhouden-setup]")
      .getByRole("button", { name: m.integrationsEboekhoudenCancel(), exact: true });
    await pressKey(cancel, "Enter");
    await expect(tab.locator("[data-eboekhouden-setup]")).toHaveCount(0);
    await resizeWindow(app, page, { width: 1280, height: 1000 });
    const actions = tab.locator('[data-integration-actions="eboekhouden"]');
    const toggle = tab.locator('[data-integration-toggle="eboekhouden"]');
    if (!(await actions.isVisible())) await pressKey(toggle, "Enter");
    const group = (id: string) => actions.locator(`[data-integration-group="${id}"]`);
    const choice = (id: string) => group(id).getByRole("combobox");
    await expect(actions.locator("[data-integration-group]")).toHaveCount(8);

    // The approved plan of INA-426: 45 actions, reads and changes asking and deletes off; one
    // choice sets a group's own actions and never turns on a delete.
    const rules = () =>
      page.evaluate(async () => {
        const { integrations } = await window.infinitary.integrations.list();
        const row = integrations.find((entry) => entry.id === "eboekhouden");
        const names: Record<string, string[]> = { allow: [], ask: [], never: [] };
        for (const action of row?.actions ?? []) names[action.rule]?.push(action.name);
        return names;
      });
    const start = await rules();
    expect(start.allow).toEqual([]);
    expect(start.ask).toHaveLength(43);
    expect(start.never).toEqual(["delete_product", "delete_cost_center"]);

    await typeToOption(choice("read_invoices"), "allow");
    const allowed = [
      "list_invoices",
      "get_invoice",
      "list_unpaid_sales_invoices",
      "list_unpaid_purchase_invoices",
    ];
    await expect.poll(async () => (await rules()).allow).toEqual(allowed);
    expect((await rules()).never).toEqual(["delete_product", "delete_cost_center"]);

    if (process.env.INFINITARY_TASK_EVIDENCE_DIR)
      await heroShot(app, page, {
        region: actions,
        anchors: [toggle],
        name: "eboekhouden-named-actions",
      });

    // However much is always allowed, the deletes stay off, and their group never offers it.
    const others = {
      read_administration: 5,
      read_bookings: 8,
      read_relations: 7,
      book: 7,
      make_invoices: 2,
      change_records: 10,
    };
    for (const id of Object.keys(others)) {
      await typeToOption(choice(id), "allow");
      await expect(choice(id)).toHaveValue("allow");
    }
    await expect.poll(async () => (await rules()).allow).toHaveLength(43);
    expect((await rules()).never).toEqual(["delete_product", "delete_cost_center"]);
    await expect(choice("delete")).toHaveValue("never");
    expect(
      await choice("delete").evaluate((select: HTMLSelectElement) =>
        [...select.options].map((option) => option.value),
      ),
    ).toEqual(["ask", "never"]);

    await openActionGroups(actions);
    for (const [id, count] of Object.entries({ ...others, read_invoices: 4, delete: 2 }))
      await expect(group(id).locator("[data-integration-action]")).toHaveCount(count);

    for (const file of filesUnder(userDataDir)) {
      expect(readFileSync(file).includes(API_TOKEN), file).toBe(false);
    }
  } finally {
    await launched.close();
    await standIn.close();
  }
});
