import { execFile } from "node:child_process";
import { chmodSync, existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { hostEnv } from "../../src/core/hostEnv";
import type { StandInOnePasswordData } from "../../src/core/integrations/providers/onepassword/client";
import { SECRETS_CHECK_WORDS } from "../../src/core/secrets/commandWords";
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
const HOME_NAME = "Journey Home Mac";
const VALUE = "op_invented_e2e_desktop_value_3f9a1c";
const OTHER_VALUE = "op_invented_e2e_other_section_77b2d0";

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
            // Two fields of one name in separate sections: only the sectioned reference
            // below reaches the second, so the delivered value shows the section survived Save.
            fields: [
              { id: "field-own", label: "credential", sectionId: "s-prod", value: OTHER_VALUE },
              { id: "field-own-test", label: "credential", sectionId: "s-test", value: VALUE },
            ],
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
      INFINITARY_DEVICE_NAME: HOME_NAME,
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
    // An own account links by pasted reference: its fields are never listed, since the SDK
    // lists them together with their values.
    await expect(secTab.locator('[data-onepassword-mode="pick"]')).toHaveCount(0);
    await secTab
      .locator("[data-onepassword-ref]")
      .fill("op://Personal/Staging API/s-test/credential");
    await secTab.locator("[data-onepassword-resolve]").click();
    await expect(secTab.locator("[data-secret-link-resolved]")).toContainText("Staging API");
    await secTab.locator("[data-secret-link-label]").fill("Staging API key");
    await secTab.locator("[data-secret-link-env]").fill("Staging");
    await secTab.locator("[data-secret-link-save]").click();
    await expect(secTab.locator("[data-secret-link-form]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const project = realpathSync(scratchDir("secret-op-desktop-project-"));
    const ran = join(project, "ran-without-value");
    const script = join(project, "check-op.sh");
    writeFileSync(
      script,
      `#!/bin/sh
touch "${ran}"
case "$STAGING_KEY" in
  "${VALUE}") exit 33 ;;
  *) exit 99 ;;
esac
`,
    );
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

    const inject = async (id: string) => {
      const req = await promisify(execFile)(
        join(bin, SECRETS_COMMAND),
        [
          "inject",
          "--env",
          JSON.stringify({ STAGING_KEY: ref }),
          "--reason",
          "Read staging API",
          "--id",
          id,
          "--",
          script,
        ],
        { cwd: project, env: cmdEnv, encoding: "utf8" },
      );
      const { receipt } = decode(req.stdout) as { receipt: { request: string } };
      const card = shownCard(
        page,
        SECRET_APPROVAL_CARD_WORDS.titleProgram(["Staging API key"], "check-op.sh"),
      );
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Only this time" }).click();
      await expect(card).toHaveCount(0);
      return async () => {
        const res = await promisify(execFile)(
          join(bin, SECRETS_COMMAND),
          ["status", receipt.request],
          { cwd: project, env: cmdEnv, encoding: "utf8" },
        );
        return decode(res.stdout) as {
          receipt: { state: string; reason?: string; exitCode?: number };
          help?: string;
        };
      };
    };

    // An approved use delivers the value the prompt let through: exit 33 only for it.
    const delivered = await inject("op-desktop-use-1");
    await expect.poll(async () => (await delivered()).receipt.exitCode).toBe(33);
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);

    // Nobody answers 1Password's prompt from here on.
    writeFileSync(
      fixturePath,
      JSON.stringify({ ...opData, desktop: { account: ACCOUNT, prompt: "hang" } }),
    );
    const stalled = await inject("op-desktop-use-2");
    await expect
      .poll(async () => (await stalled()).receipt)
      .toMatchObject({ state: "unavailable", reason: "onepassword-prompt" });
    expect((await stalled()).help).toBe(SECRETS_CHECK_WORDS.onePasswordPrompt(HOME_NAME));
    expect(existsSync(ran)).toBe(false);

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

// Intent (INA-7, INA-10): where no 1Password app or no screen exists, or own-account linking
// is deferred (a Mac, or no value-free field ids), Settings says so and
// offers the service account instead of the own-account link.
for (const missing of ["no-app", "no-screen", "deferred"] as const) {
  test(`1Password own account: with ${missing} Settings says so and offers the service account`, async () => {
    const fixturePath = join(scratchDir("secret-op-missing-"), "onepassword.json");
    writeFileSync(fixturePath, JSON.stringify({ token: "ops_invented_unused", vaults: [] }));
    const launched = await launchSecrets({
      env: {
        INFINITARY_STAND_IN_ONEPASSWORD: fixturePath,
        INFINITARY_STAND_IN_ONEPASSWORD_DESKTOP: missing,
      },
    });
    try {
      const { app, page } = launched;
      await runFromSearch(app, page, "settings.integrations");
      const intTab = settingsSection(page, "integrations");
      await intTab.locator('[data-integration-connect="onepassword"]').click();
      await expect(intTab.locator(`[data-onepassword-${missing}]`)).toBeVisible();
      await expect(intTab.locator('[data-onepassword-mode="account"]')).toBeDisabled();
      await expect(intTab.locator('[data-onepassword-mode="service"]')).toBeChecked();
      await expect(intTab.locator("[data-onepassword-token]")).toBeVisible();
    } finally {
      await launched.close();
    }
  });
}
