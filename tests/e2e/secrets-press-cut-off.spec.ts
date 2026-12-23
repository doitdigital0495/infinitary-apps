import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { resizeWindow } from "./layout";
import { heroShot, windowShot } from "./pictures";
import { askAgainAfterCutOff, CUT_OFF_GOAL, endings } from "./scenarios/askAgainAfterCutOff";
import type { SecretsJourneyGlobal } from "./secretsHarness";
import { noteDone, showCard, shownCard, stageAtRest, stagePrepared } from "./stack";
import { pressKey } from "./windowKeys";
import {
  ask,
  homeAndComputer,
  MINI,
  projectWithOrigin,
  secretsView,
  stopHomesAndComputers,
} from "./workComputerSecrets";

const SH = basename(realpathSync("/bin/sh"));
const ENTRY = { ref: "release-upload", label: "Release upload", environment: "Production" };
const TOKEN = "invented-release-upload-token";

test.afterEach(stopHomesAndComputers);

// Intent: INA-451, the captain's goal: a Secrets use asked on a computer that
// runs work "starts its program whenever the captain approves it, or the card
// says it can no longer start". The home was killed between the press and its
// confirmation: the card read as chosen, nothing ran, and nobody was told.
// Custody, the confirmation and the crewmate's model are stand-ins; the kill,
// the restart, both computers' owners and the wake are the app's own.
test("an Allow the home's stop cut off says nothing ran, and the crewmate asks again", async () => {
  test.setTimeout(300_000);
  const cwd = realpathSync(scratchDir("secrets-press-cut-off-scripts-"));
  const ran = join(cwd, "ran");
  writeFileSync(
    join(cwd, "upload.sh"),
    `[ "$DEPLOY_KEY" = '${TOKEN}' ] && echo upload >> '${ran}'\n`,
  );
  const {
    app: first,
    deviceId,
    restartHome,
  } = await homeAndComputer([askAgainAfterCutOff(cwd, ENTRY.ref)]);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  await resizeWindow(first.app, first.page, { width: 1280, height: 860 });
  await first.app.evaluate(
    async (_electron, input) => {
      await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put(input);
    },
    { ...ENTRY, value: TOKEN, expectedVersion: 0, expectedRevision: null },
  );
  const { repo } = await first.page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin(), device: deviceId },
  );
  // e2e-typed-words: the captain asks for a task in the project that runs on the Mac mini
  await ask(first, "Upload the release from website.", [
    {
      name: "spawn_crewmate",
      args: {
        title: "Upload the release",
        goal: CUT_OFF_GOAL,
        user_words: "Upload the release from website.",
        repo_id: repo.id,
        shape: { skipped_plan_because: "One protected upload" },
      },
    },
  ]);
  const title = SECRET_APPROVAL_CARD_WORDS.titleProgram([ENTRY.label], SH);
  await expect
    .poll(() => secretsView(first.app).then((v) => v.uses.length), { timeout: 90_000 })
    .toBe(1);
  await showCard(first.page, title);
  await first.app.evaluate(() => {
    (globalThis as SecretsJourneyGlobal).secretsJourney.confirmation = new Promise(() => {});
  });
  await pressKey(
    shownCard(first.page, title).getByRole("button", { name: SECRETS_WORDS.task, exact: true }),
    "Enter",
  );
  await expect
    .poll(() =>
      first.app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
    )
    .toBe(1);
  // INA-549: the press took the card down; this one says where the password is awaited.
  const computer = await first.app.evaluate(
    () => (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.ownComputerName,
  );
  const waiting = shownCard(first.page, SECRET_APPROVAL_CARD_WORDS.waitingTitle(computer));
  await expect(waiting).toBeVisible();
  await stagePrepared(first.page);
  if (evidence) await windowShot(first.page, join(evidence, "after-allow-waiting.png"));
  const provider = first.mockProvider;
  if (!provider) throw new Error("The stand-in provider did not start.");
  const before = provider.requestBodies().length;

  const again = await restartHome();
  await resizeWindow(again.app, again.page, { width: 1280, height: 860 });
  const cutOff = SECRET_APPROVAL_CARD_WORDS.cutOffTitle;
  await showCard(again.page, cutOff);
  await expect(
    shownCard(again.page, SECRET_APPROVAL_CARD_WORDS.waitingTitle(computer)),
  ).toHaveCount(0);
  const note = shownCard(again.page, cutOff);
  const body = cardBody(again.page, cutOff);
  await expect(body.locator("p")).toHaveText(
    `${SECRET_APPROVAL_CARD_WORDS.cutOffBody(1)} ${SECRET_APPROVAL_CARD_WORDS.notStartedAskAgain}`,
  );
  await expect(body.locator("li")).toContainText([ENTRY.label]);
  await expect(body.locator("li")).toContainText([MINI]);
  await expect(body.locator("li")).toContainText([CUT_OFF_GOAL]);
  if (evidence) {
    await again.page.screenshot({ path: join(evidence, "note-after-restart.png") });
    await heroShot(again.app, again.page, {
      region: note,
      name: "secrets-press-cut-off",
      dir: evidence,
    });
  }

  // The crewmate heard it, read the same ending on its own computer, and asked again.
  await expect
    .poll(
      async () =>
        (await secretsView(again.app)).history
          .map((use) => `${use.state} on ${use.computer}`)
          .sort(),
      { timeout: 60_000 },
    )
    .toEqual([`invalidated on ${MINI}`, `waiting on ${MINI}`]);
  expect(existsSync(ran)).toBe(false);
  const cut = (await secretsView(again.app)).history.find((use) => use.state === "invalidated");
  const heard = () =>
    provider
      .requestBodies()
      .slice(before)
      .filter((b) => b.includes(CUT_OFF_GOAL));
  await pressKey(noteDone(again.page, note), "Enter");
  await showCard(again.page, title);
  if (evidence) {
    await stageAtRest(again.page);
    await again.page.screenshot({ path: join(evidence, "asked-again.png") });
  }
  await pressKey(
    shownCard(again.page, title).getByRole("button", { name: SECRETS_WORDS.once, exact: true }),
    "Enter",
  );
  await expect.poll(() => existsSync(ran), { timeout: 30_000 }).toBe(true);
  await expect
    .poll(() => endings(heard().at(-1) ?? "", "completed").length, { timeout: 60_000 })
    .toBe(1);
  expect(readFileSync(ran, "utf8")).toBe("upload\n");
  const last = heard().at(-1) ?? "";
  if (evidence) writeFileSync(join(evidence, "crewmate-conversation.json"), last);
  expect(endings(last, "invalidated")).toHaveLength(1);
  expect(last).toContain(String.raw`request: ${cut?.request}\n  state: invalidated`);
});
