import { realpath, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { appTool } from "../axi/appToolWords";
import type { HostBrowserPage, HostFileChooser } from "../host";
import {
  type Browser,
  type BrowsersCore,
  pageAddress,
  pageWords,
  quoted,
  siteOf,
} from "./browserRecord";
import { browserCommand } from "./commandWords";
import {
  answer,
  type BrowserActInput,
  type BrowserAnswer,
  DID_NAME_MAX,
  invalid,
  labelOf,
  nameOf,
  refused,
  TOP,
  WAIT_POLL_MS,
} from "./crewmateCommands";
import { BROWSER_KEYS, type BrowserKey } from "./keys";
import type { BrowserNode, RefEntry } from "./outline";
import { HIDDEN_VALUE_WORDS } from "./outline";
import { clip } from "./pageNotices";
import { atOrUnder, type SignedInSite } from "./webSignIns";

/** The roles a login's username or password goes into. */
const LOGIN_FIELD_ROLES = new Set(["textbox", "searchbox"]);

/** The input types a username may go into; a password goes only into one of type password. */
const USERNAME_TYPES = new Set(["text", "email", "tel", "search", "url"]);

/** The most fields `signin` asks the page the type of, so a page of hundreds costs a bounded read. */
const LOGIN_FIELDS_READ = 60;

/** A text field `signin` may type into, with the document that holds it. */
type LoginField = { node: BrowserNode; target: number; host: string | undefined; secure: boolean };

/** Whether a page at `url` is one a login may be typed into: https, or a page on this computer. */
function loginPage(url: string): { host: string; secure: boolean } | undefined {
  try {
    const parsed = new URL(url);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback)) {
      return { host: parsed.host, secure: true };
    }
    return parsed.protocol === "http:" ? { host: parsed.host, secure: false } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a document at `host` belongs to the site a login was kept for: the
 * kept registrable domain or a name under it, or, for a page on this
 * computer, that host and port exactly.
 */
function fieldOfSite(host: string, entry: SignedInSite): boolean {
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(entry.site)) return host === entry.site;
  return atOrUnder(host, entry.site);
}

/** An answer with a kept login's values taken out, whatever the page showed of them. */
function scrubbed(result: BrowserAnswer, values: readonly string[]): BrowserAnswer {
  const clean = (text: string): string =>
    values.reduce(
      // i18n-exempt: a stand-in for a value in a crewmate's answer, not shown to a person
      (words, value) => (value.length >= 3 ? words.split(value).join("[kept login]") : words),
      text,
    );
  return {
    ...result,
    text: clean(result.text),
    ...(result.body ? { body: clean(result.body) } : {}),
  };
}

