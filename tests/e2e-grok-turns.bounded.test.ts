import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { _electron as electron, type FullConfig } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startComputerAccounts } from "../src/core/helper/accounts";
import { runGrokImage } from "../src/core/image/grokImage";
import { startCore } from "../src/core/index";
import { catalogRefreshesSettled } from "../src/core/pi/modelRuntime";
import type { ModelRuntime } from "../src/core/pi/types";
import { GROK_PROVIDER_ID } from "../src/shared/providers";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
  seedMockModelCatalog,
} from "./e2e/accountFixtures";
import globalSetup from "./e2e/globalSetup";
import { launchApp } from "./e2e/launch";
import { fakeHost } from "./helpers/bootedCore";
import { scratchDir } from "./helpers/scratchDirs";

vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);
// What the journey runner's setup takes from this computer: a place in its
// load line, its microphone and the run's private TMPDIR.
vi.mock("../scripts/heavy-run-place", () => ({
  takeHeavyRunPlace: async () => ({ close: () => {} }),
}));
vi.mock("./e2e/micPreflight", () => ({ checkMicrophone: async () => {} }));
vi.mock("./helpers/runTempRoot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./helpers/runTempRoot")>()),
  openRunTempRoot: async () => ({ root: "" }),
}));

/**
 * INF-14138: in a run the hermetic launcher starts, every Grok model's turn
 * goes to a port nothing listens on, never to xAI, for a made-up subscription
 * and a made-up key alike, unless the journey names its own stand-in xAI, and
 * then it goes there. Every case is run: each kind of launch, what its
 * models.json says of Grok, each sign-in and each Grok model listed, through
 * the runtime the first mate's and the crew's sessions take from the account
 * (`vault.runtimeFor`).
 *
 * The launcher itself prepares each run: `launchApp` up to the start of
 * Electron, and the journey runner's setup for the helper a spec runs in its
 * own process.
 */

const CLOSED = "http://127.0.0.1:9/v1";
const OWN = "http://127.0.0.1:40999/v1";

const SIGN_INS = [
  {
    signIn: "subscription",
    id: "acct-subscription",
    kind: "subscription_oauth",
    entry: {
      type: "oauth",
      access: "made-up-for-tests",
      refresh: "made-up-for-tests",
      expires: Date.now() + 30 * 86_400_000,
    },
  },
  {
    signIn: "API key",
    id: "acct-key",
    kind: "api_key",
    entry: { type: "api_key", key: "made-up-for-tests" },
  },
] as const;

function seedGrokSignIns(dataDir: string): void {
  for (const { id, entry } of SIGN_INS) {
    seedAccountStore(dataDir, GROK_PROVIDER_ID, id);
    seedAccountAuth(dataDir, GROK_PROVIDER_ID, id, { [GROK_PROVIDER_ID]: entry });
  }
  seedAccountRegistry(
    dataDir,
    SIGN_INS.map(({ id, kind, signIn }) => ({
      id,
      providerId: GROK_PROVIDER_ID,
      kind,
      label: signIn,
      enabled: true,
      createdAt: 1,
    })),
  );
}

/** What a journey's models.json says of Grok: an address of its own, or a model and no address. */
const OWN_ADDRESS = JSON.stringify({ providers: { [GROK_PROVIDER_ID]: { baseUrl: OWN } } });
const OWN_MODEL = JSON.stringify({
  providers: { [GROK_PROVIDER_ID]: { models: [{ id: "grok-of-a-journey" }] } },
});

type Run = {
  runtimeFor: (accountId: string) => Promise<ModelRuntime>;
  stop: () => Promise<void>;
};

const ownEnv = { ...process.env };

/** Runs what follows in `env` alone, as a process of its own would. */
function takeEnv(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
}

