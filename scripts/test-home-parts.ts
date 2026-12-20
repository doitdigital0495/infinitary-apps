import type { AndroidPart } from "./android-test-plan.ts";
import type { PhonePart } from "./phone-test-plan.ts";

/**
 * Marks a path the test home loads that no part owns: its own machinery, which every part's start or every request
 * runs, or what only a test no check runs asks for. The iPhone's chooser runs its short smoke part for it, as for any
 * phone input no part owns, and Android's every part, as for any path the Android check reads that no part owns.
 */
export const SHARED = "shared";

export type TestHomeRow = {
  /** Repository paths; one ending in "/" names every file under it. */
  paths: readonly string[];
  iphone: readonly PhonePart[] | typeof SHARED;
  android: readonly AndroidPart[] | typeof SHARED;
};

const TASK_UPDATES = [
  "task-updates-bottom",
  "task-updates-middle",
  "task-updates-finish",
  "task-updates-start",
  "task-updates-finish-middle",
  "task-updates-open-done",
  "task-updates-short",
  "task-updates-finish-short",
] as const satisfies readonly (PhonePart & AndroidPart)[];

// The parts whose tests run the crew cards' fixtures, or a fixture that puts every card away with them first.
const CREW_CARDS = {
  iphone: [
    "card-questions", "cards-reader", "languages", "task-files", "cards-top-bar", "cards-place", "fold", "cards-drafts",
    "cards-diagram", "cards-revised-scroll", "cards-run", "tasks-rest", "cards-swipe",
  ],
  android: ["card-questions", "cards-reader", "task-files", "cards-edges", "cards-diagram", "cards-revised-scroll", "cards-run", "tasks-rest"],
} as const satisfies Omit<TestHomeRow, "paths">;

const PANELS = { iphone: ["panels", "panels-files", "project-filter"], android: ["panels", "panels-files"] } as const satisfies Omit<TestHomeRow, "paths">;
const SCENE = { iphone: ["cards-revise", "join-away", "join-read", "rest", "talk-compose"], android: ["join-away"] } as const satisfies Omit<TestHomeRow, "paths">;
const CARDS_FIXTURE = ["body-field", "cards-form", "cards-media", "talk-drafts"] as const satisfies readonly (PhonePart & AndroidPart)[];

/**
 * What the phone check's test home loads or copies, and the parts whose tests use each path: the iPhone's on an
 * affected phone.yml request (scripts/affected-phone.ts, through scripts/phone-part-owners.ts) and Android's on an
 * affected android.yml request (`journeyReach` in scripts/android-test-plan.ts). The test home is
 * tests/helpers/phoneHome.ts, the second computer it starts in a process of its own, and scripts/phone-test-home.ts,
 * which starts one for each Android journey. A part uses a path when its test calls a test home command the path
 * answers or seeds, or the path is a fixture such a command copies; a module only such paths load takes their parts.
 * An empty list means no test on that platform uses it. tests/phone-ci.test.ts walks what the test home loads at run
 * time, with the data files and fixtures it names, and refuses one with no row here.
 */
