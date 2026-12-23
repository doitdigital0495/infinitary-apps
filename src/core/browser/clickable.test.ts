import { describe, expect, it } from "vitest";
import { applyClicks } from "./clickable";
import { type BrowserNode, outlinePage, RefBook } from "./outline";
import type { PageSnapshot } from "./reading";

/**
 * Which elements without a control's role get a ref. Each page below is one
 * tree, read the two ways the host reads a real one: as Chromium's
 * accessibility tree, and as its snapshot with a click handler, a cursor and a
 * box on each element. tests/e2e/task-browser-actions.spec.ts clicks them on a
 * real page.
 */

type El = {
  tag: string;
  /** Its accessibility role; a box the tree passes over when absent. */
  role?: string;
  name?: string;
  attributes?: Record<string, string>;
  handler?: true;
  cursor?: "pointer";
  /** Not laid out, so not in the accessibility tree either. */
  gone?: true;
  /** Laid out, and left out of the accessibility tree: what it holds reads in its place. */
  unread?: true;
  size?: [number, number];
  visibility?: "hidden";
  events?: "none";
  properties?: BrowserNode["properties"];
  frameUrl?: string;
  held?: (El | string)[];
};

const el = (tag: string, more: Omit<El, "tag"> = {}): El => ({ tag, ...more });

function read(...body: (El | string)[]): BrowserNode[] {
  const nodes: BrowserNode[] = [];
  const strings: string[] = [];
  const at = (word: string): number => {
    const known = strings.indexOf(word);
    return known >= 0 ? known : strings.push(word) - 1;
  };
  const dom = {
    nodeName: [] as number[],
    backendNodeId: [] as number[],
    attributes: [] as number[][],
    parentIndex: [] as number[],
    isClickable: { index: [] as number[] },
  };
  const layout = {
    nodeIndex: [] as number[],
    bounds: [] as number[][],
    styles: [] as number[][],
  };
  const visit = (one: El | string, parent: number, cursor: string, gone: boolean): string[] => {
    const spec: El = typeof one === "string" ? { tag: "#text" } : one;
    const index = dom.nodeName.push(at(spec.tag)) - 1;
    dom.backendNodeId.push(index + 1);
    dom.parentIndex.push(parent);
    dom.attributes.push(
      Object.entries(spec.attributes ?? {})
        .flat()
        .map(at),
    );
    if (spec.handler) dom.isClickable.index.push(index);
    const hand = spec.cursor ?? cursor;
    const away = gone || spec.gone === true;
    if (!away) {
      layout.nodeIndex.push(index);
      layout.bounds.push([0, 0, ...(spec.size ?? [100, 20])]);
      layout.styles.push([hand, spec.visibility ?? "visible", spec.events ?? "auto"].map(at));
    }
    const node: BrowserNode = {
      id: String(index),
      role: typeof one === "string" ? "StaticText" : (spec.role ?? "generic"),
      name: typeof one === "string" ? one : (spec.name ?? ""),
      ignored: false,
      childIds: [],
      target: index + 1,
      properties: spec.properties ?? {},
      ...(spec.frameUrl ? { frameUrl: spec.frameUrl } : {}),
    };
    const absent = away || spec.unread === true;
    if (!absent) nodes.push(node);
    node.childIds = (spec.held ?? []).flatMap((child) => visit(child, index, hand, away));
    return absent ? [...node.childIds] : [node.id];
  };
  visit(el("HTML", { role: "RootWebArea", held: [el("BODY", { held: body })] }), -1, "auto", false);
  const snapshot: PageSnapshot = { documents: [{ nodes: dom, layout }], strings };
  return applyClicks(nodes, snapshot);
}

/** The outline's lines, with each ref's number left out. */
function lines(...body: (El | string)[]): string[] {
  const { text } = outlinePage(read(...body), new RefBook(() => 1));
  return text.replace(/\[g1:e\d+\]/g, "[ref]").split("\n");
}

/** Under an app's own root, as a real page's boxes are. */
const app = (...held: (El | string)[]): El => el("DIV", { held });

