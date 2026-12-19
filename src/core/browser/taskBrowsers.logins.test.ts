import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { BrowserNode } from "./outline";
import { loginSiteOf, WebLogins } from "./webLogins";
import { WebSignIns } from "./webSignIns";

/**
 * A website login kept in Secrets, typed by the task browser's `signin`
 * (docs/task-browser.md, "A kept login"), against the real Secrets
 * controller and the stand-in page. The captain's ask: the e-Boekhouden
 * sign-in form sits in a `secure20.` frame of the page at `secure.`, both
 * under the kept site, and the crewmate never reads the values.
 */

const USERNAME = "crew-user@bookkeeper.example";
const PASSWORD = "Tr0ub4dor&3-horse";
const SECURE = "https://secure.ebh.example/bh/";
const FRAME = "https://secure20.ebh.example/login";

function node(partial: Partial<BrowserNode> & Pick<BrowserNode, "id" | "role">): BrowserNode {
  return { name: "", ignored: false, childIds: [], properties: {}, ...partial };
}

/** The page: a sign-in form in a frame, a lookalike frame of another site, and a plain button. */
function loginPage(options: { frame?: string; passwordField?: boolean } = {}): BrowserNode[] {
  return [
    node({ id: "1", role: "RootWebArea", name: "Sign in", childIds: ["2", "3", "9"] }),
    node({ id: "2", role: "heading", name: "Sign in", properties: { level: 1 } }),
    node({
      id: "3",
      role: "Iframe",
      target: 50,
      frameUrl: options.frame ?? FRAME,
      childIds: ["4"],
    }),
    node({ id: "4", role: "RootWebArea", childIds: ["5", "6", "7"] }),
    node({ id: "5", role: "textbox", name: "Username", target: 101 }),
    node({ id: "6", role: "textbox", name: "Password", target: 102 }),
    node({ id: "7", role: "button", name: "Log in", target: 103 }),
    node({ id: "9", role: "button", name: "Help", target: 104 }),
  ];
}

function setup(options: { automatic?: boolean; page?: BrowserNode[] } = {}) {
  const secrets = integrationKeys();
  const clock = { at: 1_000 };
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => clock.at);
  const logins = new WebLogins(secrets.keys, signIns);
  const h = harness({ signIns, logins, now: () => 1_000 });
  const keep = () =>
    logins.add({
      site: "ebh.example",
      username: USERNAME,
      password: PASSWORD,
      automatic: options.automatic ?? true,
    });
  const open = async (url = SECURE) => {
    const browser = h.browsers.forTask("t1");
    await browser.navigate({ url });
    const page = h.pages.at(-1) as FakePage;
    page.nodeList = options.page ?? loginPage();
    page.boxes.set(101, { x: 10, y: 10, width: 100, height: 20 });
    page.boxes.set(102, { x: 10, y: 40, width: 100, height: 20 });
    page.fieldTypes.set(101, "text");
    page.fieldTypes.set(102, "password");
    // The page shows what is typed, as a real field does: the outline must hide it.
    let focused = 0;
    page.focus = async (target: number) => {
      page.effects.push(`focus ${target}`);
      focused = target;
    };
    page.insertText = async (text: string) => {
      page.effects.push(`insert ${text}`);
      const field = page.nodeList.find((one) => one.target === focused);
      if (field) field.value = field.target === 102 ? "•".repeat(text.length) : text;
    };
    return { browser, page };
  };
  return { ...h, secrets, signIns, logins, keep, open, clock };
}

/** Everything a crewmate or the captain's timeline could read after a run. */
function visible(h: ReturnType<typeof setup>, answers: string[]): string {
  const fact = h.browsers.fact("t1");
  return [...answers, ...h.notes, fact?.state === "open" ? fact.did : ""].join("\n");
}

