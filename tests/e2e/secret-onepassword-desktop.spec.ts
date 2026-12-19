import { execFile } from "node:child_process";
import { chmodSync, existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { hostEnv } from "../../src/core/hostEnv";
import type { StandInOnePasswordData } from "../../src/core/integrations/providers/onepassword/client";
import { SECRETS_COMMAND } from "../../src/core/secrets/requests";
import { SECRET_APPROVAL_CARD_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { savedText } from "./savedText";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { runFromSearch } from "./windowKeys";

const TASK = { id: "secret-op-desktop-task", title: "Use linked own-account 1Password credential" };
const ACCOUNT = "invented-e2e-family.1password.com";
const VALUE = "op_invented_e2e_desktop_value_3f9a1c";

// Intent (captain, INA-7): link the own 1Password account so agents can use the
// credentials in it. Connect by account name alone (no password or Secret Key is
// asked for or kept), link one item, and when 1Password's prompt is never answered
// the use ends unavailable after the wait, in words naming this computer.
test("1Password own account: link by account name, then an unanswered prompt ends the use unavailable without leaking values", async () => {
  const fixtureDir = scratchDir("secret-op-desktop-fixture-");
  const fixturePath = join(fixtureDir, "onepassword.json");
  const opData: StandInOnePasswordData = {
    token: "",
    desktop: { account: ACCOUNT },
    vaults: [
      {
        id: "vault-own",
        name: "Personal",
        items: [
          {
            id: "item-own",
            title: "Staging API",
            updatedAt: 1_760_000_000_000,
            fields: [{ id: "field-own", label: "credential", value: VALUE }],
          },
        ],
      },
    ],
  };
  writeFileSync(fixturePath, JSON.stringify(opData));

  const launched = await launchSecrets({
    env: {
      INFINITARY_STAND_IN_ONEPASSWORD: fixturePath,
      INFINITARY_STAND_IN_ONEPASSWORD_PROMPT_MS: "1500",
    },
  });
  const { app, page, userDataDir } = launched;
  try {
    await runFromSearch(app, page, "settings.integrations");
    const intTab = settingsSection(page, "integrations");
    await intTab.locator('[data-integration-connect="onepassword"]').click();
    await expect(intTab.locator("[data-onepassword-setup]")).toBeVisible();
    await intTab.locator('[data-onepassword-mode="account"]').click();
    await expect(intTab.locator("[data-onepassword-token]")).toHaveCount(0);
    await intTab.locator("[data-onepassword-account]").fill(ACCOUNT);
    await intTab.locator("[data-onepassword-submit]").click();

    await expect(intTab.locator("[data-onepassword-account-linked]")).toContainText(ACCOUNT);
    await expect(intTab.locator("[data-onepassword-account-advice]")).toBeVisible();
    await expect(intTab.locator("[data-onepassword-vaults]")).toHaveCount(0);
    await expect(intTab.locator("[data-onepassword-warn-multi]")).toHaveCount(0);
    await expect(intTab.locator("[data-onepassword-replace]")).toHaveCount(0);

    await runFromSearch(app, page, "settings.secrets");
    const secTab = settingsSection(page, "secrets");
    await secTab.locator("[data-secret-link-op]").click();
    await secTab.locator("[data-onepassword-vault]").selectOption("vault-own");
    await secTab.locator("[data-onepassword-item]").selectOption("item-own");
    await secTab.locator("[data-onepassword-field]").selectOption("field-own");
    await expect(secTab.locator("[data-secret-link-resolved]")).toContainText("Staging API");
    await secTab.locator("[data-secret-link-label]").fill("Staging API key");
    await secTab.locator("[data-secret-link-env]").fill("Staging");
    await secTab.locator("[data-secret-link-save]").click();
    await expect(secTab.locator("[data-secret-link-form]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Nobody answers 1Password's prompt from here on.
    writeFileSync(
      fixturePath,
      JSON.stringify({ ...opData, desktop: { account: ACCOUNT, prompt: "hang" } }),
    );

    const project = realpathSync(scratchDir("secret-op-desktop-project-"));
    const script = join(project, "check-op.sh");
    writeFileSync(script, "#!/bin/sh\nexit 0\n");
    chmodSync(script, 0o755);

    const { shell, ref } = await app.evaluate(async (_electron, task) => {
      const services = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services;
      if (!services.taskCommands) throw new Error("No task channel in the isolated app.");
      services.tasks.create({ ...task, prompt: task.title, repoId: null });
      const view = await services.secrets.view();
      const linked = view.entries.find((e) => e.linked !== undefined);
      if (!linked) throw new Error("Expected linked secret entry.");
      const granted = services.taskCommands.grant("secret-op-desktop", {
        secrets: services.secrets.commandFor({ task: task.id }),
      });
      return { shell: granted, ref: linked.ref };
    }, TASK);
    const [bin] = shell.path;
    if (!bin) throw new Error("No command bin folder.");
    const cmdEnv = { ...hostEnv(), ...shell.env, PATH: [...shell.path, hostEnv().PATH].join(":") };

    const req = await promisify(execFile)(
      join(bin, SECRETS_COMMAND),
      [
        "inject",
        "--env",
        JSON.stringify({ STAGING_KEY: ref }),
        "--reason",
        "Read staging API",
        "--id",
        "op-desktop-use-1",
        "--",
        script,
      ],
      { cwd: project, env: cmdEnv, encoding: "utf8" },
    );
    const parsed = decode(req.stdout) as { receipt: { request: string } };
    const card = shownCard(
      page,
      SECRET_APPROVAL_CARD_WORDS.titleProgram(["Staging API key"], "check-op.sh"),
    );
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Only this time" }).click();
    await expect(card).toHaveCount(0);

    await expect
      .poll(async () => {
        const res = await promisify(execFile)(
          join(bin, SECRETS_COMMAND),
          ["status", parsed.receipt.request],
          { cwd: project, env: cmdEnv, encoding: "utf8" },
        );
        return (decode(res.stdout) as { receipt: { state: string; reason?: string } }).receipt;
      })
      .toMatchObject({ state: "unavailable", reason: "onepassword-prompt" });

    // Disconnect forgets the account name and every link.
    await runFromSearch(app, page, "settings.integrations");
    await intTab.locator("[data-onepassword-disconnect]").click();
    await expect(intTab.locator('[data-integration-row="onepassword"]')).toHaveCount(0);
    const linksDir = join(userDataDir, "secrets", "links");
    expect(
      existsSync(linksDir) ? readdirSync(linksDir).filter((f) => f.endsWith(".json")) : [],
    ).toHaveLength(0);

    for (const { file, text } of savedText(userDataDir)) {
      expect(text, file).not.toContain(VALUE);
    }
  } finally {
    await launched.close();
  }
});
