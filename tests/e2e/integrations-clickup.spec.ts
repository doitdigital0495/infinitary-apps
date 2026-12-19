import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

const TOKEN = "pk_invented_e2e_clickup_token_7391";
const WRONG = "pk_invented_e2e_clickup_wrong_1128";

function filesUnder(folder: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const info = lstatSync(path);
    if (info.isDirectory()) found.push(...filesUnder(path));
    else if (info.isFile() && info.size <= 5_000_000) found.push(path);
  }
  return found;
}

// Intent (INA-236, the captain's "build part 3 with a careful review"): ClickUp is
// connected from the keyboard with one token field in Settings -> Integrations, a token
// ClickUp refuses leaves no row, one row appears for each workspace the token reaches,
// and the token is never written to a saved file.
test("ClickUp connects from the keyboard with one token, one row per workspace, and a refused token leaves nothing", async () => {
  const seen: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== TOKEN) {
      res.writeHead(401);
      res.end(JSON.stringify({ err: "Token invalid", ECODE: "OAUTH_019" }));
      return;
    }
    if (req.url === "/api/v2/user") {
      res.writeHead(200);
      res.end(JSON.stringify({ user: { id: 7, username: "Sam" } }));
      return;
    }
    if (req.url === "/api/v2/team") {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          teams: [
            { id: "42", name: "Acme" },
            { id: "43", name: "Beta" },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const launched = await launchSecrets({ env: { INFINITARY_CLICKUP_URL: url } });
  const { app, page, userDataDir } = launched;
  try {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    const chip = tab.locator('[data-forge-chip="clickup"]');
    await expect(chip).toBeVisible();

    // The chip opens by keyboard and the token field takes focus.
    await pressKey(chip, "Enter");
    await expect(tab.locator("[data-clickup-setup]")).toBeVisible();

    // A token ClickUp refuses shows its error and creates no row.
    await tab.locator("[data-clickup-token]").fill(WRONG);
    await pressKey(tab.locator("[data-clickup-token]"), "Enter");
    await expect(tab.locator("[data-clickup-setup]").getByRole("alert")).toContainText(
      m.integrationsClickUpErrorRejected(),
    );
    await expect(tab.locator('[data-integration-row^="clickup-"]')).toHaveCount(0);

    // The right token adds one row for each workspace.
    await tab.locator("[data-clickup-token]").fill(TOKEN);
    await pressKey(tab.locator("[data-clickup-token]"), "Enter");
    await expect(tab.locator('[data-integration-row^="clickup-"]')).toHaveCount(2);
    await expect(tab.locator('[data-integration-row="clickup-42"]')).toContainText("Acme");
    await expect(tab.locator('[data-integration-row="clickup-43"]')).toContainText("Beta");
    await expect(tab.locator("[data-clickup-setup]")).toHaveCount(0);

    // Every action starts at Asks you.
    const list = await page.evaluate(() => window.infinitary.integrations.list());
    const rows = list.integrations.filter((row) => row.kind === "clickup");
    expect(rows.map((row) => row.name)).toEqual(["ClickUp", "ClickUp 2"]);
    for (const row of rows)
      expect(row.actions.map((action) => [action.name, action.rule])).toEqual([
        ["read", "ask"],
        ["change", "ask"],
        ["comment", "ask"],
      ]);

    // Only the token checks reached ClickUp: the refused token stopped at the user check, the
    // good one read the user and then its workspaces. The token is in no saved file.
    expect(seen).toEqual(["GET /api/v2/user", "GET /api/v2/user", "GET /api/v2/team"]);
    for (const file of filesUnder(userDataDir)) {
      expect(readFileSync(file).includes(TOKEN), file).toBe(false);
    }
  } finally {
    await launched.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
