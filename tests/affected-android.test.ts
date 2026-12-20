import { describe, expect, it } from "vitest";
import { batchRunsAndroid, namedParts } from "../scripts/affected-android.ts";
import {
  ANDROID_JOB_BUDGET_MS,
  ANDROID_PARTS,
  type AndroidPartRow,
  dealAndroidJobs,
  dealAndroidParts,
  journeyReach,
  UNRECORDED_PART_MS,
} from "../scripts/android-test-plan.ts";

// The approved Android plan (INF-10335), part android-ci: the Android check's
// emulator journeys are chosen by the parts a change reaches and dealt into
// jobs of about 20 recorded minutes, and the swept batch runs the Android
// JVM tests and pictures when a member changes android/ or a phone generator.

const minutes = (count: number) => count * 60_000;

const parts: AndroidPartRow[] = [
  {
    name: "words",
    test: "com.getinfinitary.app.journeys.WordsOnDeviceJourney",
    owns: ["android/app/src/main/res/values"],
  },
  {
    name: "join-read",
    test: "com.getinfinitary.app.journeys.JoinAndReadJourney",
    iphone: "join-read",
  },
];

describe("which Android journeys a change reaches", () => {
  it("reaches a part through its own test file alone", () => {
    expect(
      journeyReach(
        ["android/app/src/androidTest/kotlin/com/getinfinitary/app/journeys/JoinAndReadJourney.kt"],
        parts,
      ).parts,
    ).toEqual(["join-read"]);
  });

  // The fix that keeps the app open on Android 10 to 12 as it joins: the address part runs again on Android 10, so a
  // change to its journey reaches both.
  it("reaches a test file's part on each emulator level it runs on", () => {
    const both: AndroidPartRow[] = [
      ...parts,
      { name: "address", test: "com.getinfinitary.app.journeys.AddressJourney", iphone: "address" },
      {
        name: "address-android-10",
        test: "com.getinfinitary.app.journeys.AddressJourney",
        api: 29,
      },
    ];
    expect(
      journeyReach(
        ["android/app/src/androidTest/kotlin/com/getinfinitary/app/journeys/AddressJourney.kt"],
        both,
      ).parts,
    ).toEqual(["address", "address-android-10"]);
  });

  it("reaches the parts that own a changed path", () => {
    expect(journeyReach(["android/app/src/main/res/values-ar/strings.xml"], parts).parts).toEqual([
      "words",
    ]);
  });

  it("reaches no journey for a JVM test or a change outside the Android check", () => {
    expect(
      journeyReach(
        [
          "android/app/src/test/kotlin/com/getinfinitary/app/pictures/ScreenPicturesTest.kt",
          "android/kit/src/test/kotlin/com/getinfinitary/kit/PhoneMessagesTest.kt",
          "src/core/devices/homeLink.ts",
          "docs/testing.md",
        ],
        parts,
      ).parts,
    ).toEqual([]);
  });

  // INA-366: a change only to the desk fixture reached no Android journey, so the panels journey that draws it ran
  // only when its author named the part. The test home's panel controls and the fixture panels they copy reach the
  // journeys that call those controls; the batch's check, which runs no journey, still skips them.
  it.for([
    ["tests/fixtures/phone-panels/phone-desk/panel.tsx", ["panels"]],
    ["tests/fixtures/phone-panels/phone-desk/manifest.json", ["panels"]],
    ["tests/fixtures/phone-panels/phone-tally/server.ts", ["panels"]],
    ["tests/fixtures/phone-panels/phone-shy/panel.tsx", ["panels"]],
    ["tests/fixtures/panel-cards/reading-list/panel.tsx", ["panels"]],
    ["tests/fixtures/panel-files/reports/kept.ts", ["panels-files"]],
    ["tests/helpers/phonePanels.ts", ["panels", "panels-files"]],
  ] as const)("reaches the journeys that seed %s, and the batch skips it", ([path, expected]) => {
    expect(journeyReach([path]).parts).toEqual(expected);
    expect(batchRunsAndroid([path])).toBe(false);
  });

  // INA-373: every other helper and fixture the test home loads or copies reached no Android journey, the test home
  // every journey starts included. Each reaches the journeys whose tests call what it answers or copies, one only iPhone
  // parts use reaches none, and the test home's shared machinery reaches every part; the batch's check, which runs no
  // journey, still skips them all.
  it.for([
    ["tests/helpers/phoneSsh.ts", ["address", "address-android-10"]],
    [
      "tests/helpers/phoneTalk.ts",
      [
        "card-questions",
        "cards-files",
        "panels",
        "panels-files",
        "project-filter",
        "sent-rows",
        "talk-drafts",
        "task-files",
      ],
    ],
    [
      "tests/helpers/phoneCrewCards.ts",
      [
        "card-questions",
        "cards-diagram",
        "cards-edges",
        "cards-reader",
        "cards-revised-scroll",
        "cards-run",
        "task-files",
        "tasks-rest",
      ],
    ],
    ["tests/fixtures/sound/tone.wav", ["body-field", "cards-form", "cards-media", "talk-drafts"]],
    [
      "tests/fixtures/demo/moving-box.mp4",
      ["body-field", "cards-form", "cards-media", "talk-drafts", "task-files"],
    ],
    ["tests/helpers/phoneAskedCards.ts", []],
    ["tests/fixtures/app-store/launch/map-data.json", []],
  ] as const)(
    "reaches the journeys whose tests use %s, and the batch skips it",
    ([path, expected]) => {
      expect(journeyReach([path]).parts.toSorted()).toEqual(expected);
      expect(batchRunsAndroid([path])).toBe(false);
    },
  );

  it.for(["tests/helpers/phoneHome.ts", "tests/e2e/mockProvider.ts", "scripts/phone-test-home.ts"])(
    "reaches every journey for the test home's shared %s, and the batch skips it",
    (path) => {
      expect(journeyReach([path]).parts).toEqual(ANDROID_PARTS.map(({ name }) => name));
      expect(batchRunsAndroid([path])).toBe(false);
    },
  );

  it("reaches every part for the app's code, a phone generator, or an unreadable change", () => {
    const every = ["words", "join-read"];
    expect(
      journeyReach(["android/app/src/main/kotlin/com/getinfinitary/app/MainActivity.kt"], parts)
        .parts,
    ).toEqual(every);
    expect(journeyReach(["scripts/generate-phone-theme.ts"], parts).parts).toEqual(every);
    expect(journeyReach(["android/app/build.gradle.kts"], parts).parts).toEqual(every);
    expect(journeyReach(undefined, parts).parts).toEqual(every);
  });
});

