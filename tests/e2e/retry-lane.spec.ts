import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { FAIL_PROVIDER_PROMPT_MARKER } from "./mockProvider";

test("the stopped first mate's Retry line keeps the message below the card pager (SCR-379)", async () => {
  const userDataDir = scratchDir("infinitary-retry-lane-");
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: "retry-lane-plan",
      author: "firstmate",
      meta: "firstmate",
      title: "Review the plan",
      priority: 50,
      status: "ready",
      createdAt: Date.now(),
      body: "<p>Ready to review.</p>",
      actions: [],
    });
  } finally {
    db.close();
  }
  const { page, close } = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await page.evaluate(
      (marker) => window.infinitary.conversation.send(marker),
      FAIL_PROVIDER_PROMPT_MARKER,
    );
    await expect(page.locator("[data-firstmate-retry]")).toBeVisible({ timeout: 60_000 });
    const badge = page.locator("[data-card-new]");
    const message = page.locator('[data-last-turn-bubble="you"]');
    await expect(badge).toBeVisible();
    await expect(message).toBeVisible();
    await expect
      .poll(async () => {
        const pager = await badge.boundingBox();
        const bubble = await message.boundingBox();
        return !!pager && !!bubble && pager.y + pager.height <= bubble.y;
      })
      .toBe(true);
  } finally {
    await close();
  }
});