/** Every text field of the page in reading order, each with the host of the frame holding it. */
function loginFields(nodes: readonly BrowserNode[], pageUrl: string): LoginField[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Set(nodes.flatMap((node) => node.childIds));
  const found: LoginField[] = [];
  const seen = new Set<string>();
  const walk = (id: string, frame: string): void => {
    const node = byId.get(id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    const here = node.frameUrl ?? frame;
    if (LOGIN_FIELD_ROLES.has(node.role) && !node.ignored && node.target !== undefined) {
      const where = loginPage(here);
      found.push({
        node,
        target: node.target,
        host: where?.host,
        secure: where?.secure === true,
      });
    }
    for (const child of node.childIds) walk(child, here);
  };
  for (const node of nodes) if (!children.has(node.id)) walk(node.id, pageUrl);
  return found;
}

function optionsOf(browser: Browser, options: readonly string[]): string {
  return options.map((option) => quoted(pageWords(browser, option))).join(", ") || "none";
}

/**
 * A crewmate's actions on its task's page (docs/task-browser.md, "What a
 * crewmate does on a page"): click, type, choose, press, scroll, hover,
 * fill, drag and attach a file, each with real input at a control's place,
 * then a wait for the page to answer before the answer reads it again.
 */

/** After an action, a moment for the page to answer it before it is read again. */
const ACT_SETTLE_MS = 250;
/**
 * How long a click on a link, Enter, or a submitted field waits for the
 * address or title to change, including a move that does not load a new
 * document. Polled at `WAIT_POLL_MS`.
 */
const SOFT_NAV_POLLS = 16;
/** How long any other click waits for a move that starts after the first moment. */
const CLICK_NAV_POLLS = 8;
/** Polls after the address or title changes, for the page to finish drawing. */
const POST_NAV_POLLS = 2;

export class PageActions {
  constructor(private readonly core: BrowsersCore) {}

  async act(taskId: string, input: BrowserActInput): Promise<BrowserAnswer> {
    const commands = this.core.commands;
    const browser = this.core.browsers.get(taskId);
    if (!browser) return commands.noBrowser(taskId);
    if (input.action === "signin") return this.signIn(taskId, browser, input);
    const actedPage = browser.current;
    const page = actedPage.page;
    const needsRef = ["click", "type", "select", "set", "hover", "drag"].includes(input.action);
    if (needsRef && !input.ref)
      return invalid(`${input.action} needs the ref of what to ${input.action}.`);
    let entry: RefEntry | undefined;
    // The book the ref came from: what the crewmate types is noted there, and goes with it.
    const refs = browser.current.refs;
    if (input.ref) {
      entry = refs.resolve(input.ref);
      if (!entry) return refused(commands.refusedRef(taskId, browser, input.ref));
    }
    let destination: RefEntry | undefined;
    if (input.action === "drag") {
      if (!input.to) return invalid("drag needs to: the destination element's ref.");
      destination = refs.resolve(input.to);
      if (!destination) return refused(commands.refusedRef(taskId, browser, input.to));
    }
    let upload: { chooser: HostFileChooser; paths: string[] } | undefined;
    if (input.action === "upload") {
      const chooser = actedPage.chooser;
      if (!chooser)
        return refused(
          `The page has not asked for a file. Click its file button or field first, then run ${browserCommand("upload <path>")}.`,
        );
      if (!input.files?.length)
        return invalid("upload needs the path of a file in your working copy.");
      if (!chooser.multiple && input.files.length > 1)
        return invalid("The page's file field takes one file.");
      const found = await this.workingCopyFiles(taskId, input.files);
      if ("refusal" in found) return refused(found.refusal);
      upload = { chooser, paths: found.paths };
    }
    const fields: { entry: RefEntry; text: string }[] = [];
    if (input.action === "fill") {
      if (!input.fields?.length || input.fields.length > 50)
        return invalid(
          "fill needs fields: between 1 and 50 fields, each with ref and text. It never submits a form.",
        );
      // Resolve every ref before sending any input, so a stale later field changes nothing.
      for (const field of input.fields) {
        const target = refs.resolve(field.ref);
        if (!target) return refused(commands.refusedRef(taskId, browser, field.ref));
        if (typeof field.text !== "string")
          return invalid("Each field needs text; empty text clears it.");
        fields.push({ entry: target, text: field.text });
      }
    }
    // A human check is the captain's to answer; a crewmate reads it and never uses it.
    // Whether the page is a search engine's is the crewmate's judgment, so the
    // refusal names both ways on (INF-10079).
    const checked = [entry, destination, ...fields.map((field) => field.entry)].find(
      (named) => named?.check,
    );
    if (checked?.check) {
      return refused(
        `${labelOf(checked)} is in a human check from ${checked.check}, which only the captain answers. On a search engine's page, ask no one: find pages with your web search tool instead, or, with none, with another search engine or from addresses you know. On a page your task needs, ask the captain on a card with ${appTool("emit_card")} browser_handoff.`,
      );
    }
    return commands.guarded(taskId, browser, `${input.action} on the page`, async () => {
      const gone = (): BrowserAnswer =>
        refused(
          `${entry ? labelOf(entry) : "That element"} is not on the page now (hidden or removed); run ${browserCommand("snapshot")} to see the page as it is.`,
        );
      let lead: string;
      const before = { url: page.url(), title: page.title() };
      switch (input.action) {
        case "hover": {
          const target = entry as RefEntry;
          const box = await page.box(target.target);
          if (!box) return gone();
          browser.did = `hovered over ${nameOf(target)}`;
          await page.hover({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
          lead = `Hovered over ${labelOf(target)}.`;
          break;
        }
        case "drag": {
          const target = entry as RefEntry;
          const to = destination as RefEntry;
          if (!(await page.drag(target.target, to.target)))
            return refused(
              `Did not drag: both elements must be visible together. Read the page with ${browserCommand("snapshot")}.`,
            );
          browser.did = `dragged ${nameOf(target)} onto ${nameOf(to)}`;
          lead = `Dragged ${labelOf(target)} onto ${labelOf(to)}.`;
          break;
        }
        case "fill": {
          const nodes = await page.nodes();
          for (const field of fields) {
            const node = nodes.find((node) => node.target === field.entry.target);
            if (
              !node ||
              !(
                node.properties.editable ||
                ["textbox", "searchbox", "spinbutton"].includes(node.role)
              )
            )
              return refused(
                `${labelOf(field.entry)} is not an editable text field; no fields were filled.`,
              );
          }
          for (const field of fields) {
            if (!(await page.box(field.entry.target)))
              return refused(
                `${labelOf(field.entry)} is not on the page now; no fields were filled.`,
              );
          }
          browser.did = `filled ${fields.length} fields`;
          let filled = 0;
          for (const field of fields) {
            if (
              browser.current !== actedPage ||
              browser.current.refs !== refs ||
              page.url() !== before.url
            )
              return answer(
                browser,
                `Stopped after filling ${filled} fields: the page moved. Read it before filling more.`,
              );
            if (!(await page.box(field.entry.target)))
              return answer(
                browser,
                `Stopped after filling ${filled} fields: ${labelOf(field.entry)} is no longer visible.`,
              );
            await page.focus(field.entry.target, { selectAll: true });
            if (field.text) await page.insertText(field.text);
            else await page.press("Backspace");
            refs.noteTyped(field.entry.target, field.text);
            filled++;
          }
          lead = `Filled ${filled} fields without submitting a form.`;
          break;
        }
        case "upload": {
          const { chooser, paths } = upload as NonNullable<typeof upload>;
          if (actedPage.chooser !== chooser)
            return refused("The page's request for a file is gone; read the page again.");
          await page.setFiles(chooser.target, paths);
          actedPage.chooser = undefined;
          const names = paths.map((path) => quoted(basename(path))).join(", ");
          browser.did = `attached ${clip(names, DID_NAME_MAX)}`;
          lead = `Attached ${names} to the page's file field from your working copy.`;
          break;
        }
        case "click": {
          const target = entry as RefEntry;
          const clicked = await this.clickAt(browser, page, target.target, () => {
            browser.did = `clicked ${nameOf(target)}`;
          });
          if (!clicked) return gone();
          lead = `Clicked ${labelOf(target)}.`;
          break;
        }
        case "set":
        case "type": {
          const target = entry as RefEntry;
          if (input.text === undefined)
            return invalid(`${input.action} needs text: what to enter.`);
          const text = input.text;
          // A list takes the option of that label; anything else is typed into.
          if (input.action === "set" && text) {
            const chosen = await page.choose(target.target, text);
            if (chosen.kind === "no-match") {
              return refused(
                `${labelOf(target)} has no option ${quoted(text)}. Its options: ${optionsOf(browser, chosen.options)}.`,
              );
            }
            if (chosen.kind === "chosen") {
              browser.did = `chose ${quoted(clip(text, DID_NAME_MAX))} in ${nameOf(target)}`;
              lead = `Chose ${quoted(text)} in ${labelOf(target)}.`;
              break;
            }
          }
          const clicked = await this.clickAt(browser, page, target.target, () => {
            // What was typed never reaches the captain's line, only where.
            browser.did = `${text ? "typed into" : "cleared"} ${nameOf(target)}${input.submit ? " and pressed Enter" : ""}`;
            refs.noteTyped(target.target, text);
          });
          if (!clicked) return gone();
          await page.focus(target.target, { selectAll: true });
          if (text) await page.insertText(text);
          else await page.press("Backspace");
          if (input.submit) await page.press("Enter");
          lead = text
            ? `Typed into ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`
            : `Cleared ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`;
          break;
        }
        case "select": {
          const target = entry as RefEntry;
          if (!input.option)
            return invalid("select needs option: the label of the option to choose.");
          const chosen = await page.choose(target.target, input.option);
          if (chosen.kind === "not-a-list") {
            return refused(
              `${labelOf(target)} is not a list of options; click it, then click the option you want.`,
            );
          }
          if (chosen.kind === "no-match") {
            return refused(
              `${labelOf(target)} has no option ${quoted(input.option)}. Its options: ${optionsOf(browser, chosen.options)}.`,
            );
          }
          browser.did = `chose ${quoted(clip(input.option, DID_NAME_MAX))} in ${nameOf(target)}`;
          lead = `Chose ${quoted(input.option)} in ${labelOf(target)}.`;
          break;
        }
        case "press": {
          const key = BROWSER_KEYS.find(
            (known) => known.toLowerCase() === input.key?.toLowerCase(),
          );
          if (!key) return invalid(`press needs key, one of: ${BROWSER_KEYS.join(", ")}.`);
          browser.did = `pressed ${key}`;
          if (entry) await page.focus(entry.target);
          await page.press(key as BrowserKey);
          lead = entry ? `Pressed ${key} on ${labelOf(entry)}.` : `Pressed ${key}.`;
          break;
        }
        case "scroll": {
          if (entry) {
            if (!(await page.box(entry.target))) return gone();
            browser.did = `scrolled to ${nameOf(entry)}`;
            lead = `Scrolled ${labelOf(entry)} into view.`;
            break;
          }
          if (!["up", "down", "top", "bottom"].includes(input.direction ?? "")) {
            return invalid(
              "scroll needs a ref to bring into view, or direction up, down, top or bottom.",
            );
          }
          browser.did = `scrolled ${input.direction}`;
          await page.scroll(input.direction as "up" | "down" | "top" | "bottom");
          lead = `Scrolled ${input.direction}.`;
          break;
        }
        default:
          return invalid(
            "action is one of click, type, select, set, press, scroll, hover, fill, drag or upload.",
          );
      }
      await this.awaitAction(page, before, input, entry);
      return answer(browser, lead, input.action === "scroll" ? { kind: "screen" } : TOP, {
        entry: actedPage,
        refs,
      });
    });
  }

  /**
   * `signin` (docs/task-browser.md, "A kept login"): the login the captain
   * kept for the page's site, typed with real input into its username and
   * password fields, in the page or a frame of the same site, and never
   * sent. The values come from Secrets to this call alone: the fields read
   * hidden afterwards, no picture is taken while they hold them, and the
   * answer is scrubbed of them.
   */
  private async signIn(
    taskId: string,
    browser: Browser,
    input: BrowserActInput,
  ): Promise<BrowserAnswer> {
    const commands = this.core.commands;
    const logins = this.core.options.logins;
    const store = this.core.options.signIns;
    if (!logins || !store) {
      return refused(
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        `This browser keeps no logins: they are kept on the computer that runs Infinitary's Secrets, and this browser runs on another. Ask the captain on a card with ${appTool("emit_card")} browser_handoff to sign in.`,
      );
    }
    const address = pageAddress(browser);
    const where = loginPage(address);
    // i18n-exempt: a command answer served to the crewmate, not shown to a person
    if (!where) return refused("This page is not a web page, so there is nothing to sign in to.");
    if (!where.secure) {
      return refused(
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        "A login is typed only into a page served over https: this page uses plain http, where anyone on the network could read it.",
      );
    }
    const site = siteOf(address);
    const entry = store
      .records()
      .filter((record) => record.login && atOrUnder(site, record.site))
      .sort((a, b) => b.site.length - a.site.length)[0];
    if (!entry) {
      return refused(
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        `The captain kept no login for ${site}, and a login is typed only into the site it was kept for. Ask the captain on a card with ${appTool("emit_card")} browser_handoff to sign in.`,
      );
    }
    const granted = [...browser.saved.values()].includes(entry.id);
    if (!entry.automatic && !granted) {
      return refused(
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        `The captain's rule for ${entry.site} is Ask me each time, and they have not said yes for this task. Ask on a card with ${appTool("emit_card")} browser_handoff: it offers them Use my sign-in, which lets this task use the kept login.`,
      );
    }
    const actedPage = browser.current;
    const page = actedPage.page;
    const refs = actedPage.refs;
    const before = page.url();
    // i18n-exempt: a command answer served to the crewmate, not shown to a person
    const typed = await commands.guarded(taskId, browser, "type the kept login", async () => {
      const fields = loginFields(await page.nodes(), before);
      const usable = (field: LoginField): boolean =>
        field.secure && field.host !== undefined && fieldOfSite(field.host, entry);
      const named = (ref: string | undefined): LoginField | string => {
        const target = ref ? refs.resolve(ref) : undefined;
        if (!ref || !target) return commands.refusedRef(taskId, browser, ref ?? "");
        const field = fields.find((one) => one.target === target.target);
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        return field ?? `${labelOf(target)} is not a text field.`;
      };
      let user: LoginField | undefined;
      let pass: LoginField | undefined;
      const read = async (field: LoginField): Promise<string> => page.fieldType(field.target);
      if (input.ref || input.to) {
        const asked = [named(input.ref), named(input.to)];
        for (const one of asked) if (typeof one === "string") return refused(one);
        [user, pass] = asked as [LoginField, LoginField];
        if (!usable(user) || !usable(pass)) {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `A login is typed only into fields of ${entry.site} over https; a field in a frame of another site gets nothing.`,
          );
        }
        if ((await read(pass)) !== "password") {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `${labelOf(refs.resolve(input.to as string) as RefEntry)} is not a password field, and a password is typed only into an input of type password.`,
          );
        }
        if (!USERNAME_TYPES.has(await read(user))) {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `${labelOf(refs.resolve(input.ref as string) as RefEntry)} is not a text input a username goes into.`,
          );
        }
      } else {
        const candidates = fields.filter(usable).slice(0, LOGIN_FIELDS_READ);
        const types = new Map<LoginField, string>();
        for (const field of candidates) {
          if (await page.box(field.target)) types.set(field, await read(field));
        }
        const passwords = candidates.filter((field) => types.get(field) === "password");
        if (passwords.length === 0) {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `No password field of ${entry.site} is on the page now. Open its sign-in page, or name the fields: ${browserCommand("signin @username @password")}.`,
          );
        }
        if (passwords.length > 1) {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `The page has ${passwords.length} password fields. Name the username and password: ${browserCommand("signin @username @password")}.`,
          );
        }
        pass = passwords[0];
        const at = candidates.indexOf(pass as LoginField);
        user = candidates
          .slice(0, at)
          .reverse()
          .find((field) => USERNAME_TYPES.has(types.get(field) ?? ""));
        if (!user) {
          return refused(
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            `No username field comes before the password field. Name the fields: ${browserCommand("signin @username @password")}.`,
          );
        }
      }
      const fieldUser = user as LoginField;
      const fieldPass = pass as LoginField;
      const values = await logins.read(entry);
      if (!values) {
        return refused(
          // i18n-exempt: a command answer served to the crewmate, not shown to a person
          "The kept login could not be read from Secrets now, which may be locked. Ask the captain on a card with browser_handoff to sign in.",
        );
      }
      // Marked before anything is typed, so no read in between ever holds a value.
      refs.noteKept(fieldUser.target);
      refs.noteKept(fieldPass.target);
      for (const [field, value] of [
        [fieldUser, values.username],
        [fieldPass, values.password],
      ] as const) {
        if (
          browser.current !== actedPage ||
          browser.current.refs !== refs ||
          page.url() !== before
        ) {
          // i18n-exempt: a command answer served to the crewmate, not shown to a person
          return refused("The page moved before the login was typed. Read it again first.");
        }
        if (!(await page.box(field.target))) {
          // i18n-exempt: a command answer served to the crewmate, not shown to a person
          return refused("A sign-in field is no longer visible; read the page again.");
        }
        await page.focus(field.target, { selectAll: true });
        await page.insertText(value);
      }
      // i18n-exempt: a command answer served to the crewmate, not shown to a person
      browser.did = `typed the kept login for ${entry.site}`;
      this.core.options.note?.(
        taskId,
        // i18n-exempt: a note on the task's timeline in English, as the browser's other notes
        `used your login at ${entry.site}${entry.automatic ? ", as your rule for it allows" : ""}`,
      );
      const result = await answer(
        browser,
        // i18n-exempt: a command answer served to the crewmate, not shown to a person
        `Typed the kept login for ${entry.site} into its username and password fields without sending the form: they read ${HIDDEN_VALUE_WORDS}. Press the page's own sign-in button when ready.`,
        TOP,
        { entry: actedPage, refs },
      );
      return scrubbed(result, [values.username, values.password]);
    });
    return typed;
  }

  /**
   * The crewmate's files for the page's request, each a regular file inside
   * its task's working copy, by its own path there: a link out of the
   * working copy, or a path outside it, is refused.
   */
  private async workingCopyFiles(
    taskId: string,
    files: readonly string[],
  ): Promise<{ paths: string[] } | { refusal: string }> {
    const root = this.core.options.workingCopy?.(taskId);
    if (!root) return { refusal: "This task has no working copy to attach a file from." };
    const top = await realpath(root).catch(() => undefined);
    if (!top) return { refusal: "This task's working copy is not there to attach a file from." };
    const paths: string[] = [];
    for (const file of files) {
      const outside = `${quoted(file)} is not in your working copy: this browser attaches only files from it.`;
      const real = await realpath(resolve(root, file)).catch(() => undefined);
      if (!real) return { refusal: `${quoted(file)} is not a file in your working copy.` };
      if (!real.startsWith(`${top}${sep}`)) return { refusal: outside };
      if (
        real
          .slice(top.length + 1)
          .split(sep)
          .includes(".git")
      )
        return { refusal: outside };
      const kind = await stat(real).catch(() => undefined);
      if (!kind?.isFile())
        return { refusal: `${quoted(file)} is not a file in your working copy.` };
      paths.push(real);
    }
    return { paths };
  }

  /**
   * Click a control at its place on the page, with no resize between
   * finding it and pressing it. `found` runs once it has a place, before
   * the press; false when it has none.
   */
  private clickAt(
    browser: Browser,
    page: HostBrowserPage,
    target: number,
    found: () => void,
  ): Promise<boolean> {
    return this.core.steadily(browser, async () => {
      const box = await page.box(target);
      if (!box) return false;
      found();
      await page.click({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      return true;
    });
  }

  /**
   * How many times to look for a same-document move. A link, Enter and a
   * submitted field look the longest; any other click looks too, so a move
   * that starts after the first moment is still the answer's page. Typing,
   * choosing and scrolling look once, and look further only if the address
   * or title has already changed.
   */
  private navPolls(input: BrowserActInput, entry?: RefEntry): number {
    if (
      (input.action === "click" && (entry?.role === "link" || entry?.role === "menuitem")) ||
      (input.action === "press" && input.key?.toLowerCase() === "enter") ||
      (input.action === "type" && input.submit === true)
    ) {
      return SOFT_NAV_POLLS;
    }
    // Any other click can open a page without a full load too, a little sooner.
    if (input.action === "click") return CLICK_NAV_POLLS;
    return 1;
  }

  /**
   * Wait for a same-document move to commit, then for the page to settle,
   * before the answer reads the address and the outline. A move that never
   * comes ends after its bound, so a click that only acts on this page does
   * not wait the whole bound.
   */
  private async awaitAction(
    page: HostBrowserPage,
    before: { url: string; title: string },
    input: BrowserActInput,
    entry: RefEntry | undefined,
  ): Promise<void> {
    const polls = this.navPolls(input, entry);
    const read = (fn: () => string): string => {
      try {
        return fn();
      } catch {
        // The page closed itself during the wait. The click already happened.
        return "";
      }
    };
    const sleep = (ms: number): Promise<void> => this.core.commands.sleep(ms);
    try {
      for (let poll = 0; poll < polls; poll += 1) {
        await sleep(poll === 0 && polls === 1 ? ACT_SETTLE_MS : WAIT_POLL_MS);
        const url = read(() => page.url());
        const title = read(() => page.title());
        // An empty address is a page that closed itself. The click already landed.
        if (url === "") return;
        if (url === before.url && title === before.title) continue;
        await page.settle();
        for (let quiet = 0; quiet < POST_NAV_POLLS; quiet += 1) await sleep(WAIT_POLL_MS);
        await page.settle();
        return;
      }
      await page.settle();
    } catch {
      // A page that closed itself has already been acted on.
    }
  }
}
