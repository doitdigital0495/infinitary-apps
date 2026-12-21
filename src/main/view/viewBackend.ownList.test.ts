import { join } from "node:path";
import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import type { HomeLinkOptions } from "@core/devices/homeLink";
import { JoinedHome } from "@core/devices/joinedHome";
import { ShellPreferencesService } from "@core/preferences/shellPreferences";
import { openInMemoryDatabase } from "@core/storage/db";
import { SettingsStore } from "@core/storage/settingsStore";
import { PROTOCOL_VERSION } from "@shared/ipc";
import type { OwnList, OwnListRemoval } from "@shared/ownList";
import {
  DEFAULT_AMBIENT_STYLE,
  DEFAULT_SHELL_PREFERENCES,
  type ShellPreferences,
} from "@shared/preferences";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ViewBackend } from "./viewBackend";
import { unusedUpdates, views } from "./viewBackend.helpers";

afterEach(() => {
  for (const view of views.splice(0)) view.dispose();
});

/** A real first mate's look and settings, with the own list as it keeps it, behind a stand-in link. */
function homeKeeping(list: OwnList) {
  const settings = new SettingsStore(openInMemoryDatabase());
  let hear: HomeLinkOptions["onPush"] = () => {};
  const service = new ShellPreferencesService(settings, (channel, payload) => {
    if (channel === "inf:shell:preferences") hear(channel, payload, false);
  });
  service.setOwnList(list);
  const asked: string[] = [];
  const invoke = async (channel: string, args: unknown[]) => {
    asked.push(channel);
    if (channel === "inf:shell:preferences") return service.get();
    if (channel === "inf:settings:own-list:get") return service.ownList();
    if (channel === "inf:settings:own-list:join") return service.joinOwnList(args[0] as OwnList);
    if (channel === "inf:settings:own-list:remove")
      return service.removeOwn(args[0] as OwnListRemoval);
    return null;
  };
  return { service, asked, invoke, listen: (onPush: typeof hear) => (hear = onPush) };
}

/**
 * A view on a computer whose own look already holds `own`, joined to `home`;
 * with `lookDir`, the look is that folder's, which every first mate it keeps shares.
 */
function viewKeeping(
  own: ShellPreferences["appearance"],
  home: ReturnType<typeof homeKeeping>,
  homeChanges: string[],
  dir = scratchDir("view-own-list-"),
  lookDir?: string,
) {
  const joined = new JoinedHome(dir);
  const lookStore = lookDir === undefined ? joined : new JoinedHome(lookDir);
  if (!lookStore.look())
    lookStore.setLook({ appearance: own, layout: DEFAULT_SHELL_PREFERENCES.layout });
  let caughtUp: HomeLinkOptions["onCaughtUp"];
  const view = new ViewBackend({
    joined,
    ...(lookDir === undefined ? {} : { lookStore }),
    record: {
      version: 1,
      grant: {
        at: "127.0.0.1:1",
        homeKey: "unused",
        deviceId: "view",
        kind: "mac",
        key: "unused",
        cert: "unused",
      },
      name: null,
      joinedAt: 1,
    },
    broadcast: () => {},
    notifications: { supported: () => false, focused: () => true, show: () => {} },
    onThisMac: () => {},
    onRemoved: () => {},
    updates: unusedUpdates,
    link: (options) => {
      caughtUp = options.onCaughtUp;
      home.listen(options.onPush);
      return {
        start: () => {},
        state: () => ({
          contact: "in-reach",
          access: "full",
          homeVersion: PROTOCOL_VERSION,
          homeChanges,
          name: null,
          takesWork: null,
          onHomeMac: null,
          heardAt: null,
          removed: false,
        }),
        invoke: home.invoke as never,
        leave: async () => true,
        close: () => {},
      };
    },
  });
  views.push(view);
  const look = async () =>
    (await view.dispatch("inf:settings:appearance:get", [])) as ShellPreferences["appearance"];
  return { view, joined, dir, look, welcome: () => caughtUp?.("reload") };
}

