import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { Scheduler } from "../../src/core/orchestrator/scheduler";
import { openDatabase } from "../../src/core/storage/db";
import { ScheduleStore } from "../../src/core/storage/scheduleStore";
import automationManifest from "../../src/panels/automation/manifest.json" with { type: "json" };
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { launchApp } from "./launch";
import { panelHeaderButton } from "./panelCards";
import { settingsSection } from "./settings";
import { clickInBody } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The Automation panel's Open Automation (docs/automation.md, "The
 * Automation panel"), the captain's ask: "the automation panel should also
 * have an expand button that takes me to the full set of automations in the
 * settings page".
 *
 * - Promised result: the expanded panel's header button, by a click and by
 *   Enter, opens Settings → Automation at its list of every saved rule, with
 *   no rule's sheet open.
 * - Data: two rules saved through the core's own `Scheduler` before the
 *   launch - one running, one draft - so the list is the whole set, not the
 *   one rule a row would open.
 * - Completion signal: the Automation tab is the shown Settings section and
 *   holds a row for each saved rule.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData and HOME.
 */

const PANEL = "automation";
const RUNNING = "Weekly dependency audit";
const DRAFT = "Release notes reminder";

function automationPanel(page: Page) {
  return page.locator(`[data-side-panel="${PANEL}"]`);
}

/** The header's Open Automation, by its id in the panel's manifest. */
function openAutomation(page: Page) {
  return panelHeaderButton(page, PANEL, "open").getByRole("button");
}

async function expectFullList(page: Page, ids: readonly string[]): Promise<void> {
  const tab = settingsSection(page, PANEL);
  await expect(tab).toBeVisible();
  for (const id of ids) await expect(tab.locator(`[data-automation-row="${id}"]`)).toBeVisible();
  await expect(tab.locator("[data-automation-row]")).toHaveCount(ids.length);
  await expect(tab.locator("[data-automation-sheet]")).toHaveCount(0);
}

test("Open Automation in the panel's header opens Settings at every automation, by click and by Enter", async () => {
  const userDataDir = scratchDir("infinitary-automation-panel-");
  const db = openDatabase(userDataDir);
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: () => null,
    broadcastEvent: () => {},
  });
  // Weeks away, so neither fires while the journey runs.
  const later = Date.now() + 28 * 24 * 60 * 60_000;
  const ids = [
    scheduler.create({ kind: "once", at: later }, "Audit the dependencies.", true, RUNNING).id,
    scheduler.create(
      { kind: "once", at: later },
      "Draft the release notes.",
      true,
      DRAFT,
      undefined,
      { draft: true },
    ).id,
  ];
  db.close();

  const { page, close } = await launchApp({ userDataDir });
  try {
    const panel = automationPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    await panel.getByRole("button", { name: `Expand ${automationManifest.title}` }).click();
    await expect(panel).not.toHaveAttribute("data-side-panel-collapsed", "");

    await test.step("a click opens Settings → Automation at the full list", async () => {
      await openAutomation(page).click();
      await expectFullList(page, ids);
    });

    await test.step("back home, Enter on the focused button does the same", async () => {
      await page.keyboard.press("Escape");
      await expect(panel).toBeVisible();
      await pressKey(openAutomation(page), "Enter");
      await expectFullList(page, ids);
    });
  } finally {
    await close();
  }
});

/**
 * The Automation panel's label headings (docs/automation.md, "Labels"), the
 * captain's ask: "group automation on labels or tags".
 *
 * - Promised result: rules that carry labels list under a heading per label,
 *   then No label; a rule with two labels lists under both; the header counts
 *   each rule once; a heading folded by a click is still folded after the
 *   app restarts, while the others stay open.
 * - Data: four rules saved through the core's own `Scheduler` before the
 *   launch, one with two labels and one with none; the journey then labels
 *   the unlabelled one in Settings' Labels row, by keys, and finds it
 *   under that heading in the panel and in Settings' list and search.
 * - Completion signal: the headings' counts and `aria-expanded`, and the
 *   rows each open heading lists, before and after the restart.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData and HOME, reopened once.
 */
