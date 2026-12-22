import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  INTEGRATION_APPROVAL_WORDS,
  type IntegrationRule,
  integrationApprovalTitle,
} from "../../src/shared/integrations";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  type STAND_IN_NOTES_COMMANDS,
  STAND_IN_NOTES_MARKER,
  standInNotes,
} from "./scenarios/standInNotes";
import { settingsSection } from "./settings";
import { showCard, shownCard } from "./stack";
import { pressKey, runFromSearch, typeInto, typeToOption, untilFocused } from "./windowKeys";

/**
 * A connection's actions in named groups, and a broad action split into
 * smaller ones (the approved plan of INA-426: "each connection's actions in
 * named groups, with one choice per group ... a search field and full
 * keyboard use"; "an old name resolves to exactly one new action and follows
 * that action's rule, so an Off action is never bypassed").
 *
 * - Promised result: by keys alone the search leaves only matching actions
 *   and Escape brings every group back; a group's choice sets its own
 *   actions and no other group's, never turns on the delete that starts off,
 *   and holds after a restart. A profile saved with the broad actions carries
 *   its choices over, and a crewmate's calls by the old names run, ask or are
 *   refused by the small action each one means.
 * - Data: the stand-in integration's notes (`providers/standInNotes.ts`),
 *   broad or split by its folder's `notes.txt`.
 * - Completion signal: `window.infinitary.integrations.list()` answers the
 *   rules, the rows draw them, and `ran.jsonl` holds the calls that ran.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; the app, its folder and the stand-in's folder
 *   are each test's own.
 */

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;

/** One profile and one stand-in folder, started again and again as the app is. */
function profile() {
  const userDataDir = scratchDir("infinitary-integration-groups-");
  const folder = scratchDir("infinitary-integration-notes-");
  return {
    folder,
    start: async (offered: "broad" | "split") => {
      await launched?.close();
      writeFileSync(join(folder, "notes.txt"), offered);
      launched = await launchApp({
        userDataDir,
        withMockProvider: true,
        scenarios: [standInNotes],
        env: { INFINITARY_STAND_IN_INTEGRATION: folder },
      });
      return launched;
    },
    ran: () => {
      try {
        return readFileSync(join(folder, "ran.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { action: string; input: unknown });
      } catch {
        return [];
      }
    },
  };
}

const rules = (page: Page) =>
  page.evaluate(async () =>
    Object.fromEntries(
      (await window.infinitary.integrations.list()).integrations
        .find((row) => row.id === "stand-in")
        ?.actions.map((action) => [action.name, action.rule]) ?? [],
    ),
  );

const CHANGES = ["create_note", "rename_note", "move_note", "label_note"];
const all = (names: readonly string[], rule: IntegrationRule) =>
  Object.fromEntries(names.map((name) => [name, rule]));
const REST = { count_items: "ask", list_notes: "ask", read_note: "ask", search_notes: "ask" };
const SHARES = { share_note: "ask", comment_note: "ask" };

test("a group's one choice, its search and its actions work by keys alone, and hold after a restart", async () => {
  const at = profile();
  const { app, page } = await at.start("split");
  await resizeWindow(app, page, { width: 1280, height: 1000 });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const toggle = tab.locator('[data-integration-toggle="stand-in"]');
  await pressKey(toggle, "Enter");
  const actions = tab.locator('[data-integration-actions="stand-in"]');
  const drawn = () =>
    actions
      .locator("[data-integration-action]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-integration-action")));
  const group = (id: string) => actions.locator(`[data-integration-group="${id}"]`);
  const opens = (id: string) => group(id).getByRole("button", { expanded: false });
  const choice = (id: string) => group(id).getByRole("combobox");
  await expect(actions.locator("[data-integration-group]")).toHaveCount(4);
  expect(await drawn()).toEqual([]);

  await test.step("the search leaves only what matches, and Escape brings the groups back", async () => {
    const find = actions.getByRole("searchbox", { name: m.settingsIntegrationsActionFind() });
    await pressKey(find, "Shift");
    await typeInto(find, "rename");
    await expect.poll(drawn).toEqual(["rename_note"]);
    await expect(actions.getByRole("combobox")).toHaveCount(0);
    if (evidenceDir) await regionShot(actions, join(evidenceDir, "groups-search-after.png"));
    await typeInto(find, "zz");
    await expect(actions.getByRole("status")).toHaveText(
      m.settingsIntegrationsActionNoMatch({ query: "renamezz" }),
    );
    await page.keyboard.press("Escape");
    await expect(find).toHaveValue("");
    await expect(actions.locator("[data-integration-group]")).toHaveCount(4);
    expect(await drawn()).toEqual([]);
    // Tab goes from the search to each group's own button, then its choice.
    await page.keyboard.press("Tab");
    await untilFocused(opens("read"));
    await page.keyboard.press("Tab");
    await untilFocused(choice("read"));
    expect(await choice("read").evaluate((node) => node.matches(":focus-visible"))).toBe(true);
  });

  await test.step("a group's choice sets its own actions, never the delete that starts off", async () => {
    await pressKey(opens("change_notes"), "Enter");
    await expect.poll(drawn).toEqual([...CHANGES, "delete_note"]);
    const picks = choice("change_notes");
    await expect(picks).toHaveValue("ask");
    await typeToOption(picks, "allow");
    await expect
      .poll(() => rules(page))
      .toEqual({ ...REST, ...all(CHANGES, "allow"), delete_note: "never", ...SHARES });
    await expect(picks).toHaveValue("allow");
    await expect(picks).toBeFocused();
    if (evidenceDir) await windowShot(page, join(evidenceDir, "groups-allowed-after.png"));

    await typeToOption(picks, "never");
    await expect
      .poll(() => rules(page))
      .toEqual({ ...REST, ...all([...CHANGES, "delete_note"], "never"), ...SHARES });
    await expect(picks).toHaveValue("never");

    await typeToOption(picks, "ask");
    await expect
      .poll(() => rules(page))
      .toEqual({ ...REST, ...all(CHANGES, "ask"), delete_note: "never", ...SHARES });
  });

  await test.step("one action set on its own makes the group read Per action", async () => {
    const move = actions.locator('[data-integration-action="move_note"]');
    await pressKey(move.getByRole("switch"), " ");
    await expect(choice("change_notes")).toHaveAttribute(
      "data-integration-group-choice",
      "per-action",
    );
    await expect(choice("change_notes").locator("option:checked")).toHaveText(
      m.settingsIntegrationsGroupMixed(),
    );
    await expect(group("change_notes")).toContainText(m.settingsIntegrationsGroupOff({ count: 2 }));
    if (evidenceDir)
      for (const theme of ["dark", "light"]) {
        await page.evaluate((name) => {
          document.body.dataset.theme = name;
        }, theme);
        await windowShot(page, join(evidenceDir, `groups-per-action-${theme}-after.png`));
      }
  });

  const again = await at.start("split");
  expect(await rules(again.page)).toEqual({
    ...REST,
    ...all(CHANGES, "ask"),
    move_note: "never",
    delete_note: "never",
    ...SHARES,
  });
});