describe("dealing the Android journeys into jobs", () => {
  it("keeps parts within one 20-minute job together", () => {
    expect(ANDROID_JOB_BUDGET_MS).toBe(minutes(20));
    expect(
      dealAndroidParts(["a", "b", "c"], { a: minutes(6), b: minutes(7), c: minutes(5) }),
    ).toEqual([{ number: 1, parts: ["a", "b", "c"] }]);
  });

  it("opens another job once the recorded minutes pass 20, each part once", () => {
    const jobs = dealAndroidParts(["a", "b", "c", "d"], {
      a: minutes(12),
      b: minutes(11),
      c: minutes(9),
      d: minutes(8),
    });
    expect(jobs).toEqual([
      { number: 1, parts: ["a", "d"] },
      { number: 2, parts: ["b", "c"] },
    ]);
  });

  it("runs a part longer than a job alone and counts an unrecorded part as five minutes", () => {
    expect(UNRECORDED_PART_MS).toBe(minutes(5));
    expect(dealAndroidParts(["long", "new1", "new2"], { long: minutes(25) })).toEqual([
      { number: 1, parts: ["long"] },
      { number: 2, parts: ["new1", "new2"] },
    ]);
    expect(dealAndroidParts([], {})).toEqual([]);
  });
});

describe("dealing the Android journeys by emulator level", () => {
  // The fix that keeps the app open on Android 10 to 12 as it joins: a job boots one emulator, so the Android 10 parts
  // never share a job with the Android 16 ones.
  const address = "com.getinfinitary.app.journeys.AddressJourney";
  const google = "com.getinfinitary.app.journeys.GoogleJourney";
  const signInReturn = "com.getinfinitary.app.SignInReturnOnDeviceTest";
  const rows: AndroidPartRow[] = [
    { name: "address", test: address, iphone: "address" },
    { name: "google", test: google, iphone: "google" },
    { name: "address-android-10", test: address, api: 29 },
    { name: "sign-in-return-android-10", test: signInReturn, api: 29 },
  ];

  it("deals each level's parts into jobs of its own, Android 16's first, numbered on", () => {
    expect(
      dealAndroidJobs(
        ["address", "google", "address-android-10", "sign-in-return-android-10"],
        {
          address: minutes(12),
          google: minutes(11),
          "address-android-10": minutes(4),
          "sign-in-return-android-10": minutes(1),
        },
        rows,
      ),
    ).toEqual([
      { number: 1, parts: ["address"], api: 36 },
      { number: 2, parts: ["google"], api: 36 },
      { number: 3, parts: ["address-android-10", "sign-in-return-android-10"], api: 29 },
    ]);
  });

  it("deals Android 10's parts alone when a request names only them", () => {
    expect(dealAndroidJobs(["sign-in-return-android-10"], {}, rows)).toEqual([
      { number: 1, parts: ["sign-in-return-android-10"], api: 29 },
    ]);
    expect(dealAndroidJobs([], {}, rows)).toEqual([]);
  });
});

describe("the swept batch's Android reading", () => {
  it("runs the Android check for the app, a phone generator, the check itself, or an unreadable change", () => {
    expect(batchRunsAndroid(["android/gradle/libs.versions.toml"])).toBe(true);
    expect(batchRunsAndroid(["scripts/generate-messages.ts", "src/shared/i18n/en.ts"])).toBe(true);
    expect(batchRunsAndroid([".github/workflows/android.yml"])).toBe(true);
    expect(batchRunsAndroid(undefined)).toBe(true);
  });

  it("skips it for a change the Android check does not read", () => {
    expect(
      batchRunsAndroid(["ios/Infinitary/InfinitaryApp/PhoneSceneTouches.swift", "docs/ios.md"]),
    ).toBe(false);
  });
});

describe("a request's named parts", () => {
  it("keeps the plan's order and refuses a part the plan does not have", () => {
    expect(namedParts("  words  ")).toEqual(["words"]);
    expect(() => namedParts("words join-reed")).toThrow(
      "No Android part is named join-reed; the parts are words",
    );
  });
});