test("a label heading folded in the panel stays folded after the app restarts", async () => {
  const userDataDir = scratchDir("infinitary-automation-labels-");
  const db = openDatabase(userDataDir);
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: () => null,
    broadcastEvent: () => {},
  });
  const later = Date.now() + 28 * 24 * 60 * 60_000;
  const make = (name: string, labels: string[]) =>
    scheduler.create({ kind: "once", at: later }, `${name}.`, true, name, undefined, { labels }).id;
  make("Balance crew work across computers", ["Fleet"]);
  make("CI failure on main", ["CI", "Miko"]);
  make("Portal deploy result", ["Miko"]);
  const unlabelled = make("Miko: not labelled yet", []);
  db.close();

  // The panel draws in a frame of its own.
  const body = (page: Page) => panelBody(page, PANEL);
  const group = (page: Page, key: string) => body(page).locator(`[data-automation-group="${key}"]`);
  const rows = (page: Page, key: string) =>
    body(page).locator(`[data-automation-label-group="${key}"] [data-automation-rule]`);

  // The header's summary shows only while the panel is folded, and counts each rule once.
  const expectActive = async (panel: Locator) => {
    await panel
      .getByRole("button", { name: m.panelCollapse({ title: automationManifest.title }) })
      .click();
    await expect(panel).toContainText("4 active");
    await panel.getByRole("button", { name: `Expand ${automationManifest.title}` }).click();
  };

  const first = await launchApp({ userDataDir });
  try {
    const panel = automationPanel(first.page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    await panel.getByRole("button", { name: `Expand ${automationManifest.title}` }).click();

    await test.step("a heading per label, then No label, a rule under both of its labels", async () => {
      await expect(body(first.page).locator("[data-automation-group]")).toHaveCount(4);
      await expect(group(first.page, "ci")).toContainText("1");
      await expect(group(first.page, "fleet")).toContainText("1");
      await expect(group(first.page, "miko")).toContainText("2");
      await expect(group(first.page, "")).toContainText("No label");
      await expect(rows(first.page, "ci")).toHaveCount(1);
      await expect(rows(first.page, "miko")).toHaveCount(2);
      await expect(rows(first.page, "")).toHaveCount(1);
      await expectActive(panel);
    });

    await test.step("a label added in Settings' Labels row regroups the panel and the list", async () => {
      await openAutomation(first.page).click();
      const tab = settingsSection(first.page, PANEL);
      await tab.locator(`[data-automation-row="${unlabelled}"]`).click();
      const labels = tab.locator("[data-automation-labels]");
      await pressKey(labels.locator("[data-automation-add-label]"), "Enter");
      const field = labels.locator("[data-automation-label-field]");
      await expect(field).toBeFocused();
      await field.fill("fleet");
      await field.press("Enter");
      // Saved as typed; the panel's heading joins it with "Fleet" whatever the case.
      await expect(labels.locator('[data-automation-label="fleet"]')).toBeVisible();
      await expect(labels.locator("[data-automation-add-label]")).toBeFocused();
      // Remove by its button: the chip goes and focus lands on Add a label.
      await labels
        .getByRole("button", { name: m.settingsAutomationRemoveLabel({ label: "fleet" }) })
        .click();
      await expect(labels.locator("[data-automation-label]")).toHaveCount(0);
      await expect(labels.locator("[data-automation-add-label]")).toBeFocused();
      // Backspace in the empty field removes the last label, and the field stays open.
      await pressKey(labels.locator("[data-automation-add-label]"), "Enter");
      await field.fill("fleet");
      await field.press("Enter");
      await expect(labels.locator('[data-automation-label="fleet"]')).toBeVisible();
      await pressKey(labels.locator("[data-automation-add-label]"), "Enter");
      await field.press("Backspace");
      await expect(labels.locator("[data-automation-label]")).toHaveCount(0);
      await expect(field).toBeFocused();
      // The field keeps a name to 32 characters, and the same name in another case joins the first.
      await field.fill("x".repeat(40));
      await expect(field).toHaveValue("x".repeat(32));
      await field.fill("fleet");
      await field.press("Enter");
      await pressKey(labels.locator("[data-automation-add-label]"), "Enter");
      await field.fill("FLEET");
      await field.press("Enter");
      await expect(labels.locator("[data-automation-label]")).toHaveCount(1);
      const search = tab.getByLabel(m.settingsAutomationSearch());
      await search.fill("fleet");
      await expect(tab.locator("[data-automation-row]")).toHaveCount(2);
      await search.fill("");
      await first.page.keyboard.press("Escape");
      await expect(group(first.page, "")).toHaveCount(0);
      await expect(group(first.page, "fleet")).toContainText("2");
      await expect(rows(first.page, "fleet")).toHaveCount(2);
      await expectActive(panel);
    });

    await test.step("a click folds one heading and leaves the others open", async () => {
      await clickInBody(group(first.page, "miko"));
      await expect(group(first.page, "miko")).toHaveAttribute("aria-expanded", "false");
      await expect(rows(first.page, "miko")).toHaveCount(0);
      await expect(group(first.page, "fleet")).toHaveAttribute("aria-expanded", "true");
    });
  } finally {
    await first.close();
  }

  const second = await launchApp({ userDataDir });
  try {
    const panel = automationPanel(second.page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${automationManifest.title}` }).click();
    await expect(group(second.page, "miko")).toHaveAttribute("aria-expanded", "false");
    await expect(rows(second.page, "miko")).toHaveCount(0);
    await expect(group(second.page, "fleet")).toHaveAttribute("aria-expanded", "true");
    await expect(rows(second.page, "fleet")).toHaveCount(2);
  } finally {
    await second.close();
  }
});