/** The app `launchApp` would start: its folder as prepared, and its environment. */
async function launchedCore(packaged: boolean, models: string | undefined): Promise<Run> {
  const userDataDir = scratchDir("infinitary-grok-turns-");
  seedGrokSignIns(userDataDir);
  if (models) seedMockModelCatalog(userDataDir, models);
  // A built checkout as `builtAppDir` reads one: the app itself never starts.
  const checkout = scratchDir("infinitary-grok-turns-checkout-");
  mkdirSync(join(checkout, "out", "main"), { recursive: true });
  writeFileSync(join(checkout, "out", "main", "index.js"), "");
  const started = vi.spyOn(electron, "launch").mockRejectedValue(new Error("held by the test"));
  const here = process.cwd();
  process.chdir(checkout);
  try {
    await expect(launchApp({ userDataDir, packaged })).rejects.toThrow("held by the test");
  } finally {
    process.chdir(here);
  }
  const env = started.mock.calls[0]?.[0]?.env;
  started.mockRestore();
  if (!env) throw new Error("The launcher named no environment.");
  takeEnv(env);
  const core = await startCore(fakeHost(userDataDir, packaged).host);
  return {
    runtimeFor: (id) => core.services.vault.runtimeFor(id),
    stop: async () => {
      await core.dispose();
      await core.services.workspace.poolSettled();
      await core.services.workspace.deletionsSettled();
    },
  };
}

/** A work computer's helper in a spec's own process, which `launchApp` never starts. */
async function helperInSpec(models: string | undefined): Promise<Run> {
  const dataDir = scratchDir("infinitary-grok-turns-helper-");
  seedGrokSignIns(dataDir);
  if (models) {
    const path = join(dataDir, "pi-base", "models.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, models);
  }
  await globalSetup({
    configFile: join(scratchDir("infinitary-grok-turns-run-"), "playwright.config.ts"),
    workers: 1,
  } as FullConfig);
  const accounts = await startComputerAccounts({
    dataDir,
    onAllowance: () => {},
    claude: { configDir: () => join(dataDir, "no-claude") },
  });
  return {
    runtimeFor: (id) => accounts.vault.runtimeFor(id),
    stop: async () => accounts.close(),
  };
}

const LAUNCHES = [
  {
    launch: "an ordinary launch",
    start: (models?: string) => launchedCore(false, models),
    pictures: true,
  },
  {
    launch: "a packaged launch",
    start: (models?: string) => launchedCore(true, models),
    pictures: false,
  },
  { launch: "a helper in the spec's own process", start: helperInSpec, pictures: true },
];

const CASES = LAUNCHES.flatMap((launch) => [
  { ...launch, names: "no stand-in xAI", models: undefined, address: CLOSED },
  { ...launch, names: "a Grok model and no address", models: OWN_MODEL, address: CLOSED },
  { ...launch, names: "a stand-in xAI of its own", models: OWN_ADDRESS, address: OWN },
]);

describe.each(CASES)("$launch that names $names", ({ start, models, address, pictures }) => {
  const asked: string[] = [];
  let run: Run | undefined;

  beforeAll(async () => {
    // Every request of the app stops here and is refused as xAI refuses a
    // made-up sign-in, so a broken launcher still sends nothing to xAI.
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return Response.json({ error: "Incorrect API key provided." }, { status: 400 });
    });
    run = await start(models);
  }, 120_000);

  afterAll(async () => {
    await run?.stop();
    await catalogRefreshesSettled();
    vi.unstubAllGlobals();
    takeEnv(ownEnv);
  }, 60_000);

  it.each(SIGN_INS)(
    "asks there for every Grok model's turn on a made-up $signIn",
    async ({ id }) => {
      const runtime = await run?.runtimeFor(id);
      const grok = runtime?.getModels(GROK_PROVIDER_ID) ?? [];
      expect(grok.map((model) => model.id)).toContain(
        models === OWN_MODEL ? "grok-of-a-journey" : "grok-4.7",
      );

      for (const { id: modelId } of grok) {
        asked.length = 0;
        const model = runtime?.getModel(GROK_PROVIDER_ID, modelId);
        if (!model) throw new Error(`${modelId} is listed and not served.`);
        await runtime
          ?.streamSimple(model, {
            messages: [{ role: "user", content: "hello there", timestamp: Date.now() }],
          })
          .result();

        expect(
          asked.filter((url) => url.endsWith("/responses")),
          modelId,
        ).toEqual([`${address}/responses`]);
      }
    },
  );

  // A picture is the app's own request, not Pi's: it reads no models.json, so
  // neither a packaged launch nor a journey's own address moves it.
  if (pictures)
    it("asks the closed port for a crew turn's picture", async () => {
      const runtime = await run?.runtimeFor("acct-subscription");
      if (!runtime) throw new Error("The launch holds no Grok subscription.");
      asked.length = 0;

      await runGrokImage({ runtime }, { prompt: "A fox in snow", references: [], size: "auto" });

      expect(asked.filter((url) => url.includes("/images/"))).toEqual([
        `${CLOSED}/images/generations`,
      ]);
    });
});