/** Two real own themes, as Settings' Yours shows them. */
const MOSS = {
  id: "own-moss",
  name: "Moss",
  colors: {
    background: "#0d1a10",
    text: "#d8f0dc",
    accent: "#7fe08f",
    hot: "#ffd23d",
    danger: "#ff5a4d",
    captain: "#c79bff",
  },
};
const DUSK = {
  id: "own-dusk",
  name: "Dusk",
  colors: {
    background: "#1a1020",
    text: "#f0e0f8",
    accent: "#ff9ad5",
    hot: "#ffd23d",
    danger: "#ff5a4d",
    captain: "#7fd6ff",
  },
};
const RAIN = {
  id: "own-rain",
  name: "Rain",
  words: "Lo-fi beats with soft rain",
  like: "deep-drift" as const,
  bpm: 72,
};

// INF-9312's approved plan, part 2: on a computer's first connect after the
// update, its own styles and themes join the one list its first mate keeps,
// one with a taken name but different content under a new name, nothing
// dropped; the computer keeps playing and wearing what it did, by id.
it("joins this computer's own styles and themes to the one list once, renaming a taken name it wears", async () => {
  const home = homeKeeping({ styles: [], themes: [MOSS] });
  const theirMoss = { ...MOSS, colors: { ...MOSS.colors, accent: "#52d18a" } };
  const { joined, look, welcome } = viewKeeping(
    {
      ...DEFAULT_SHELL_PREFERENCES.appearance,
      theme: "dark",
      colorTheme: "own-moss",
      ownColorThemes: [theirMoss, DUSK],
      ambientOwnStyles: [RAIN],
      ambientStyle: "own-rain",
    },
    home,
    [...CONTRACT_CHANGES.names],
  );
  welcome();
  await vi.waitFor(() => expect(joined.ownListJoined()).toBe(true));
  const list = {
    styles: [RAIN],
    themes: [MOSS, { ...theirMoss, id: "own-moss-2", name: "Moss 2" }, DUSK],
  };
  expect(home.service.ownList()).toEqual(list);
  expect(await look()).toMatchObject({
    colorTheme: "own-moss-2",
    ambientStyle: "own-rain",
    ownColorThemes: list.themes,
    ambientOwnStyles: list.styles,
  });
  // A later welcome reads the list again and joins nothing more.
  welcome();
  await vi.waitFor(() =>
    expect(home.asked.filter((c) => c.endsWith("own-list:get"))).toHaveLength(1),
  );
  expect(home.asked.filter((channel) => channel.endsWith("own-list:join"))).toHaveLength(1);
  expect(home.service.ownList()).toEqual(list);
});

// The plan, part 2: every window shows the one list and keeps a copy; Remove in Settings on any
// computer takes it off every computer, which then wears its theme's base or plays the default.
it("follows the list's changes there, and Remove here takes one off every computer", async () => {
  const home = homeKeeping({ styles: [RAIN], themes: [MOSS] });
  const own = {
    ...DEFAULT_SHELL_PREFERENCES.appearance,
    theme: "dark" as const,
    colorTheme: "own-moss",
    ambientStyle: "own-rain",
  };
  const { view, dir, look, welcome } = viewKeeping(own, home, [...CONTRACT_CHANGES.names]);
  welcome();
  await vi.waitFor(async () => expect((await look()).ownColorThemes).toEqual([MOSS]));

  // The first mate saves a theme there: this computer's copy follows the look's push.
  home.service.setOwnList({ themes: [MOSS, DUSK] });
  expect((await look()).ownColorThemes).toEqual([MOSS, DUSK]);
  // A window's save carrying an older copy of the list keeps the one heard.
  await view.dispatch("inf:settings:appearance:set", [{ ...(await look()), ownColorThemes: [] }]);
  expect((await look()).ownColorThemes).toEqual([MOSS, DUSK]);

  expect(
    await view.dispatch("inf:settings:own-list:remove", [{ kind: "theme", id: "own-moss" }]),
  ).toEqual({ styles: [RAIN], themes: [DUSK] });
  expect(home.service.ownList().themes).toEqual([DUSK]);
  const after = await look();
  expect(after.theme).toBe("dark");
  expect(after.colorTheme).toBeUndefined();
  await view.dispatch("inf:settings:own-list:remove", [{ kind: "style", id: "own-rain" }]);
  expect((await look()).ambientStyle).toBe(DEFAULT_AMBIENT_STYLE);
  expect(home.service.ownList()).toEqual({ styles: [], themes: [DUSK] });

  // The copy stays on this computer for when the first mate is out of reach.
  expect(new JoinedHome(dir).look()?.appearance.ownColorThemes).toEqual([DUSK]);
});

