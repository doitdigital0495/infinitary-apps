import { cardStackVersion } from "@shared/cardStackVersion";
import type { Card } from "@shared/cards";
import { SECRET_USE_CARD } from "@shared/secrets";
import { expect, it } from "vitest";
import { otherMac, shown, stopEachTest } from "../../tests/helpers/shellStandIns";
import { viewShell as shell } from "../../tests/helpers/viewShell";

stopEachTest();

it("preserves paired secret controls and names when a stale stack is reread (SCR-379)", async () => {
  const home = await otherMac();
  const view = shell();
  await view.shell.start();
  await view.shell.join(await home.link());
  await view.until(() => view.view().contact === "in-reach");
  const secret = shown(`${SECRET_USE_CARD}calendar`, {
    author: "host",
    title: "Allow the calendar key",
    body: "<p>Allow this key on this computer.</p>",
    actions: [
      { id: "allow-once:calendar", label: "Only this time" },
      { id: "deny:calendar", label: "Not now" },
    ],
  });
  home.show([secret]);
  await view.until(() =>
    view.pushes.some(
      (entry) =>
        entry.channel === "inf:cards" &&
        (entry.payload as Card[]).some((card) => card.id === secret.id),
    ),
  );
  const first = await view.shell.dispatch("inf:cards:list", []);
  expect(first[0]?.actions.map((action) => action.id)).toEqual(["deny:calendar"]);
  expect(first[0]?.body).not.toContain("this computer");
  const version = await cardStackVersion(first);
  const firstSync = await view.shell.dispatch("inf:cards:sync", [version]);
  expect(firstSync.stale).toBe(true);
  expect(await view.shell.dispatch("inf:cards:sync", [firstSync.version])).toEqual({
    stale: false,
    version: firstSync.version,
  });
  home.stage.cards = [{ ...secret, title: "Allow the planning calendar key" }];
  expect((await view.shell.dispatch("inf:cards:sync", [firstSync.version])).stale).toBe(true);
  const next = await view.shell.dispatch("inf:cards:list", []);
  expect(next[0]?.title).toBe("Allow the planning calendar key");
  expect(next[0]?.actions.map((action) => action.id)).toEqual(["deny:calendar"]);
  expect(next[0]?.body).not.toContain("this computer");
});