describe("clickable elements with no control role", () => {
  it("gives a box with only a click handler and an icon with a pointer cursor a ref each", () => {
    expect(
      lines(
        app(
          el("DIV", { handler: true, held: [el("SPAN", { held: ["Pick an open item"] })] }),
          el("SPAN", {
            handler: true,
            cursor: "pointer",
            attributes: { class: "eb-icon-search" },
            held: ["\u{E900}"],
          }),
          el("DIV", { cursor: "pointer", held: ["Book the", el("B", { held: ["lines"] })] }),
        ),
      ),
    ).toEqual([
      'clickable "Pick an open item" [ref]',
      "clickable [ref] (class: eb-icon-search)",
      'clickable "Book the lines" [ref]',
    ]);
  });

  it("gives one the accessibility tree leaves out a ref where the page has it", () => {
    const icon = (name: string, attributes = {}): El =>
      el("I", { unread: true, cursor: "pointer", attributes: { class: name, ...attributes } });
    expect(
      lines(
        app(
          icon("first"),
          "Row",
          el("SPAN", {
            unread: true,
            cursor: "pointer",
            held: ["Open", el("B", { unread: true, held: ["it"] })],
          }),
          icon("bin", { "aria-hidden": "true" }),
          el("SPAN", { unread: true, handler: true, held: [icon("nested"), "Copy"] }),
          "End",
          icon("last"),
        ),
        // The page behind an open dialog: a person cannot click it either.
        el("DIV", { unread: true, attributes: { "aria-hidden": "true" }, held: [icon("behind")] }),
      ),
    ).toEqual([
      "clickable [ref] (class: first)",
      'text "Row"',
      'clickable "Open it" [ref]',
      "clickable [ref] (class: bin)",
      "clickable [ref] (class: nested)",
      'text "Copy"',
      'text "End"',
      "clickable [ref] (class: last)",
    ]);
  });

  it("gives plain text, hidden boxes and boxes that take no clicks none", () => {
    expect(
      lines(
        app(
          el("P", { role: "paragraph", held: ["Only text."] }),
          el("DIV", { cursor: "pointer", visibility: "hidden" }),
          el("DIV", { cursor: "pointer", size: [100, 0] }),
          el("DIV", { cursor: "pointer", events: "none", held: ["Off"] }),
        ),
      ),
    ).toEqual(['text "Only text."', 'text "Off"']);
  });

  it("gives a wrapper of a control or of another clickable element none", () => {
    const button = el("BUTTON", { role: "button", name: "Save", handler: true, held: ["Save"] });
    expect(lines(app(el("DIV", { handler: true, cursor: "pointer", held: [button] })))).toEqual([
      'button "Save" [ref]',
    ]);
    expect(
      lines(
        app(
          el("DIV", {
            handler: true,
            held: [
              "Tools",
              el("SPAN", { cursor: "pointer", held: ["Copy"] }),
              el("SPAN", { cursor: "pointer", held: ["Move"] }),
            ],
          }),
        ),
      ),
    ).toEqual(['text "Tools"', 'clickable "Copy" [ref]', 'clickable "Move" [ref]']);
  });

  it("never makes a part of the page that only listens for clicks a control", () => {
    const list = el("UL", {
      role: "list",
      handler: true,
      held: [el("LI", { role: "listitem", held: ["One"] })],
    });
    expect(lines(app(list))).toEqual(["list", "  listitem", '    text "One"']);
    // An app's own root, right under the body, and a page all in the pointer cursor.
    expect(lines(el("DIV", { handler: true, held: [el("P", { held: ["Saved."] })] }))).toEqual([
      'text "Saved."',
    ]);
    expect(lines(app(el("DIV", { handler: true, held: ["word ".repeat(60)] })))).toEqual([
      `text "${"word ".repeat(60).trim()}"`,
    ]);
    // A box right under the body that holds its own words is one.
    expect(lines(el("DIV", { handler: true, held: ["Open"] }))).toEqual(['clickable "Open" [ref]']);
  });

  it("reads what a larger clickable box holds beneath its line, and a row's on the row's own", () => {
    const heading = el("H2", { role: "heading", name: "Line", properties: { level: 2 } });
    expect(
      lines(
        app(
          el("DIV", { cursor: "pointer", held: [heading, el("P", { held: ["12.50 out"] })] }),
          el("TR", {
            role: "row",
            cursor: "pointer",
            held: [
              el("TD", { role: "cell", held: ["A"] }),
              el("TD", { role: "cell", held: ["B"] }),
            ],
          }),
          el("H3", {
            role: "heading",
            name: "More",
            properties: { level: 3 },
            held: [el("SPAN", { handler: true, held: ["More"] })],
          }),
          el("IMG", { role: "image", name: "Map", cursor: "pointer" }),
        ),
      ),
    ).toEqual([
      "clickable [ref]",
      '  heading "Line" (level 2)',
      '  text "12.50 out"',
      "row [ref]",
      '  text "A"',
      '  text "B"',
      'heading "More" (level 3)',
      '  clickable "More" [ref]',
      'image "Map" [ref]',
    ]);
  });

  it("gives a label a ref only while the field it stands for has none", () => {
    const field = (gone?: true): El =>
      el("INPUT", { role: "checkbox", attributes: { id: "agree" }, ...(gone ? { gone } : {}) });
    const label = (held: (El | string)[], attributes = {}): El =>
      el("LABEL", { role: "LabelText", handler: true, attributes, held });
    expect(lines(app(label(["Agree"], { for: "agree" }), field()))).toEqual([
      'text "Agree"',
      "checkbox [ref]",
    ]);
    expect(lines(app(label(["Agree"], { for: "agree" }), field(true)))).toEqual([
      'clickable "Agree" [ref]',
    ]);
    expect(lines(app(label(["Agree", field(true)])))).toEqual(['clickable "Agree" [ref]']);
    expect(lines(app(label(["Agree"])))).toEqual(['text "Agree"']);
  });

  it("gives a part of the page someone types in none", () => {
    const editable = { editable: "richtext" };
    expect(
      lines(
        app(
          el("DIV", {
            handler: true,
            properties: editable,
            held: [el("P", { handler: true, properties: editable, held: ["Draft"] })],
          }),
        ),
      ),
    ).toEqual(['text "Draft"']);
  });

  it("carries the human check on a clickable element inside one, and not in another frame", () => {
    const frame = (frameUrl: string, words: string): El =>
      el("IFRAME", {
        role: "Iframe",
        frameUrl,
        held: [el("DIV", { held: [el("DIV", { cursor: "pointer", held: [words] })] })],
      });
    const refs = new RefBook(() => 1);
    const { text } = outlinePage(
      read(
        frame("https://pay.example/form", "Pay"),
        frame("https://challenges.cloudflare.com/x", "I am human"),
      ),
      refs,
    );
    const entry = (words: string) =>
      refs.resolve(new RegExp(`"${words}" \\[(.+?)\\]`).exec(text)?.[1] ?? "");
    expect(entry("Pay")).toMatchObject({ role: "clickable element", name: "Pay" });
    expect(entry("Pay")?.check).toBeUndefined();
    expect(entry("I am human")?.check).toBe("challenges.cloudflare.com");
  });
});