describe("signin types a kept login without the crewmate reading it", () => {
  it("types the username and password into the frame's fields with real input, never sends the form, and reads hidden", async () => {
    const h = setup();
    expect(await h.keep()).toEqual({ ok: true });
    const { browser, page } = await h.open();
    const typed = await browser.act({ action: "signin" });
    expect(typed.refused).toBeUndefined();
    expect(typed.text).toContain("without sending the form");
    expect(page.effects).toEqual(
      expect.arrayContaining([
        "focus 101",
        `insert ${USERNAME}`,
        "focus 102",
        `insert ${PASSWORD}`,
      ]),
    );
    expect(page.effects.indexOf(`insert ${USERNAME}`)).toBeLessThan(
      page.effects.indexOf(`insert ${PASSWORD}`),
    );
    expect(page.effects.filter((effect) => /^(click|press)/.test(effect))).toEqual([]);
    const snapshot = await browser.inspect({});
    expect(snapshot.text).toMatch(/textbox "Username" \[g\d+:e\d+\] \(value hidden\)/);
    expect(snapshot.text).toMatch(/textbox "Password" \[g\d+:e\d+\] \(value hidden\)/);
    const refUser = /textbox "Username" \[(g\d+:e\d+)\]/.exec(snapshot.text)?.[1] as string;
    const passage = await browser.inspect({ ref: refUser });
    const picture = await browser.capture({});
    expect(picture.image).toBeUndefined();
    expect(page.effects.some((effect) => effect.startsWith("capture"))).toBe(false);
    const all = visible(h, [typed.text, snapshot.text, passage.text, picture.text]);
    expect(all).not.toContain(USERNAME);
    expect(all).not.toContain(PASSWORD);
    expect(h.notes.filter((note) => note.includes("login"))).toEqual([
      "t1: used your login at ebh.example, as your rule for it allows",
    ]);
  });

  it("keeps the date of an earlier browser sign-in when a login is added to that site", async () => {
    const h = setup();
    h.signIns.record("ebh.example", { automatic: false });
    h.clock.at = 9_000;
    await h.keep();
    expect(h.signIns.list()[0]?.savedAt).toBe(1_000);
  });

  it("keeps two hidden Secrets entries for the site, which Remove forgets", async () => {
    const h = setup();
    await h.keep();
    const entries = await h.secrets.entries();
    expect(entries.map((entry) => [entry.consumer, entry.discoverable])).toEqual([
      ["web-login", false],
      ["web-login", false],
    ]);
    expect(h.signIns.list()).toEqual([
      { site: "ebh.example", savedAt: 1_000, id: expect.any(String), automatic: true, login: true },
    ]);
    expect(await h.browsers.removeSavedSignIn("ebh.example")).toEqual({ ok: true });
    expect(h.signIns.list()).toEqual([]);
    expect(await h.secrets.entries()).toEqual([]);
  });

  it("replaces a login kept before, forgetting its old entries", async () => {
    const h = setup();
    await h.keep();
    await h.keep();
    expect(await h.secrets.entries()).toHaveLength(2);
    expect(h.signIns.records()).toHaveLength(1);
  });

  it("keeps nothing for a site that is not a name, or a login with a missing value", async () => {
    const h = setup();
    for (const site of ["", "not a site", "localhost.example/ x", "ebh", "203.0.113.9"]) {
      expect(
        await h.logins.add({ site, username: "u", password: "p", automatic: true }),
      ).toMatchObject({
        ok: false,
      });
    }
    expect(
      await h.logins.add({ site: "ebh.example", username: "u", password: "", automatic: true }),
    ).toMatchObject({ ok: false });
    expect(await h.secrets.entries()).toEqual([]);
    expect(h.signIns.records()).toEqual([]);
  });

  it("reads a pasted address as its host without www or a path", () => {
    expect(loginSiteOf("https://www.ebh.example/bh/login?x=1")).toBe("ebh.example");
    expect(loginSiteOf("Secure.EBH.example")).toBe("secure.ebh.example");
    expect(loginSiteOf("http://127.0.0.1:41000/login")).toBe("127.0.0.1:41000");
  });
});

describe("signin refuses what it must not type into", () => {
  async function refusedWith(
    h: ReturnType<typeof setup>,
    url: string,
    input: Parameters<ReturnType<TaskBrowsersHarness>["act"]>[0] = { action: "signin" },
  ) {
    const { browser, page } = await h.open(url);
    const answer = await browser.act(input);
    expect(answer.refused).toBe("refused");
    expect(page.effects.some((effect) => effect.startsWith("insert"))).toBe(false);
    expect(h.notes.filter((note) => note.includes("login"))).toEqual([]);
    expect(answer.text).not.toContain(PASSWORD);
    return answer.text;
  }
  type TaskBrowsersHarness = () => ReturnType<ReturnType<typeof setup>["browsers"]["forTask"]>;

  it("another site", async () => {
    const h = setup();
    await h.keep();
    expect(await refusedWith(h, "https://other.example/login")).toContain("kept no login");
  });

  it("a name that only shares the kept site's ending", async () => {
    const h = setup();
    await h.keep();
    expect(await refusedWith(h, "https://badebh.example/login")).toContain("kept no login");
  });

  it("a site with no login kept", async () => {
    const h = setup();
    expect(await refusedWith(h, SECURE)).toContain("kept no login");
  });

  it("a field in a frame of another site", async () => {
    const h = setup({ page: loginPage({ frame: "https://secure20.ebh.attacker.example/login" }) });
    await h.keep();
    expect(await refusedWith(h, SECURE)).toContain("No password field");
  });

  it("a frame served over plain http", async () => {
    const h = setup({ page: loginPage({ frame: "http://secure20.ebh.example/login" }) });
    await h.keep();
    expect(await refusedWith(h, SECURE)).toContain("No password field");
  });

  it("the rule Ask me each time, until the captain lets the task use it", async () => {
    const h = setup({ automatic: false });
    await h.keep();
    expect(await refusedWith(h, SECURE)).toContain("Ask me each time");
  });

  it("a password into an input that is not a password field", async () => {
    const h = setup();
    await h.keep();
    const { browser, page } = await h.open();
    page.fieldTypes.set(102, "text");
    const first = await browser.inspect({});
    const user = /textbox "Username" \[(g\d+:e\d+)\]/.exec(first.text)?.[1] as string;
    const pass = /textbox "Password" \[(g\d+:e\d+)\]/.exec(first.text)?.[1] as string;
    const answer = await browser.act({ action: "signin", ref: user, to: pass });
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("not a password field");
    expect(page.effects.some((effect) => effect.startsWith("insert"))).toBe(false);
  });

  it("a page the captain holds", async () => {
    const h = setup();
    await h.keep();
    const { browser, page } = await h.open();
    await h.browsers.requestHelp("t1", {
      site: "secure.ebh.example",
      reason: "Needs the captain",
      after: "sign in",
    });
    await h.browsers.takeControl("t1", { session: h.browsers.session, generation: 1 });
    const answer = await browser.act({ action: "signin" });
    expect(answer.refused).toBe("refused");
    expect(page.effects.some((effect) => effect.startsWith("insert"))).toBe(false);
  });
});

