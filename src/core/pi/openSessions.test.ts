import { afterEach, expect, it } from "vitest";
import { type StubApi, startStubApi } from "../../../tests/helpers/anthropicDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { piStubRuntime } from "../../../tests/helpers/piStubRuntime";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createPiSessionFactory } from "./session";

// INA-450 (INA-417's plan): the memory reading sizes the open Pi sessions, so
// the factory holds each one while it is open and lets it go when it closes.

let api: StubApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

it("holds each open session for the memory reading and lets it go once closed", async () => {
  api = await startStubApi();
  const model = { provider: "stub-crew", id: "sol" };
  const runtime = await piStubRuntime(api.url, model);
  const openSessions = new Set<{ heldEntries(): readonly unknown[] }>();
  const factory = createPiSessionFactory({
    agentDir: scratchDir("infinitary-pi-open-"),
    openSessions,
  });
  const session = await factory.open(
    codingSpec({
      binding: { backend: "pi", runtime },
      cwd: scratchDir("infinitary-pi-open-cwd-"),
      model,
    }),
  );
  await session.prompt("Say aye.");
  const [held] = [...openSessions];
  expect(JSON.stringify(held?.heldEntries())).toContain("Say aye.");
  session.dispose();
  await session.closed();
  expect(openSessions.size).toBe(0);
});