// INF-9845, from review INF-9815's S3: on a computer that keeps several first mates, a switch to
// one whose list lacked the own theme it wore and the style it played dropped them for good.
it("keeps what it wears and plays through a switch to a first mate whose list lacks it", async () => {
  const studio = homeKeeping({ styles: [], themes: [DUSK] });
  const pro = homeKeeping({ styles: [RAIN], themes: [MOSS] });
  const top = scratchDir("view-several-");
  const own = { ...DEFAULT_SHELL_PREFERENCES.appearance, theme: "dark" as const };
  const changes = [...CONTRACT_CHANGES.names];
  // Studio joined first, in the top folder; MacBook Pro after it, kept apart, and shown.
  const show = async (home: typeof studio, dir: string) => {
    views.at(-1)?.dispose();
    const shown = viewKeeping(own, home, changes, dir, top);
    shown.welcome();
    await vi.waitFor(() => expect(shown.joined.ownListJoined()).toBe(true));
    await vi.waitFor(async () =>
      expect((await shown.look()).ownColorThemes).toEqual(home.service.ownList().themes),
    );
    return shown;
  };
  await show(studio, top);
  const onPro = await show(pro, join(top, "kept", "pro"));
  const wearing = { ...(await onPro.look()), colorTheme: "own-moss", ambientStyle: "own-rain" };
  await onPro.view.dispatch("inf:settings:appearance:set", [wearing]);

  const onStudio = await show(studio, top);
  expect(await onStudio.look()).toMatchObject({
    ownColorThemes: [DUSK],
    colorTheme: "own-moss",
    ambientStyle: "own-rain",
  });
  // A save from Settings on Studio sends the whole look it was served, picks and all.
  await onStudio.view.dispatch("inf:settings:appearance:set", [
    { ...(await onStudio.look()), size: 110 },
  ]);
  const back = await show(pro, join(top, "kept", "pro"));
  expect(await back.look()).toMatchObject({ colorTheme: "own-moss", ambientStyle: "own-rain" });

  // Removed on MacBook Pro while Studio is shown: shown again, it wears Dark and plays Infinitary.
  await show(studio, top);
  pro.service.removeOwn({ kind: "theme", id: "own-moss" });
  pro.service.removeOwn({ kind: "style", id: "own-rain" });
  const removed = await (await show(pro, join(top, "kept", "pro"))).look();
  expect(removed.colorTheme).toBeUndefined();
  expect(removed.ambientStyle).toBe(DEFAULT_AMBIENT_STYLE);
});

// The plan, part 2: a view or first mate from before the change keeps its own list.
it("keeps its own list facing a first mate from before the one list, and removes only here", async () => {
  const home = homeKeeping({ styles: [], themes: [MOSS] });
  const { view, joined, look, welcome } = viewKeeping(
    {
      ...DEFAULT_SHELL_PREFERENCES.appearance,
      theme: "dark",
      colorTheme: "own-dusk",
      ownColorThemes: [DUSK],
    },
    home,
    [],
  );
  welcome();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(joined.ownListJoined()).toBe(false);
  expect(home.asked.filter((channel) => channel.includes("own-list"))).toEqual([]);
  await view.dispatch("inf:settings:appearance:set", [
    { ...(await look()), ownColorThemes: [DUSK, MOSS] },
  ]);
  expect((await look()).ownColorThemes).toEqual([DUSK, MOSS]);
  expect(
    await view.dispatch("inf:settings:own-list:remove", [{ kind: "theme", id: "own-dusk" }]),
  ).toEqual({ styles: [], themes: [MOSS] });
  expect((await look()).colorTheme).toBeUndefined();
  expect(home.asked.filter((channel) => channel.includes("own-list"))).toEqual([]);
  expect(home.service.ownList().themes).toEqual([MOSS]);
});