test("choices saved for broad actions carry over, and a crewmate's old names follow the small ones' rules", async () => {
  test.setTimeout(240_000);
  const at = profile();
  const before = await at.start("broad");
  await before.page.evaluate(async () => {
    const { integrations } = window.infinitary;
    await integrations.rule("stand-in", "read_notes", true);
    await integrations.rule("stand-in", "change_notes", true);
    await integrations.configure("stand-in", { actions: { share_notes: false } });
  });
  expect(await rules(before.page)).toEqual({
    count_items: "ask",
    read_notes: "allow",
    change_notes: "allow",
    share_notes: "never",
  });

  const carried = {
    count_items: "ask",
    ...all(["list_notes", "read_note", "search_notes"], "allow"),
    ...all(CHANGES, "ask"),
    ...all(["delete_note", "share_note", "comment_note"], "never"),
  };
  const updated = await at.start("split");
  expect(await rules(updated.page)).toEqual(carried);
  // The person's later choice, which the next start leaves as it is.
  await updated.page.evaluate(async () => {
    await window.infinitary.integrations.configure("stand-in", { actions: { share_note: true } });
    await window.infinitary.integrations.rule("stand-in", "search_notes", false);
  });

  const { page } = await at.start("split");
  expect(await rules(page)).toEqual({ ...carried, share_note: "ask", search_notes: "ask" });

  const transcript = join(at.folder, "transcript.txt");
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${STAND_IN_NOTES_MARKER} ${transcript}`);
  await input.press("Enter");
  const title = integrationApprovalTitle(
    "Rename a note",
    await page.evaluate(
      async () =>
        (await window.infinitary.integrations.list()).integrations.find(
          (row) => row.id === "stand-in",
        )?.name ?? "",
    ),
  );
  await expect
    .poll(
      () =>
        page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title)),
      { timeout: 60_000 },
    )
    .toContain(title);
  const answers = () =>
    Object.fromEntries(
      readFileSync(transcript, "utf8")
        .split(/^\$ /m)
        .slice(1)
        .map((part) => [part.slice(0, part.indexOf("\n")), part.slice(part.indexOf("\n") + 1)]),
    ) as Record<keyof typeof STAND_IN_NOTES_COMMANDS, string>;
  await expect.poll(() => answers().rename ?? "", { timeout: 30_000 }).toContain("approval card");
  if (evidenceDir) copyFileSync(transcript, join(evidenceDir, "crew-transcript.txt"));

  await test.step("the list counts, show names, and only one action shown carries its schema", async () => {
    const { list, show, one } = answers();
    expect(list).toContain("change_notes");
    expect(list).not.toContain("rename_note");
    expect(show).toContain("rename_note");
    expect(show).not.toContain("Give a note another name.");
    expect(one).toContain("Give a note another name.");
    expect(one).toMatch(/required/);
  });

  await test.step("the allowed read ran, the Off comment and the unclear change did not", async () => {
    const { comment, unclear } = answers();
    expect(comment).toContain("comment_note is off");
    expect(unclear).toContain("rename_note");
    expect(at.ran()).toEqual([{ action: "read_note", input: { note: "Packing" } }]);
  });

  await showCard(page, title);
  await pressKey(
    shownCard(page, title).getByRole("button", {
      name: INTEGRATION_APPROVAL_WORDS.once,
      exact: true,
    }),
    "Enter",
  );
  await expect.poll(at.ran, { timeout: 30_000 }).toEqual([
    { action: "read_note", input: { note: "Packing" } },
    { action: "rename_note", input: { note: "Packing", to: "Luggage" } },
  ]);
});
