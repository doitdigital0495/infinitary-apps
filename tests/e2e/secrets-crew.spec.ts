import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SECRETS_USE_ENDED_LEAD, SECRETS_USE_RESTARTED } from "../../src/core/orchestrator/wakes";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { askFirstmate } from "./lastTurn";
import type { LaunchedApp } from "./launch";
import { startMockProvider } from "./mockProvider";
import { readSavedData } from "./savedData";
import { savedText } from "./savedText";
import {
  PROTECTED_USE_DONE,
  PROTECTED_USE_PROMPT,
  PROTECTED_USE_REPORT,
  PROTECTED_USE_TITLE,
  protectedSecretUse,
} from "./scenarios/protectedSecretUse";
import { LABEL, programTitle, REFERENCE, SH, TOKEN } from "./secretsFixtures";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { cardMeta, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

// INF-1109's actual task path: the first mate starts the crewmate, its supervisor
// grants the command, and a terminal use resumes that same task through the inbox.
// Completion: one checked recipient run and a saved report, with no value in the
// model traffic. Data: a disposable credential and shell recipient. Prerequisites:
// built Electron and /bin/sh; model, native custody and confirmation stand in.
// No shared credentials, accounts, native stores or external requests are used.
test("a dispatched crewmate requests once and resumes after the protected use", async () => {
  const cwd = realpathSync(scratchDir("secrets-dispatched-recipient-"));
  const marker = join(cwd, "executions");
  writeFileSync(
    join(cwd, "check.sh"),
    `#!/bin/sh
[ "$SERVICE_TOKEN" = '${TOKEN}' ] || exit 1
printf 'ran\n' >> "$PWD/executions"
printf '%s' "$SERVICE_TOKEN"
`,
  );
  const launched = await launchSecrets({ scenarios: [protectedSecretUse(cwd, REFERENCE)] });
  const { app, page, userDataDir } = launched;
  try {
    // Trusted fixture entry only; the supervisor, task shell, approval and wake stay real.
    await app.evaluate(
      async (_electron, input) => {
        await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put(input);
      },
      {
        ref: REFERENCE,
        label: LABEL,
        value: TOKEN,
        expectedVersion: 0,
        expectedRevision: null,
        environment: "Disposable",
      },
    );
    await askFirstmate(page, PROTECTED_USE_PROMPT);
    // INF-1690's card names the secret and the task that asked, and says who asks:
    // since INF-7339's plan, piece 4, the task sits in the line above the title
    // and the reason's label names the crewmate.
    const title = programTitle([{ ref: REFERENCE, label: LABEL, environment: "Disposable" }], SH);
    const approval = shownCard(page, title);
    await expect(approval).toBeVisible();
    await expect(cardMeta(page, title)).toContainText(PROTECTED_USE_TITLE);
    await expect(cardBody(page, title).locator("body")).toContainText(
      SECRET_APPROVAL_CARD_WORDS.reason(PROTECTED_USE_TITLE),
    );
    await pressKey(
      approval.getByRole("button", { name: SECRETS_WORDS.once, exact: true }),
      "Enter",
    );
    await expect(shownCard(page, PROTECTED_USE_DONE)).toBeVisible();
    await expect
      .poll(() =>
        readSavedData(
          userDataDir,
          (db) =>
            (
              db.prepare("SELECT outcome FROM tasks WHERE title = ?").get(PROTECTED_USE_TITLE) as
                | { outcome: string | null }
                | undefined
            )?.outcome,
        ),
      )
      .toBe(PROTECTED_USE_REPORT);
    expect(readFileSync(marker, "utf8")).toBe("ran\n");
    const traffic = (launched.mockProvider?.requestBodies() ?? []).join("\n");
    expect(traffic).not.toContain(TOKEN);
    expect(traffic).not.toContain(Buffer.from(TOKEN).toString("base64"));
    for (const { file, text } of savedText(userDataDir)) {
      expect(text, file).not.toContain(TOKEN);
      expect(text, file).not.toContain(Buffer.from(TOKEN).toString("base64"));
    }
    expect(
      await app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
    ).toBe(1);
  } finally {
    await launched.close();
  }
});

// INF-7106 (INF-7080's session audit, finding 1): a crewmate told its run
// waits on the captain heard nothing more until the program ended. Here the
// approved program waits for a file only the crewmate's next step creates,
// so the check completes only when the crewmate hears the run started while
// it runs. Data: a disposable credential and shell recipient; model, native
// custody and confirmation stand in, and no shared account is used.
test("a dispatched crewmate hears its approved run start and acts while it runs", async () => {
  const cwd = realpathSync(scratchDir("secrets-started-recipient-"));
  const release = join(cwd, "go");
  writeFileSync(
    join(cwd, "check.sh"),
    `#!/bin/sh
[ "$SERVICE_TOKEN" = '${TOKEN}' ] || exit 1
waited=0
while [ ! -e "$PWD/go" ]; do
  waited=$((waited + 1))
  [ "$waited" -gt 300 ] && exit 2
  sleep 0.1
done
printf 'ran\n' >> "$PWD/executions"
`,
  );
  const launched = await launchSecrets({
    scenarios: [protectedSecretUse(cwd, REFERENCE, release)],
  });
  const { app, page } = launched;
  try {
    await app.evaluate(
      async (_electron, input) => {
        await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put(input);
      },
      {
        ref: REFERENCE,
        label: LABEL,
        value: TOKEN,
        expectedVersion: 0,
        expectedRevision: null,
        environment: "Disposable",
      },
    );
    await askFirstmate(page, PROTECTED_USE_PROMPT);
    const title = programTitle([{ ref: REFERENCE, label: LABEL, environment: "Disposable" }], SH);
    const approval = shownCard(page, title);
    await expect(approval).toBeVisible();
    await pressKey(
      approval.getByRole("button", { name: SECRETS_WORDS.once, exact: true }),
      "Enter",
    );
    await expect(shownCard(page, PROTECTED_USE_DONE)).toBeVisible();
    expect(readFileSync(join(cwd, "executions"), "utf8")).toBe("ran\n");
    const traffic = launched.mockProvider?.requestBodies() ?? [];
    const heard = (state: string) =>
      traffic.findIndex((body) =>
        new RegExp(`${SECRETS_USE_ENDED_LEAD} [\\w-]+: ${state}\\.`).test(body),
      );
    const heardStart = heard("started");
    const heardEnd = heard("completed");
    expect(heardStart).toBeGreaterThanOrEqual(0);
    expect(heardEnd).toBeGreaterThan(heardStart);
    expect(traffic.join("\n")).not.toContain(TOKEN);
  } finally {
    // The program ends by itself; this ends it at once whatever happened.
    writeFileSync(release, "");
    await launched.close();
  }
});

// INF-7106 (the approved plan's second part): a crewmate whose approved run
// the app's close cut off heard how it ended only at its own next status
// read. Here the app quits while the approved program runs, and the relaunch
// on the same data folder tells the crewmate, with no read of its own, that
// the run's outcome is unknown. Data: a disposable credential, a shell
// recipient and one stand-in model kept across the relaunch; custody and
// confirmation stand in, and no shared account is used.
test("a crewmate hears how its approved run ended when the app closed while it ran", async () => {
  const cwd = realpathSync(scratchDir("secrets-cut-off-recipient-"));
  const release = join(cwd, "go");
  writeFileSync(
    join(cwd, "check.sh"),
    `#!/bin/sh
[ "$SERVICE_TOKEN" = '${TOKEN}' ] || exit 1
: > "$PWD/running"
waited=0
while [ ! -e "$PWD/go" ]; do
  waited=$((waited + 1))
  [ "$waited" -gt 300 ] && exit 2
  sleep 0.1
done
`,
  );
  const provider = await startMockProvider({ scenarios: [protectedSecretUse(cwd, REFERENCE)] });
  let launched: LaunchedApp | undefined;
  try {
    launched = await launchSecrets({ reuseMockProvider: provider });
    const { app, page, userDataDir, homeDir } = launched;
    await app.evaluate(
      async (_electron, input) => {
        await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put(input);
      },
      {
        ref: REFERENCE,
        label: LABEL,
        value: TOKEN,
        expectedVersion: 0,
        expectedRevision: null,
        environment: "Disposable",
      },
    );
    await askFirstmate(page, PROTECTED_USE_PROMPT);
    const title = programTitle([{ ref: REFERENCE, label: LABEL, environment: "Disposable" }], SH);
    const approval = shownCard(page, title);
    await expect(approval).toBeVisible();
    await pressKey(
      approval.getByRole("button", { name: SECRETS_WORDS.once, exact: true }),
      "Enter",
    );
    await expect.poll(() => existsSync(join(cwd, "running"))).toBe(true);
    // The computer's custody outlives the app, so the relaunch opens the same Secrets.
    const slots = await app.evaluate(() =>
      [...(globalThis as SecretsJourneyGlobal).secretsJourney.custody.slots].map(
        ([slot, bytes]) => [slot, bytes.toString("base64")] as const,
      ),
    );
    // INF-7169: quitting while the approved program runs ends promptly. The
    // quit neither waits for the program nor stops it, so the launcher never
    // has to kill the app (docs/secrets.md, "Journal and reconciliation").
    expect(await launched.close()).toBe("quit");
    launched = undefined;
    const before = provider.requestBodies().length;
    launched = await launchSecrets({
      reuseMockProvider: provider,
      userDataDir,
      homeDir,
      leftCustody: new Map(slots.map(([slot, bytes]) => [slot, Buffer.from(bytes, "base64")])),
    });
    // The restart sentence tells this notice from an ordinary unknown end, which
    // a program dying while the app quit would also produce.
    const restarted = SECRETS_USE_RESTARTED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const cutOff = new RegExp(`${SECRETS_USE_ENDED_LEAD} [\\w-]+: unknown\\. ${restarted}`);
    // The crewmate's conversation is opened again from disk before it hears.
    await expect
      .poll(
        () =>
          provider
            .requestBodies()
            .slice(before)
            .some((body) => cutOff.test(body)),
        {
          timeout: 30_000,
        },
      )
      .toBe(true);
    expect(provider.requestBodies().join("\n")).not.toContain(TOKEN);
  } finally {
    // The orphaned program ends by itself; this ends it at once whatever happened.
    writeFileSync(release, "");
    await launched?.close();
    await provider.close();
  }
});
