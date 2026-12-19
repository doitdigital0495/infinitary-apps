import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { StandInOnePasswordData } from "../../src/core/integrations/providers/onepassword/client";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { heroShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { launchSecrets, type SecretsJourneyGlobal, secretsArea } from "./secretsHarness";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

// Intent: the captain's slice 3 of the 1Password plan (INA-7, "Any program the
// crew runs inside the projects you pick") - a linked credential's row has an
// Asks you / Always allowed switch; Always allowed covers a program run inside
// the working copy of a task of a picked project on the first mate's computer
// with no card, and nothing else (another project, a folder outside the copy);
// Use history keeps every such run whole with its project; the switch is saved
// and removed only under this computer's confirmation, so a refused
// confirmation changes nothing.
// Data: a stand-in 1Password file with an invented token, two seeded projects
// with a task and working copy each, real /bin/sh runs; the app, renderer,
// protected owner and sealed files are real over disposable custody and a
// confirmation stand-in. No live vault, account or keychain is touched.
const SA_TOKEN = "ops_invented_e2e_always_allowed_token_3317";
const VALUE = "op_invented_e2e_always_allowed_value_8c1d";
const SCRIPT = 'test -n "$GRAFANA_TOKEN" && echo ran >> "$PWD/ran"\n';

test("Always allowed on a linked credential covers one project's working copy, keeps history whole and changes only under confirmation", async () => {
  const fixturePath = join(scratchDir("secret-always-op-"), "onepassword.json");
  const opData: StandInOnePasswordData = {
    token: SA_TOKEN,
    vaults: [
      {
        id: "vault-staging",
        name: "Infinitary Staging",
        items: [
          {
            id: "item-grafana",
            title: "Grafana Read-Only",
            updatedAt: 1_760_000_000_000,
            fields: [{ id: "field-token", label: "credential", value: VALUE }],
          },
        ],
      },
    ],
  };
  writeFileSync(fixturePath, JSON.stringify(opData));

  const userDataDir = scratchDir("infinitary-secret-always-");
  const worktrees = join(userDataDir, "worktrees");
  const db = openDatabase(userDataDir);
  const now = Date.now();
  for (const [id, name, key] of [
    ["repo-website", "Website", "WEB"],
    ["repo-docs", "Docs", "DOC"],
  ] as const) {
    const path = join(userDataDir, id);
    execFileSync("git", ["init", "--initial-branch=main", path], { stdio: "pipe" });
    seedProject(db, { id, path, name, setupKind: "adopt", addedAt: now, key });
  }
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const copies: Record<string, string> = {};
  for (const [id, repoId, title] of [
    ["web-monday", "repo-website", "Deploy Monday's fixes"],
    ["web-tuesday", "repo-website", "Deploy Tuesday's fixes"],
    ["docs-deploy", "repo-docs", "Deploy the docs"],
  ] as const) {
    const worktreeDir = join(worktrees, id);
    mkdirSync(worktreeDir, { recursive: true });
    writeFileSync(join(worktreeDir, "deploy.sh"), SCRIPT);
    seedTask(tasks, { id, repoId, title, status: "completed", worktreeDir });
    copies[id] = realpathSync(worktreeDir);
  }
  db.close();
  const outside = realpathSync(scratchDir("secret-always-outside-"));
  writeFileSync(join(outside, "deploy.sh"), SCRIPT);
  chmodSync(join(outside, "deploy.sh"), 0o755);

  const launched = await launchSecrets({
    userDataDir,
    env: { INFINITARY_STAND_IN_ONEPASSWORD: fixturePath },
  });
  const { app, page } = launched;
  const run = (task: string, id: string, cwd = copies[task] ?? "") =>
    app.evaluate(
      async (_electron, use) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
          services.secrets.commandFor({ task: use.task }).inject(use.input),
        ),
      {
        task,
        input: {
          id,
          reason: "Read the staging dashboard",
          env: { GRAFANA_TOKEN: use_ref },
          argv: ["/bin/sh", join(cwd, "deploy.sh")],
          cwd,
        },
      },
    );
  let use_ref = "";
  const view = () =>
    app.evaluate(async () => {
      const f = (globalThis as SecretsJourneyGlobal).secretsJourney;
      const v = await f.onTurn(({ services }) => services.secrets.view());
      return {
        grants: v.grants ?? [],
        history: v.history.map((item) => ({
          request: item.request,
          state: item.state,
          grant: item.grant,
          counted: item.counted,
        })),
        confirmations: f.confirmations,
      };
    });
  const confirm = (value: boolean) =>
    app.evaluate(async (_electron, allowed) => {
      (globalThis as SecretsJourneyGlobal).secretsJourney.confirmation = allowed;
    }, value);
  try {
    // The computer shows under the name its owner chose, as a person can in Settings, Computers.
    await page.evaluate(() => window.infinitary.devices.rename("this", "Studio"));

    // Connect the stand-in 1Password and link one credential, as a person does.
    await runFromSearch(app, page, "settings.integrations");
    const intTab = settingsSection(page, "integrations");
    await intTab.locator('[data-integration-connect="onepassword"]').click();
    await intTab.locator('[data-onepassword-mode="service"]').click();
    await intTab.locator("[data-onepassword-token]").fill(SA_TOKEN);
    await intTab.locator("[data-onepassword-submit]").click();
    await expect(intTab.locator('[data-integration-row="onepassword"]')).toBeVisible();
    await runFromSearch(app, page, "settings.secrets");
    const secTab = settingsSection(page, "secrets");
    await secTab.locator("[data-secret-link-op]").click();
    await secTab.locator("[data-onepassword-vault]").selectOption("vault-staging");
    await secTab.locator("[data-onepassword-item]").selectOption("item-grafana");
    await secTab.locator("[data-onepassword-field]").selectOption("field-token");
    await secTab.locator("[data-secret-link-label]").fill("Grafana token");
    await secTab.locator("[data-secret-link-env]").fill("Staging");
    await secTab.locator("[data-secret-link-save]").click();
    await expect(secTab.locator("[data-secret-link-form]")).toHaveCount(0);
    use_ref = await app.evaluate(async () => {
      const v = await (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
        services.secrets.view(),
      );
      const linked = v.entries.find((entry) => entry.linked !== undefined);
      if (!linked) throw new Error("No linked entry.");
      return linked.ref;
    });

    // The row starts at Asks you: a run from a picked project's task waits for a card.
    await secTab.locator("summary", { hasText: "Grafana token" }).click();
    const grant = secTab.locator(`[data-secret-grant="${use_ref}"]`);
    await expect(grant.getByRole("radio", { name: "Asks you" })).toBeChecked();
    expect((await run("web-monday", "before")).state).toBe("waiting");

    // Drafting changes nothing until the person confirms; Save asks this computer once.
    await grant.getByRole("radio", { name: "Always allowed" }).check();
    await expect(grant.getByText("Not saved yet.")).toBeVisible();
    expect((await view()).grants).toEqual([]);
    await grant.getByRole("checkbox", { name: /Website/ }).check();
    const before = (await view()).confirmations;
    await grant.getByRole("button", { name: "Save Always allowed" }).click();
    await expect.poll(async () => (await view()).grants.length).toBe(1);
    expect((await view()).confirmations - before).toBe(1);
    await expect(grant.getByText("Not saved yet.")).toHaveCount(0);
    // Editing a saved scope is a draft: the notice names the scope that still applies.
    await grant.getByRole("checkbox", { name: /Docs/ }).check();
    await expect(grant.getByText("Edits not saved yet.")).toContainText("Website");
    await grant.getByRole("checkbox", { name: /Docs/ }).uncheck();
    await expect(grant.getByText("Edits not saved yet.")).toHaveCount(0);
    await grant.scrollIntoViewIfNeeded();
    // The checked-in release pictures change only when asked for.
    if (process.env.INFINITARY_SECRETS_HERO === "1")
      await heroShot(app, page, {
        region: grant,
        anchors: [secTab.locator(`[data-secret-stop-sharing="${use_ref}"]`)],
        name: "secrets-always-allowed",
      });

    // The picked project's working copy runs with no card, every time, and history keeps each run.
    for (const [task, id] of [
      ["web-monday", "web-1"],
      ["web-tuesday", "web-2"],
      ["web-monday", "web-3"],
    ] as const) {
      const started = await run(task, id);
      await expect
        .poll(
          async () => (await view()).history.find((one) => one.request === started.request)?.state,
        )
        .toBe("completed");
    }
    const whole = (await view()).history.filter((one) => one.grant === "WEB");
    expect(whole).toHaveLength(3);
    expect(whole.every((one) => one.counted === undefined)).toBe(true);
    expect(readFileSync(join(copies["web-monday"] ?? "", "ran"), "utf8")).toBe("ran\nran\n");

    // Another project's task, and a folder outside the task's working copy, still ask.
    expect((await run("docs-deploy", "docs-1")).state).toBe("waiting");
    expect((await run("web-monday", "outside-1", outside)).state).toBe("waiting");

    // Settings lists each run with its project.
    await secretsArea(page, "history");
    await expect(secTab.getByText("Always allowed in WEB")).toHaveCount(3);
    await secTab.locator("[data-secrets-management-back]").click();

    // A refused confirmation removes nothing; a confirmed one returns the row to Asks you.
    if (!(await grant.isVisible()))
      await secTab.locator("summary", { hasText: "Grafana token" }).click();
    await confirm(false);
    await grant.getByRole("radio", { name: "Asks you" }).click();
    await expect.poll(async () => (await view()).confirmations).toBeGreaterThan(before + 1);
    expect((await view()).grants).toHaveLength(1);
    expect((await run("web-tuesday", "still-covered")).state).not.toBe("waiting");
    await confirm(true);
    await grant.getByRole("radio", { name: "Asks you" }).click();
    await expect.poll(async () => (await view()).grants).toEqual([]);
    expect((await run("web-tuesday", "after-removal")).state).toBe("waiting");

    // The same switch works from the keyboard: arrows choose the mode, Tab and Space tick a project,
    // Enter saves, and an arrow back returns to Asks you (docs/keyboard.md, "A new feature").
    await pressKey(grant.getByRole("radio", { name: "Asks you" }), "ArrowDown");
    await expect(grant.getByRole("radio", { name: "Always allowed" })).toBeChecked();
    const website = grant.getByRole("checkbox", { name: /Website/ });
    const save = grant.getByRole("button", { name: "Save Always allowed" });
    for (
      let tabs = 0;
      tabs < 12 && !(await website.evaluate((el) => el === document.activeElement));
      tabs++
    )
      await page.keyboard.press("Tab");
    await expect(website).toBeFocused();
    await page.keyboard.press("Space");
    await expect(website).toBeChecked();
    for (
      let tabs = 0;
      tabs < 12 && !(await save.evaluate((el) => el === document.activeElement));
      tabs++
    )
      await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await view()).grants.length).toBe(1);
    await pressKey(grant.getByRole("radio", { name: "Always allowed" }), "ArrowUp");
    await expect.poll(async () => (await view()).grants).toEqual([]);
    await expect(grant.getByRole("radio", { name: "Asks you" })).toBeChecked();

    // A kept credential's open draft is dropped when a Settings refresh brings a new revision.
    const put = (ref: string, value: string) =>
      app.evaluate(
        async (_electron, input) =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
            const row = (await services.secrets.view()).entries.find(
              (one) => one.ref === input.ref,
            );
            await services.secrets.put({
              ref: input.ref,
              label: "Deploy key",
              value: input.value,
              expectedVersion: row?.version ?? 0,
              expectedRevision: row?.revision ?? null,
              environment: "",
            });
            return (await services.secrets.view()).entries.find((one) => one.ref === input.ref)
              ?.revision;
          }),
        { ref, value },
      );
    const first = await put("deploy-key", "invented-first-token");
    await secTab.locator("summary", { hasText: "Deploy key" }).click();
    const kept = secTab.locator('[data-secret-grant="deploy-key"]');
    await kept.getByRole("radio", { name: "Always allowed" }).click();
    await kept.getByRole("checkbox", { name: /Docs/ }).check();
    await expect(kept.getByText("Not saved yet.")).toBeVisible();
    const second = await put("deploy-key", "invented-rotated-token");
    expect(second).not.toBe(first);
    await expect(kept.getByText("Not saved yet.")).toHaveCount(0);
    await expect(kept.getByRole("radio", { name: "Asks you" })).toBeChecked();
  } finally {
    await launched.close();
  }
});
