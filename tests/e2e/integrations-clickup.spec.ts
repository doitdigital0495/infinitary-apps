import { copyFileSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { TOKEN as ACME_TOKEN, clickUpStandIn, FIELD_STAGE, TASK } from "../helpers/clickupStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { leaveSettings } from "./handoverCards";
import { openActionGroups } from "./integrationActions";
import { atRest, resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  type CLICKUP_TASKS_COMMANDS,
  CLICKUP_TASKS_MARKER,
  clickupTasks,
} from "./scenarios/clickupTasks";
import { launchSecrets } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch, typeToOption } from "./windowKeys";

const TOKEN = "pk_invented_e2e_clickup_token_7391";
const WRONG = "pk_invented_e2e_clickup_wrong_1128";

const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;

/** The accepted plan's 11 groups with how many actions each holds, 113 in all, in the order it lists them. */
const GROUPS = [
  ["workspace", 16],
  ["folders_lists", 7],
  ["read_tasks", 10],
  ["create_tasks", 10],
  ["task_fields", 12],
  ["tags_links_checklists", 14],
  ["comments", 11],
  ["time", 8],
  ["views_goals", 5],
  ["docs", 10],
  ["chat", 10],
] as const;
/** The three deletes that plan starts off. */
const STARTS_OFF = ["delete_checklist_item", "delete_checklist", "delete_time_entry"];

const clickupRows = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.integrations.list()).integrations
      .filter((row) => row.kind === "clickup")
      .map((row) => ({
        id: row.id,
        name: row.name,
        rules: Object.fromEntries(row.actions.map((action) => [action.name, action.rule])),
      })),
  );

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

    // Every action starts at Asks you, except the deletes, which start off.
    const rows = await clickupRows(page);
    expect(rows.map((row) => row.name)).toEqual(["ClickUp", "ClickUp 2"]);
    for (const { rules } of rows) {
      expect(Object.keys(rules)).toHaveLength(113);
      for (const [name, rule] of Object.entries(rules))
        expect(rule, name).toBe(STARTS_OFF.includes(name) ? "never" : "ask");
    }

    // The row's groups open by keys and draw every action in its place.
    await resizeWindow(app, page, { width: 1100, height: 1000 });
    await pressKey(tab.locator('[data-integration-toggle="clickup-42"]'), "Enter");
    const actions = tab.locator('[data-integration-actions="clickup-42"]');
    await expect(actions.locator("[data-integration-group]")).toHaveCount(GROUPS.length);
    if (evidenceDir) {
      await atRest(tab.locator('[data-integration-toggle="clickup-42"] svg'));
      await windowShot(page, join(evidenceDir, "clickup-groups-closed.png"));
      await heroShot(app, page, {
        region: actions,
        anchors: [tab.locator('[data-integration-toggle="clickup-42"]')],
        name: "clickup-named-actions",
      });
    }
    await openActionGroups(actions);
    expect(
      await actions
        .locator("[data-integration-group]")
        .evaluateAll((groups) =>
          groups.map((group) => [
            group.getAttribute("data-integration-group"),
            group.querySelectorAll("[data-integration-action]").length,
          ]),
        ),
    ).toEqual(GROUPS);
    if (evidenceDir) {
      await tab
        .locator('[data-integration-row="clickup-42"]')
        .evaluate((row) => row.scrollIntoView({ block: "start" }));
      await windowShot(page, join(evidenceDir, "clickup-groups-open.png"));
    }

    // A group's Always allowed leaves the deletes in it off, and every other group as it was.
    const tags = actions.locator('[data-integration-group="tags_links_checklists"]');
    await typeToOption(tags.locator("[data-integration-group-choice]"), "allow");
    await expect
      .poll(async () => {
        const rules = (await clickupRows(page)).find((row) => row.id === "clickup-42")?.rules ?? {};
        return Object.keys(rules).filter((name) => rules[name] === "allow").length;
      })
      .toBe(12);
    const after = (await clickupRows(page)).find((row) => row.id === "clickup-42")?.rules;
    for (const name of STARTS_OFF) expect(after?.[name], name).toBe("never");
    await tags.scrollIntoViewIfNeeded();
    if (evidenceDir) await windowShot(page, join(evidenceDir, "clickup-group-allowed.png"));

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

// Intent (the accepted plan for ClickUp's named actions): a crewmate reads one task with its
// folder, exact timestamps and option ids and archives it by small named actions through the
// running app. A task in another List than the one named stays as it is, and no action
// deletes a task.
test("a crewmate reads a ClickUp task and archives it, never outside the List it names", async () => {
  test.setTimeout(240_000);
  const clickup = await clickUpStandIn();
  const launched = await launchSecrets({
    scenarios: [clickupTasks],
    env: { INFINITARY_CLICKUP_URL: clickup.url },
  });
  const { app, page } = launched;
  try {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    await pressKey(tab.locator('[data-forge-chip="clickup"]'), "Enter");
    await tab.locator("[data-clickup-token]").fill(ACME_TOKEN);
    await pressKey(tab.locator("[data-clickup-token]"), "Enter");
    await expect(tab.locator('[data-integration-row="clickup-42"]')).toContainText("Acme");
    await page.evaluate(async () => {
      const { integrations } = window.infinitary;
      await integrations.rule("clickup-42", "get_task", true);
      await integrations.rule("clickup-42", "archive_task", true);
    });
    clickup.seen.length = 0;
    await leaveSettings(page);

    const transcript = join(scratchDir("infinitary-clickup-tasks-"), "transcript.txt");
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CLICKUP_TASKS_MARKER} ${transcript}`);
    await input.press("Enter");
    const answers = () => {
      let text = "";
      try {
        text = readFileSync(transcript, "utf8");
      } catch {
        // The crewmate's shell makes the file when it starts.
      }
      return Object.fromEntries(
        text
          .split(/^\$ /m)
          .slice(1)
          .map((part) => [part.slice(0, part.indexOf("\n")), part.slice(part.indexOf("\n") + 1)]),
      ) as Partial<Record<keyof typeof CLICKUP_TASKS_COMMANDS, string>>;
    };
    await expect
      .poll(() => clickup.seen.map(({ line }) => line).at(-1), { timeout: 90_000 })
      .toBe(`PUT /v2/task/${TASK}`);
    await expect
      .poll(() => answers().archive ?? "", { timeout: 30_000 })
      .toContain("[[/clickup-data fence=");
    if (evidenceDir) copyFileSync(transcript, join(evidenceDir, "clickup-crew-transcript.txt"));

    const { show, one, read, elsewhere, delete: removed } = answers();
    expect(show).toContain("archive_task");
    expect(show).not.toContain("keeps everything in it");
    expect(one).toContain("keeps everything in it");
    // The folder it is in, the timestamps to the millisecond and the chosen option's own id.
    for (const fact of ["Marketing", "1797400000123", "1797500000456", FIELD_STAGE, "opt-live"])
      expect(read).toContain(fact);
    expect(elsewhere).toContain("not in List 555");
    expect(removed).toContain("delete_task");

    // The read, the refused archive's look at the task's List, then the archive.
    expect(clickup.seen.map(({ line, body }) => (body ? [line, body] : line))).toEqual([
      `GET /v2/task/${TASK}?include_subtasks=true&include_markdown_description=true`,
      `GET /v2/task/${TASK}`,
      `GET /v2/task/${TASK}`,
      [`PUT /v2/task/${TASK}`, { archived: true }],
    ]);
  } finally {
    await launched.close();
    await clickup.close();
  }
});