export const TEST_HOME_PARTS: readonly TestHomeRow[] = [
  // The control server and what answers every part's requests: ports, waits, scratch folders, request bodies and the
  // scripted phone it reads the published contract with.
  { paths: [
    "tests/helpers/phoneHome.ts",
    "tests/helpers/phoneControlBody.ts",
    "tests/helpers/claimedPort.ts",
    "tests/helpers/disposableCustody.ts",
    "tests/helpers/dnsSdStandIn.ts",
    "tests/helpers/scriptedClient.ts",
    "tests/helpers/budgets.ts",
    "tests/helpers/loadClock.ts",
    "tests/helpers/scratchDirs.ts",
    "tests/helpers/runScratchFolders.ts",
    "scripts/moduleRunner.ts",
  ], iphone: SHARED, android: SHARED },
  // The model stand-in every crewmate and first mate turn of the test home runs on, and what it loads.
  { paths: [
    "tests/e2e/mockProvider.ts",
    "tests/e2e/mockModels.ts",
    "tests/e2e/crewScripts.ts",
    "tests/e2e/providerRequest.ts",
    "tests/e2e/starters.ts",
    "tests/e2e/apiWriteCases.ts",
    "tests/e2e/githubStub.ts",
    "tests/e2e/githubStubTypes.ts",
    "tests/e2e/savedData.ts",
    "tests/helpers/anthropicDialect.ts",
    "tests/helpers/completionCard.ts",
    "tests/fixtures/forge/measurement.zip",
  ], iphone: SHARED, android: SHARED },
  // Built on every start, and no part's test calls its command.
  { paths: ["tests/helpers/phoneBackgroundWaits.ts"], iphone: SHARED, android: SHARED },
  // The device gates never run the local test home (INF-827); every Android journey starts its own through it.
  { paths: ["scripts/phone-test-home.ts"], iphone: [], android: SHARED },
  // The removal the join-away part and the app-hosted tests start from, and the weak-link part's removal check (INF-6476).
  { paths: ["tests/helpers/phoneRemove.ts"], iphone: ["join-away", "rest", "weak-link"], android: ["join-away"] },
  { paths: ["tests/helpers/phoneAskedCards.ts"], iphone: ["cards-merge"], android: [] },
  { paths: ["tests/helpers/phoneCardFiles.ts"], iphone: ["cards-files", "task-files", "cards-merge", "panels", "rest", "talk-compose"], android: ["cards-files", "panels"] },
  { paths: ["tests/helpers/phoneCardReads.ts", "tests/helpers/sqlProcessBundle.ts"], iphone: ["cards-reads"], android: ["cards-reads"] },
  { paths: ["tests/helpers/phoneCarried.ts"], iphone: ["cards-carried"], android: [] },
  // The catch-up check's board and away traffic (PhoneCatchUpTests, in the rest part); the weak-link part cleans up after it.
  { paths: ["tests/helpers/phoneCatchUp.ts"], iphone: ["rest", "weak-link"], android: [] },
  // The crew cards' fixtures, and the revising card they answer, which no test raises now.
  { paths: ["tests/helpers/phoneCrewCards.ts", "tests/helpers/phoneRevisingCard.ts"], ...CREW_CARDS },
  // The Google sign-in stand-in, and the MCP stand-ins it serves, one of which also asks the crew cards' Google question.
  { paths: [
    "tests/helpers/phoneGoogle.ts",
    "tests/helpers/googleStandIn.ts",
    "tests/helpers/calendarStandIn.ts",
    "tests/helpers/docsSheetsMcpStandIn.ts",
    "tests/helpers/driveMcpStandIn.ts",
  ], iphone: ["google"], android: ["google"] },
  { paths: ["tests/helpers/googleMcpStandIn.ts"], iphone: [...CREW_CARDS.iphone, "google"], android: [...CREW_CARDS.android, "google"] },
  // The App Store pictures' launch world, which only the store test asks for: scripts/app-store-pictures.ts runs that
  // test on a person's Mac and no check does, so the iPhone's check starts a test home that builds it, and no Android
  // test asks for it.
  { paths: ["tests/helpers/phoneLaunchWorld.ts", "tests/fixtures/app-store/launch/"], iphone: SHARED, android: [] },
  { paths: ["tests/helpers/phoneMoveCard.ts"], iphone: ["languages"], android: [] },
  { paths: ["tests/helpers/phoneMoveReach.ts"], iphone: ["move-reach"], android: [] },
  { paths: ["tests/helpers/phoneNewCards.ts"], iphone: ["cards-merge", "cards-new"], android: ["cards-new"] },
  // The panel controls and the frame library they build each panel's page with.
  { paths: [
    "tests/helpers/phonePanels.ts",
    "scripts/frame-lib.ts",
    "scripts/brand-vite.ts",
    "scripts/brand-words.ts",
    "scripts/github-errors.ts",
  ], ...PANELS },
  // Phone generators the frame library loads: Android's check reads them for every part already.
  { paths: ["scripts/generate-messages.ts", "scripts/phone-android.ts"], iphone: PANELS.iphone, android: SHARED },
  // The fixture panels the panel controls copy: panels seeds every phone-panels fixture and the runbook's reading
  // list, project-filter the tally and the reading list, and panels-files the reports panel.
  { paths: ["tests/fixtures/phone-panels/"], iphone: ["panels"], android: ["panels"] },
  { paths: ["tests/fixtures/phone-panels/phone-tally/", "tests/fixtures/panel-cards/reading-list/"], iphone: ["panels", "project-filter"], android: ["panels"] },
  { paths: ["tests/fixtures/panel-files/reports/"], iphone: ["panels-files"], android: ["panels-files"] },
  { paths: ["tests/helpers/phoneProjectFilter.ts"], iphone: ["project-filter", "project-filter-cards"], android: ["project-filter"] },
  { paths: ["tests/helpers/phonePushRelay.ts"], iphone: ["push", "homes"], android: ["push"] },
  // The recordings a journey starts just before the motion it keeps.
  { paths: ["tests/helpers/phoneRecordings.ts"], iphone: ["cards-form", "cards-media", "join-activity", "rest"], android: [] },
  { paths: ["tests/helpers/phoneRevisedCard.ts"], iphone: ["cards-revised-scroll"], android: ["cards-revised-scroll"] },
  // The talk parts' task and its tags, and the Backlog row for a long press and a swipe.
  { paths: ["tests/helpers/phoneRowMoves.ts"], iphone: ["fold", "rest", "talk-compose", "talk-drafts", "talk-tasks"],
    android: ["card-questions", "cards-files", "panels", "panels-files", "sent-rows", "talk-drafts", "task-files"] },
  { paths: ["tests/helpers/phoneRunCard.ts"], iphone: ["cards-run"], android: ["cards-run"] },
  // The native scene's readings, and the delivery facts it seeds beside the panel controls.
  { paths: ["tests/helpers/phoneScene.ts"], ...SCENE },
  { paths: ["tests/helpers/taskDelivery.ts"], iphone: [...SCENE.iphone, ...PANELS.iphone], android: [...SCENE.android, ...PANELS.android] },
  { paths: ["tests/helpers/phoneSceneDrift.ts"], iphone: ["scene-drift"], android: [] },
  // The second computer, which the test home starts in a process of its own.
  { paths: ["tests/helpers/phoneSecondHome.ts", "tests/helpers/phoneSecondHomeProcess.ts"], iphone: ["homes"], android: ["homes"] },
  { paths: ["tests/helpers/phoneSecretAsk.ts"], iphone: ["cards-secret"], android: ["cards-secret"] },
  // Android checks Secrets approvals in a part of its own; the iPhone in its rest part.
  { paths: ["tests/helpers/phoneSecretBrings.ts"], iphone: ["cards-secret-bring", "rest"], android: ["cards-secret-bring", "secrets-approvals"] },
  { paths: ["tests/helpers/phoneSecretUses.ts", "tests/helpers/phoneSecretsElsewhere.ts"], iphone: ["rest"], android: ["secrets-approvals"] },
  { paths: ["tests/helpers/phoneSentRows.ts"], iphone: ["cards-files", "sent-rows"], android: ["sent-rows"] },
  // The Settings pages' accounts, rules and usage, and the appearance commands beside them: the panels part turns the
  // music on, and the join-read part saves and removes an own theme (INF-7024).
  { paths: [
    "tests/helpers/phoneSettings.ts",
    "tests/e2e/accountFixtures.ts",
    "tests/e2e/projectSeed.ts",
    "tests/e2e/quotaFixtures.ts",
  ], iphone: ["settings-pages", "panels", "panels-files", "join-read", "homes"], android: ["homes", "panels"] },
  { paths: ["tests/helpers/phoneSsh.ts", "tests/helpers/sshServer.ts"], iphone: ["address"], android: ["address", "address-android-10"] },
  { paths: ["tests/helpers/phoneSwipeFixture.ts"], iphone: ["cards-swipe"], android: [] },
  { paths: ["tests/helpers/phoneTakeOver.ts"], iphone: ["take-over"], android: ["take-over"] },
  // The talk parts' writes, which the test home records on every request (`TALK_WRITES`) and the talk parts read back,
  // as the project filter's sent message and the merge card's question runs do.
  { paths: ["tests/helpers/phoneTalk.ts"],
    iphone: ["cards-merge", "cards-run", "cards-secret", "fold", "homes", "move-reach", "project-filter", "push", "rest", "sent-rows",
      "talk-compose", "talk-drafts", "talk-tasks"],
    android: ["card-questions", "cards-files", "panels", "panels-files", "project-filter", "sent-rows", "talk-drafts", "task-files"] },
  { paths: ["tests/helpers/phoneTaskFixtures.ts"], iphone: TASK_UPDATES, android: TASK_UPDATES },
  // A task record's files: its clips and sound.
  { paths: [
    "tests/helpers/phoneTaskFiles.ts",
    "tests/helpers/mp4Fixture.ts",
    "tests/fixtures/demo/moving-box-sound.mp4",
    "tests/fixtures/sound/tone.m4a",
  ], iphone: ["task-files"], android: ["task-files"] },
  // The cards fixture's clip and sound; the clip is a task record's file too.
  { paths: ["tests/fixtures/sound/tone.wav"], iphone: CARDS_FIXTURE, android: CARDS_FIXTURE },
  { paths: ["tests/fixtures/demo/moving-box.mp4", "tests/e2e/pictureFixtures.ts"], iphone: [...CARDS_FIXTURE, "task-files"], android: [...CARDS_FIXTURE, "task-files"] },
  { paths: ["tests/helpers/phoneTasksRest.ts"], iphone: ["tasks-rest"], android: ["tasks-rest"] },
  { paths: ["tests/helpers/replyReading.ts"], iphone: ["cards-media", "talk-compose"], android: ["cards-media"] },
  { paths: ["tests/helpers/architectureMap.ts", "tests/helpers/architectureMap.json"], iphone: ["cards-diagram"], android: ["cards-diagram"] },
];

const names = (path: string, owned: string) => owned.endsWith("/") ? path.startsWith(owned) : path === owned;

/**
 * The parts on one platform whose tests use a path the test home loads or copies: every row naming it counts, and any
 * that shares it makes it `SHARED`. Undefined for a path no row names.
 */
export function testHomeParts(path: string, platform: "iphone" | "android"): readonly string[] | typeof SHARED | undefined {
  const rows = TEST_HOME_PARTS.filter((row) => row.paths.some((owned) => names(path, owned)));
  if (rows.length === 0) return undefined;
  if (rows.some((row) => row[platform] === SHARED)) return SHARED;
  return [...new Set(rows.flatMap((row) => row[platform] as readonly string[]))];
}
