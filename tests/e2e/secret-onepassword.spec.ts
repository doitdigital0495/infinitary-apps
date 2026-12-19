import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { hostEnv } from "../../src/core/hostEnv";
import type { StandInOnePasswordData } from "../../src/core/integrations/providers/onepassword/client";
import { SECRETS_COMMAND } from "../../src/core/secrets/requests";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_RECOVERY_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import type { LaunchedApp } from "./launch";
import {
  connectAccount,
  LINKED,
  linkCredential,
  linkedAccount,
  runWithLinked,
} from "./linkedCredential";
import { regionShot } from "./pictures";
import { savedText } from "./savedText";
import { launchSecrets, type SecretsJourneyGlobal, secretsArea } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

const TASK = { id: "secret-op-proof-task", title: "Use linked 1Password credential" };
const SA_TOKEN = "ops_invented_e2e_service_account_token_9482";
const SA_TOKEN_ROTATED = "ops_invented_e2e_service_account_token_rotated_6104";
const VALUE_V1 = "op_invented_e2e_secret_v1_7a3c9e";
const VALUE_V2 = "op_invented_e2e_secret_v2_4b8d1f";
const VALUE_ASK = "op_invented_e2e_ask_secret_5c2e6a";

// Intent: connect 1Password via service account token in SecretField (with write
// and multi-vault warnings and zero agent actions), link items via picker and Ask
// card Choose from 1Password, read live values after consumed journal line with
// rotation (no caching), replace the service account token while keeping existing
// links working, record vault/item/last-edited history metadata, Stop sharing and
// Disconnect, and verify no invented value appears in any saved file, card,
// SQLite record or inbox.
test("1Password live linked credentials: connect, link, inject with rotation, ask card, stop sharing and disconnect without leaking values", async () => {
  const fixtureDir = scratchDir("secret-op-fixture-");
  const fixturePath = join(fixtureDir, "onepassword.json");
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
            fields: [{ id: "field-token", label: "credential", value: VALUE_V1 }],
          },
          {
            id: "item-metrics",
            title: "Metrics Key",
            updatedAt: 1_760_000_010_000,
            fields: [{ id: "field-key", label: "api_key", value: VALUE_ASK }],
          },
        ],
      },
      {
        id: "vault-extra",
        name: "Extra Vault",
        items: [],
      },
    ],
  };
  writeFileSync(fixturePath, JSON.stringify(opData));

  const launched = await launchSecrets({
    env: { INFINITARY_STAND_IN_ONEPASSWORD: fixturePath },
  });
  const { app, page, userDataDir } = launched;
  try {
    // 1. Connect 1Password in Settings -> Integrations using SecretField.
    await runFromSearch(app, page, "settings.integrations");
    const intTab = settingsSection(page, "integrations");
    await expect(intTab.locator('[data-integration-connect="onepassword"]')).toBeVisible();
    await intTab.locator('[data-integration-connect="onepassword"]').click();
    await expect(intTab.locator("[data-onepassword-setup]")).toBeVisible();
    // The stand-in offers an own account too, so this journey picks the service account.
    await intTab.locator('[data-onepassword-mode="service"]').click();
    await intTab.locator("[data-onepassword-token]").fill(SA_TOKEN);
    await intTab.locator("[data-onepassword-submit]").click();

    await expect(intTab.locator('[data-integration-row="onepassword"]')).toBeVisible();
    await expect(intTab.locator("[data-onepassword-vaults]")).toContainText("Infinitary Staging");
    await expect(intTab.locator("[data-onepassword-vaults]")).toContainText("Extra Vault");
    await expect(intTab.locator("[data-onepassword-readonly-advice]")).toBeVisible();
    await expect(intTab.locator("[data-onepassword-warn-multi]")).toBeVisible();
    await expect(intTab.locator("[data-onepassword-no-actions]")).toBeVisible();

    // Verify 0 agent actions on the 1Password integration.
    const intList = await page.evaluate(() => window.infinitary.integrations.list());
    const opRow = intList.integrations.find((row) => row.kind === "onepassword");
    expect(opRow?.actions).toEqual([]);

    // 2. Link an item from Settings -> Secrets using the Vault/Item/Field picker.
    await runFromSearch(app, page, "settings.secrets");
    const secTab = settingsSection(page, "secrets");
    await expect(secTab.locator("[data-secret-link-op]")).toBeVisible();
    await secTab.locator("[data-secret-link-op]").click();
    await expect(secTab.locator("[data-secret-link-form]")).toBeVisible();
    await secTab.locator("[data-onepassword-vault]").selectOption("vault-staging");
    await expect(secTab.locator("[data-onepassword-item]")).toBeVisible();
    await secTab.locator("[data-onepassword-item]").selectOption("item-grafana");
    await expect(secTab.locator("[data-onepassword-field]")).toBeVisible();
    await secTab.locator("[data-onepassword-field]").selectOption("field-token");
    await expect(secTab.locator("[data-secret-link-resolved]")).toContainText("Grafana Read-Only");
    await secTab.locator("[data-secret-link-label]").fill("Grafana token");
    await secTab.locator("[data-secret-link-env]").fill("Staging");
    await secTab.locator("[data-secret-link-save]").click();
    await expect(secTab.locator("[data-secret-link-form]")).toHaveCount(0);

    // Link is sealed in links/, while values/ holds only the hidden service account token.
    const linksDir = join(userDataDir, "secrets", "links");
    expect(existsSync(linksDir)).toBe(true);
    expect(readdirSync(linksDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

    // 3. Close Settings and run infinitary-secrets-axi inject from a crew task.
    await page.keyboard.press("Escape");

    const project = realpathSync(scratchDir("secret-op-project-"));
    const script = join(project, "check-op.sh");
    writeFileSync(
      script,
      `#!/bin/sh
case "$GRAFANA_TOKEN" in
  "${VALUE_V1}") exit 11 ;;
  "${VALUE_V2}") exit 22 ;;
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
      const granted = services.taskCommands.grant("secret-op-proof", {
        secrets: services.secrets.commandFor({ task: task.id }),
      });
      return { shell: granted, ref: linked.ref };
    }, TASK);
    const [bin] = shell.path;
    if (!bin) throw new Error("No command bin folder.");
    const cmdEnv = { ...hostEnv(), ...shell.env, PATH: [...shell.path, hostEnv().PATH].join(":") };

    // First inject -> Asks you -> approve -> exit 11 (VALUE_V1).
    const req1 = await promisify(execFile)(
      join(bin, SECRETS_COMMAND),
      [
        "inject",
        "--env",
        JSON.stringify({ GRAFANA_TOKEN: ref }),
        "--reason",
        "Read staging dashboard",
        "--id",
        "op-use-1",
        "--",
        script,
      ],
      { cwd: project, env: cmdEnv, encoding: "utf8" },
    );
    const parsed1 = decode(req1.stdout) as { receipt: { request: string; state: string } };
    expect(parsed1.receipt.state).toBe("waiting");
    const useCard1 = shownCard(
      page,
      SECRET_APPROVAL_CARD_WORDS.titleProgram(["Grafana token"], "check-op.sh"),
    );
    await expect(useCard1).toBeVisible();
    await useCard1.getByRole("button", { name: "Only this time" }).click();
    await expect(useCard1).toHaveCount(0);

    await expect
      .poll(async () => {
        const res = await promisify(execFile)(
          join(bin, SECRETS_COMMAND),
          ["status", parsed1.receipt.request],
          { cwd: project, env: cmdEnv, encoding: "utf8" },
        );
        return (decode(res.stdout) as { receipt: { state: string; exitCode?: number } }).receipt;
      })
      .toEqual({ request: parsed1.receipt.request, state: "completed", exitCode: 11 });

    // Rotate value in stand-in 1Password -> second inject gets VALUE_V2 (exit 22, no caching).
    opData.vaults[0]!.items[0]!.fields[0]!.value = VALUE_V2;
    opData.vaults[0]!.items[0]!.updatedAt = 1_760_000_060_000;
    writeFileSync(fixturePath, JSON.stringify(opData));

    const req2 = await promisify(execFile)(
      join(bin, SECRETS_COMMAND),
      [
        "inject",
        "--env",
        JSON.stringify({ GRAFANA_TOKEN: ref }),
        "--reason",
        "Read staging dashboard after rotation",
        "--id",
        "op-use-2",
        "--",
        script,
      ],
      { cwd: project, env: cmdEnv, encoding: "utf8" },
    );
    const parsed2 = decode(req2.stdout) as { receipt: { request: string; state: string } };
    const useCard2 = shownCard(
      page,
      SECRET_APPROVAL_CARD_WORDS.titleProgram(["Grafana token"], "check-op.sh"),
    );
    await expect(useCard2).toBeVisible();
    await useCard2.getByRole("button", { name: "Only this time" }).click();
    await expect(useCard2).toHaveCount(0);

    await expect
      .poll(async () => {
        const res = await promisify(execFile)(
          join(bin, SECRETS_COMMAND),
          ["status", parsed2.receipt.request],
          { cwd: project, env: cmdEnv, encoding: "utf8" },
        );
        return (decode(res.stdout) as { receipt: { state: string; exitCode?: number } }).receipt;
      })
      .toEqual({ request: parsed2.receipt.request, state: "completed", exitCode: 22 });

    // 3b. Replace the service account token (narrowing vault scope to a single vault)
    // and verify the existing link still works with no re-linking required.
    opData.token = SA_TOKEN_ROTATED;
    opData.vaults = [opData.vaults[0]!];
    writeFileSync(fixturePath, JSON.stringify(opData));
    await runFromSearch(app, page, "settings.integrations");
    await intTab.locator("[data-onepassword-replace]").click();
    await expect(intTab.locator("[data-onepassword-setup]")).toBeVisible();
    await intTab.locator("[data-onepassword-token]").fill(SA_TOKEN_ROTATED);
    await intTab.locator("[data-onepassword-submit]").click();
    await expect(intTab.locator("[data-onepassword-setup]")).toHaveCount(0);
    await expect(intTab.locator("[data-onepassword-readonly-advice]")).toBeVisible();
    await expect(intTab.locator("[data-onepassword-warn-multi]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const req3 = await promisify(execFile)(
      join(bin, SECRETS_COMMAND),
      [
        "inject",
        "--env",
        JSON.stringify({ GRAFANA_TOKEN: ref }),
        "--reason",
        "Read staging dashboard after token replacement",
        "--id",
        "op-use-3",
        "--",
        script,
      ],
      { cwd: project, env: cmdEnv, encoding: "utf8" },
    );
    const parsed3 = decode(req3.stdout) as { receipt: { request: string; state: string } };
    const useCard3 = shownCard(
      page,
      SECRET_APPROVAL_CARD_WORDS.titleProgram(["Grafana token"], "check-op.sh"),
    );
    await expect(useCard3).toBeVisible();
    await useCard3.getByRole("button", { name: "Only this time" }).click();
    await expect(useCard3).toHaveCount(0);
    await expect
      .poll(async () => {
        const res = await promisify(execFile)(
          join(bin, SECRETS_COMMAND),
          ["status", parsed3.receipt.request],
          { cwd: project, env: cmdEnv, encoding: "utf8" },
        );
        return (decode(res.stdout) as { receipt: { state: string; exitCode?: number } }).receipt;
      })
      .toEqual({ request: parsed3.receipt.request, state: "completed", exitCode: 22 });

    // 4. Crew ask card: Choose from 1Password using pasted op:// reference.
    await app.evaluate(async (_electron, taskId) => {
      const services = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services;
      await services.secrets.askToKeep(taskId, {
        id: "ask-op-1",
        reason: "Need metrics API key",
        secrets: [{ name: "Metrics API key", place: "Staging" }],
      });
    }, TASK.id);
    const askFieldset = page.locator("[data-secret-ask]").first();
    await expect(askFieldset).toBeVisible();
    await askFieldset.locator('[data-secret-ask-op="s1"]').click();
    await askFieldset.locator('[data-onepassword-mode="ref"]').click();
    await askFieldset
      .locator("[data-onepassword-ref]")
      .fill("op://Infinitary Staging/Metrics Key/api_key");
    await askFieldset.locator("[data-onepassword-resolve]").click();
    await expect(askFieldset.locator('[data-secret-ask-linked="s1"]')).toContainText("Metrics Key");
    await page.getByRole("button", { name: "Save secret" }).click();
    await expect(askFieldset).toHaveCount(0);

    // Both links now exist in links/.
    expect(readdirSync(linksDir).filter((f) => f.endsWith(".json"))).toHaveLength(2);

    // 5. Inspect Use history in Settings -> Secrets for vault/item names, IDs and last-edited time.
    await runFromSearch(app, page, "settings.secrets");
    await secretsArea(page, "history");
    const linkedHistory = secTab.locator("[data-secret-history-linked]").first();
    await expect(linkedHistory).toContainText("Infinitary Staging");
    await expect(linkedHistory).toContainText("vault-staging");
    await expect(linkedHistory).toContainText("Grafana Read-Only");
    await expect(linkedHistory).toContainText("item-grafana");

    // 6. Stop sharing one link in Settings -> Secrets.
    await secTab.locator("[data-secrets-management-back]").click();
    await secTab.locator("summary", { hasText: "Grafana token" }).click();
    await secTab.locator(`[data-secret-stop-sharing="${ref}"]`).click();
    await secTab.getByRole("button", { name: "Stop sharing", exact: true }).last().click();
    await expect(secTab.locator("summary", { hasText: "Grafana token" })).toHaveCount(0);
    expect(readdirSync(linksDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

    // 7. Disconnect 1Password in Settings -> Integrations -> forgets hidden token and removes remaining links.
    await runFromSearch(app, page, "settings.integrations");
    await intTab.locator("[data-onepassword-disconnect]").click();
    await expect(intTab.locator('[data-integration-row="onepassword"]')).toHaveCount(0);
    expect(readdirSync(linksDir).filter((f) => f.endsWith(".json"))).toHaveLength(0);
    const valuesDir = join(userDataDir, "secrets", "values");
    expect(
      existsSync(valuesDir) ? readdirSync(valuesDir).filter((f) => f.endsWith(".json")) : [],
    ).toHaveLength(0);

    // 8. Scan every saved file, card, SQLite record and inbox: zero occurrences of any invented value or token.
    const saved = savedText(userDataDir);
    for (const { file, text } of saved) {
      for (const secret of [SA_TOKEN, SA_TOKEN_ROTATED, VALUE_V1, VALUE_V2, VALUE_ASK]) {
        expect(text, file).not.toContain(secret);
      }
    }
  } finally {
    await launched.close();
  }
});

// Intent: an encrypted backup carries linked credentials with the stored ones,
// so a computer that starts over from the backup needs no item linked again.
// The first home connects 1Password, links one item, stores one secret and
// saves a backup in Settings. The second home never knew the first: it restores
// the backup, shows both rows, and answers unavailable for the linked one until
// the captain connects 1Password there, after which the same row reads the live
// value. Data: an invented account read by both homes, as one 1Password account
// is. Completion: the rows, the two uses' end states, and no invented value or
// token in either home's files or the archive. Native custody, file choices,
// confirmation and 1Password stand in; no account or network is reached.
test("a linked credential comes back from an encrypted backup on a new home and works once 1Password is connected there", async () => {
  test.setTimeout(180_000);
  const env = { INFINITARY_STAND_IN_ONEPASSWORD: linkedAccount() };
  const stored = { label: "Deploy key", value: "invented-stored-deploy-key-3f70" };
  const homes: LaunchedApp[] = [];
  const recovery = (home: LaunchedApp) =>
    settingsSection(home.page, "secrets").getByRole("region", {
      name: SECRETS_RECOVERY_WORDS.region,
      exact: true,
    });
  const row = (home: LaunchedApp, label: string) =>
    settingsSection(home.page, "secrets").locator("summary", { hasText: label });
  try {
    const first = await launchSecrets({ env });
    homes.push(first);
    await connectAccount(first);
    const ref = await linkCredential(first);
    await first.app.evaluate(async (_electron, { label, value }) => {
      await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put({
        label,
        environment: "",
        value,
        expectedVersion: 0,
        expectedRevision: null,
      });
    }, stored);
    await runFromSearch(first.app, first.page, "settings.secrets");
    await expect(row(first, LINKED.label)).toBeVisible();
    await expect(row(first, stored.label)).toBeVisible();
    await secretsArea(first.page, "copy");
    await pressKey(
      recovery(first).getByRole("button", { name: SECRETS_RECOVERY_WORDS.saveButton, exact: true }),
      "Enter",
    );
    await expect(settingsSection(first.page, "secrets").getByRole("status")).toHaveText(
      SECRETS_RECOVERY_WORDS.save.saved,
    );
    const files = await first.app.evaluate(
      () => (globalThis as SecretsJourneyGlobal).secretsJourney.recovery,
    );
    await first.close();

    const second = await launchSecrets({ env });
    homes.push(second);
    const section = settingsSection(second.page, "secrets");
    await second.app.evaluate((_electron, { archive, key }) => {
      Object.assign((globalThis as SecretsJourneyGlobal).secretsJourney.recovery, { archive, key });
    }, files);
    await runFromSearch(second.app, second.page, "settings.secrets");
    await secretsArea(second.page, "copy");
    await pressKey(
      recovery(second).getByRole("button", {
        name: SECRETS_RECOVERY_WORDS.restoreButton,
        exact: true,
      }),
      "Enter",
    );
    await expect(section.getByRole("status")).toHaveText(SECRETS_RECOVERY_WORDS.restore.restored);
    await pressKey(section.locator("[data-secrets-management-back]"), "Enter");
    await expect(row(second, stored.label)).toBeVisible();
    await regionShot(section, test.info().outputPath("restored-secrets.png"));
    await expect(row(second, LINKED.label)).toBeVisible();
    await row(second, LINKED.label).click();
    await expect(section.locator(`[data-secret-linked-source="${ref}"]`)).toContainText(
      LINKED.target.itemName,
    );
    await second.page.keyboard.press("Escape");

    expect(await runWithLinked(second, ref, "before-connecting")).toEqual({
      state: "unavailable",
      exitCode: undefined,
    });

    await runFromSearch(second.app, second.page, "settings.integrations");
    const integrations = settingsSection(second.page, "integrations");
    await integrations.locator('[data-integration-connect="onepassword"]').click();
    await integrations.locator('[data-onepassword-mode="service"]').click();
    await integrations.locator("[data-onepassword-token]").fill(LINKED.token);
    await integrations.locator("[data-onepassword-submit]").click();
    await expect(integrations.locator('[data-integration-row="onepassword"]')).toBeVisible();
    await second.page.keyboard.press("Escape");

    expect(await runWithLinked(second, ref, "after-connecting")).toEqual({
      state: "completed",
      exitCode: 11,
    });
    await runFromSearch(second.app, second.page, "settings.secrets");
    await expect(row(second, LINKED.label)).toHaveCount(1);

    const saved = [...homes.flatMap((home) => savedText(home.userDataDir))];
    saved.push({ file: files.archive, text: readFileSync(files.archive, "latin1") });
    for (const { file, text } of saved)
      for (const secret of [LINKED.token, LINKED.value, stored.value])
        expect(text, file).not.toContain(secret);
  } finally {
    for (const home of homes.reverse()) await home.close().catch(() => {});
  }
});
