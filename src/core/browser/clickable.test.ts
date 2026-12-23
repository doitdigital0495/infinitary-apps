import { describe, expect, it } from "vitest";
import { applyClicks } from "./clickable";
import { type BrowserNode, HUMAN_CHECK_WORDS, outlinePage, RefBook } from "./outline";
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
  cursor?: "pointer" | "auto";
  /** Not laid out, so not in the accessibility tree either. */
  gone?: true;
  /** Laid out, and left out of the accessibility tree: what it holds reads in its place. */
  unread?: true;
  /** In the accessibility tree as a node that says nothing. */
  ignored?: true;
  size?: [number, number];
  visibility?: "hidden";
  events?: "none";
  properties?: BrowserNode["properties"];
  frameUrl?: string;
  held?: (El | string)[];
};

const el = (tag: string, more: Omit<El, "tag"> = {}): El => ({ tag, ...more });

function read(...body: (El | string)[]): BrowserNode[] {
  return readPage(el("BODY", { held: body }));
}

function readPage(body: El): BrowserNode[] {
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
      ignored: spec.ignored === true,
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
  visit(el("HTML", { role: "RootWebArea", held: [body] }), -1, "auto", false);
  const snapshot: PageSnapshot = { documents: [{ nodes: dom, layout }], strings };
  return applyClicks(nodes, snapshot);
}

/** The outline's lines, with each ref's number left out. */
function lines(...body: (El | string)[]): string[] {
  return linesOf(read(...body));
}

function linesOf(nodes: BrowserNode[]): string[] {
  const { text } = outlinePage(nodes, new RefBook(() => 1));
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
        el("DIV", {
          ignored: true,
          attributes: { "aria-hidden": "true" },
          held: [el("DIV", { ignored: true, cursor: "pointer", held: [icon("under")] })],
        }),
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
    // An app's own root, right under the body.
    expect(lines(el("DIV", { handler: true, held: [el("P", { held: ["Saved."] })] }))).toEqual([
      'text "Saved."',
    ]);
    expect(lines(app(el("DIV", { handler: true, held: ["word ".repeat(60)] })))).toEqual([
      `text "${"word ".repeat(60).trim()}"`,
    ]);
  });

  it("gives a box right under the page's body a ref, whether or not another box holds its label", () => {
    for (const label of ["Open", el("SPAN", { held: ["Open"] }), el("DIV", { held: ["Open"] })]) {
      expect(lines(el("DIV", { handler: true, held: [label] }))).toEqual([
        'clickable "Open" [ref]',
      ]);
    }
  });

  it("counts a drawing right under the page's body as one picture, and not a page drawn in it", () => {
    const strokes = Array.from({ length: 30 }, () => el("path"));
    const drawing = (more: Omit<El, "tag"> = {}): El =>
      el("svg", { ...more, held: [el("g", { held: strokes })] });
    expect(
      lines(
        el("DIV", { handler: true, attributes: { class: "lens" }, held: [drawing()] }),
        drawing({ handler: true, attributes: { class: "bin" } }),
      ),
    ).toEqual(["clickable [ref] (class: lens)", "clickable [ref] (class: bin)"]);
    const page = el("foreignObject", { held: [el("P", { held: ["Saved."] })] });
    expect(lines(el("DIV", { handler: true, held: [el("svg", { held: [page] })] }))).toEqual([
      'text "Saved."',
    ]);
  });

  it("counts a pointer cursor where it starts, and never the whole page's own", () => {
    const words = el("P", { held: ["Only text."] });
    const reset = el("DIV", {
      cursor: "auto",
      held: ["Menu", el("SPAN", { cursor: "pointer", held: ["Copy"] })],
    });
    expect(linesOf(readPage(el("BODY", { cursor: "pointer", held: [app(words, reset)] })))).toEqual(
      ['text "Only text."', 'text "Menu"', 'clickable "Copy" [ref]'],
    );
    // With the page's own cursor, a large listener is still only a listener.
    const listener = el("DIV", { handler: true, held: ["word ".repeat(60)] });
    expect(linesOf(readPage(el("BODY", { cursor: "pointer", held: [app(listener)] })))).toEqual([
      `text "${"word ".repeat(60).trim()}"`,
    ]);
  });

  it("keeps the words a person sees when the box carries another name", () => {
    const box = (name: string): El =>
      el("DIV", { handler: true, name, held: [el("SPAN", { held: ["Factuur 1001"] })] });
    expect(lines(app(box("Kies")))).toEqual(['clickable "Kies" [ref]', '  text "Factuur 1001"']);
    expect(lines(app(box("Factuur 1001")))).toEqual(['clickable "Factuur 1001" [ref]']);
    // Without its space it is another word, which a search for the shown one would miss.
    expect(lines(app(box("Factuur1001")))).toEqual([
      'clickable "Factuur1001" [ref]',
      '  text "Factuur 1001"',
    ]);
    const drawn = el("SVG", { role: "img", name: "Totals", held: ["12"] });
    expect(lines(app(el("DIV", { handler: true, held: [drawn, "Open"] })))).toEqual([
      'clickable "Totals Open" [ref]',
    ]);
  });

  it("reads a page with more text in one box than a call takes arguments", () => {
    const many = Array.from({ length: 150_000 }, () => "word");
    const nodes = read(app(el("DIV", { cursor: "pointer", held: many })));
    expect(linesOf(nodes).slice(0, 2)).toEqual(["clickable [ref]", '  text "word"']);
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
          el("IMG", { role: "image", cursor: "pointer", attributes: { class: "zoom" } }),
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
      "image [ref] (class: zoom)",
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
    const frame = (frameUrl: string, words: string, more: Omit<El, "tag"> = {}): El =>
      el("IFRAME", {
        role: "Iframe",
        frameUrl,
        held: [el("DIV", { held: [el("DIV", { handler: true, held: [words] })] })],
        ...more,
      });
    const check = "https://challenges.cloudflare.com/x";
    const refs = new RefBook(() => 1);
    const { text } = outlinePage(
      read(
        app(
          frame("https://pay.example/form", "Pay"),
          // The frame's own element answers clicks too, and one stands in a heading.
          frame(check, "I am human", { cursor: "pointer", handler: true }),
          el("H2", { role: "heading", name: "Prove it", held: [frame(check, "Press here")] }),
          el("IFRAME", { unread: true, cursor: "pointer", attributes: { class: "covered" } }),
        ),
      ),
      refs,
    );
    expect(text.replace(/\[g1:e\d+\]/g, "[ref]").split("\n")).toEqual([
      "frame from pay.example",
      '  clickable "Pay" [ref]',
      `frame from challenges.cloudflare.com: ${HUMAN_CHECK_WORDS}`,
      '  clickable "I am human" [ref]',
      'heading "Prove it"',
      `  frame from challenges.cloudflare.com: ${HUMAN_CHECK_WORDS}`,
      '    clickable "Press here" [ref]',
    ]);
    const entry = (words: string) =>
      refs.resolve(new RegExp(`"${words}" \\[(.+?)\\]`).exec(text)?.[1] ?? "");
    expect(entry("Pay")).toMatchObject({ role: "clickable element", name: "Pay" });
    expect(entry("Pay")?.check).toBeUndefined();
    expect(entry("I am human")?.check).toBe("challenges.cloudflare.com");
    expect(entry("Press here")?.check).toBe("challenges.cloudflare.com");
  });
});