describe("signin under the rule Ask me each time", () => {
  it("types once the captain let this task use the site's sign-in, and says so on the timeline", async () => {
    const h = setup({ automatic: false });
    await h.keep();
    const { browser, page } = await h.open();
    await h.browsers.requestHelp("t1", {
      site: "secure.ebh.example",
      reason: "Sign in to the bookkeeping",
      after: "read the page",
    });
    const handle = { session: h.browsers.session, generation: 1 };
    expect(await h.browsers.grantSavedSignIn("t1", handle)).toEqual({ ok: true });
    const kept = h.pages.at(-1) as FakePage;
    kept.nodeList = loginPage();
    kept.boxes.set(101, { x: 10, y: 10, width: 100, height: 20 });
    kept.boxes.set(102, { x: 10, y: 40, width: 100, height: 20 });
    kept.fieldTypes.set(101, "text");
    kept.fieldTypes.set(102, "password");
    const answer = await browser.act({ action: "signin" });
    expect(answer.refused).toBeUndefined();
    expect(kept.effects).toContain(`insert ${PASSWORD}`);
    expect(page.effects.some((effect) => effect.startsWith("insert"))).toBe(false);
    expect(h.notes.at(-1)).toBe("t1: used your login at ebh.example");
    expect(h.notes.join("\n")).not.toContain(PASSWORD);
  });
});

describe("a page that echoes a kept login", () => {
  it("shows the values to no later answer about the page, and keeps the rest of the words", async () => {
    const h = setup();
    await h.keep();
    const { browser, page } = await h.open();
    await browser.act({ action: "signin" });
    // The page repeats both values outside the two fields, as a greeting or an error line would.
    const [root, ...rest] = page.nodeList as [BrowserNode, ...BrowserNode[]];
    page.nodeList = [
      { ...root, childIds: [...root.childIds, "20"] },
      ...rest,
      node({
        id: "20",
        role: "heading",
        properties: { level: 2 },
        name: `Welcome back ${USERNAME}, try ${PASSWORD} again`,
      }),
    ];
    const later = await browser.inspect({});
    expect(later.text).toContain('heading "Welcome back [kept login], try [kept login] again"');
    expect(later.text).not.toContain(USERNAME);
    expect(later.text).not.toContain(PASSWORD);
  });
});

describe("the sweep that forgets what no saved site names", () => {
  it("names the kept entries while every saved file reads, and names nothing when one does not", async () => {
    const dir = scratchDir("infinitary-web-sign-ins-");
    const secrets = integrationKeys();
    const signIns = new WebSignIns(dir, () => 1_000);
    const logins = new WebLogins(secrets.keys, signIns);
    await logins.add({
      site: "ebh.example",
      username: USERNAME,
      password: PASSWORD,
      automatic: true,
    });
    expect(signIns.recordsIfWhole()?.map((one) => one.site)).toEqual(["ebh.example"]);
    writeFileSync(join(dir, "future.json"), '{"version":9,"site":"later.example"}');
    expect(signIns.recordsIfWhole()).toBeUndefined();
  });
});

describe("adding a login when Secrets refuses the second value", () => {
  it("forgets the first value and lists no site", async () => {
    const secrets = integrationKeys();
    const clock = { at: 1_000 };
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => clock.at);
    let kept = 0;
    const keys = Object.create(secrets.keys) as typeof secrets.keys;
    keys.keepHidden = async (input) => {
      kept += 1;
      return kept === 2 ? undefined : secrets.keys.keepHidden(input);
    };
    const logins = new WebLogins(keys, signIns);
    const result = await logins.add({
      site: "ebh.example",
      username: USERNAME,
      password: PASSWORD,
      automatic: true,
    });
    expect(result.ok).toBe(false);
    expect(await secrets.entries()).toEqual([]);
    expect(signIns.records()).toEqual([]);
  });
});
