import { expect, type Locator } from "@playwright/test";
import { pressKey } from "./windowKeys";

/**
 * Opens every group of an open row's actions (`[data-integration-actions]`):
 * past eight actions a connection's groups start closed
 * (docs/integrations.md, "Groups").
 */
export async function openActionGroups(actions: Locator): Promise<void> {
  await expect(actions.locator("[data-integration-group]").first()).toBeVisible();
  const closed = actions.locator('[data-integration-group] button[aria-expanded="false"]');
  for (let left = await closed.count(); left > 0; left--) {
    await pressKey(closed.first(), "Enter");
    await expect(closed).toHaveCount(left - 1);
  }
}
