/**
 * Elements a page makes clickable without a control's role
 * (docs/task-browser.md, "Clickable elements with no role"): a box or an
 * icon with a click handler, or one the page draws with a pointer cursor.
 * The host reads both facts off the page's snapshot (`clicksFromSnapshot`,
 * `applyClicks`); the outline asks `clickablesOf` which of them get a ref.
 *
 * Pure, as the outline is.
 */

import type { BrowserNode } from "./outline";
import type { PageSnapshot } from "./reading";

/** The computed styles the host's snapshot carries, in the order each laid-out node lists them. */
export const CLICK_STYLES = ["cursor", "visibility", "pointer-events"];

/**
 * How the page shows an element is clickable. A `pointer` cursor is meant for
 * the person looking; a `handler` alone may only be listening for clicks on
 * what the element holds.
 */
type ClickMark = { by: "pointer" | "handler"; classes?: string; hidden: boolean };

/** Characters of class names a line shows for an icon that has no words. */
const CLASSES_SHOWN = 80;

/** Elements within a clickable one whose class names are read for that. */
const CLASSED_READ = 20;

/** Characters of text a clickable element shows on its own line, as its name. */
const NAME_SHOWN = 200;

/** An icon font draws its pictures as characters from this range, which read as nothing. */
const ICON_CHARACTERS = /[\u{E000}-\u{F8FF}\u{F0000}-\u{10FFFD}]/gu;

const LABELABLE = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON", "METER", "OUTPUT", "PROGRESS"]);

const ELEMENT = /^[^#:]/;

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Each clickable element of the snapshot, by the host's node id. `named` holds
 * the elements the accessibility tree reads: a label is a control of its own
 * only while the field it stands for is not one of them, as for a hidden
 * checkbox the page draws itself.
 */
function clicksFromSnapshot(
  snapshot: PageSnapshot,
  named: ReadonlySet<number>,
): Map<number, ClickMark> {
  const marks = new Map<number, ClickMark>();
  const strings = snapshot.strings ?? [];
  const word = (index: number | undefined): string => strings[index ?? -1] ?? "";
  for (const document of snapshot.documents ?? []) {
    const nodes = document.nodes;
    const ids = nodes?.backendNodeId ?? [];
    const parents = nodes?.parentIndex ?? [];
    const names = ids.map((_, index) => word(nodes?.nodeName?.[index]).toUpperCase());
    const handled = new Set(nodes?.isClickable?.index ?? []);
    const laidOut = new Map<number, number>();
    (document.layout?.nodeIndex ?? []).forEach((node, at) => {
      if (!laidOut.has(node)) laidOut.set(node, at);
    });
    const style = (index: number, which: number): string =>
      word(document.layout?.styles?.[laidOut.get(index) ?? -1]?.[which]);
    const attribute = (index: number, wanted: string): string => {
      const pairs = nodes?.attributes?.[index] ?? [];
      for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
        if (word(pairs[pair]).toLowerCase() === wanted) return word(pairs[pair + 1]);
      }
      return "";
    };
    // The cursor is inherited, so it says something only where it starts. A
    // parent with no box of its own (`display: contents`) passes it on.
    const inheritsPointer = (index: number): boolean => {
      let above = parents[index] ?? -1;
      while (above >= 0 && !laidOut.has(above)) above = parents[above] ?? -1;
      return above >= 0 && style(above, 0) === "pointer";
    };
    const held = new Map<number, number[]>();
    parents.forEach((parent, index) => {
      const beside = held.get(parent);
      if (beside) beside.push(index);
      else if (parent >= 0) held.set(parent, [index]);
    });
    const within = function* (index: number): Iterable<number> {
      for (const child of held.get(index) ?? []) {
        yield child;
        yield* within(child);
      }
    };
    const fields = new Map<string, number>();
    names.forEach((name, index) => {
      const id = LABELABLE.has(name) ? attribute(index, "id") : "";
      if (id && !fields.has(id)) fields.set(id, index);
    });
    const labelled = (index: number): number | undefined => {
      const id = attribute(index, "for");
      if (id) return fields.get(id);
      for (const child of within(index)) if (LABELABLE.has(names[child] ?? "")) return child;
      return undefined;
    };
    const classesOf = (index: number): string | undefined => {
      const classes: string[] = [];
      let length = 0;
      const read = [index];
      for (const child of within(index)) {
        if (read.length > CLASSED_READ) break;
        read.push(child);
      }
      for (const at of read) {
        for (const name of attribute(at, "class").split(/\s+/)) {
          if (!name || classes.includes(name)) continue;
          length += name.length + 1;
          if (length > CLASSES_SHOWN) return classes.join(" ") || undefined;
          classes.push(name);
        }
      }
      return classes.join(" ") || undefined;
    };

    const isPage = (name: string): boolean => name === "HTML" || name === "BODY";
    // A pointer cursor over the whole page says nothing of any one element.
    const everywhere = names.some((name, index) => isPage(name) && style(index, 0) === "pointer");

    ids.forEach((id, index) => {
      const name = names[index] ?? "";
      const pointer = !everywhere && style(index, 0) === "pointer";
      if (!pointer && !handled.has(index)) return;
      if (!ELEMENT.test(name) || isPage(name)) return;
      const at = laidOut.get(index);
      const [, , width = 0, height = 0] = document.layout?.bounds?.[at ?? -1] ?? [];
      if (at === undefined || width < 1 || height < 1) return;
      if (style(index, 1) !== "visible" || style(index, 2) === "none") return;
      const own = handled.has(index);
      if (!own && inheritsPointer(index)) return;
      if (name === "LABEL") {
        // Chromium calls every label clickable; one that stands for nothing does nothing.
        const field = labelled(index);
        if (field === undefined || named.has(ids[field] ?? -1)) return;
      } else if (!pointer && names[parents[index] ?? -1] === "BODY") {
        // An app's own root listens for every click on the page it draws.
        if ((held.get(index) ?? []).some((child) => ELEMENT.test(names[child] ?? ""))) return;
      }
      const classes = classesOf(index);
      let above = parents[index] ?? -1;
      while (above >= 0 && attribute(above, "aria-hidden") !== "true") above = parents[above] ?? -1;
      marks.set(id, {
        by: pointer ? "pointer" : "handler",
        ...(classes ? { classes } : {}),
        hidden: above >= 0,
      });
    });
  }
  return marks;
}

/** Put each mark on the accessibility node it belongs to. */
export function applyClicks(nodes: readonly BrowserNode[], snapshot: PageSnapshot): BrowserNode[] {
  const named = new Set<number>();
  for (const node of nodes) {
    if (!node.ignored && node.target !== undefined) named.add(node.target);
  }
  const marks = clicksFromSnapshot(snapshot, named);
  if (marks.size === 0) return [...nodes];
  return withUnread(nodes, snapshot, marks).map((node) => {
    const mark = node.target === undefined ? undefined : marks.get(node.target);
    if (!mark) return node;
    return {
      ...node,
      properties: {
        ...node.properties,
        clickable: mark.by,
        ...(mark.classes ? { classes: mark.classes } : {}),
      },
    };
  });
}

/**
 * The tree with a node for each marked element Chromium leaves out of it: an
 * inline box that says nothing itself, or an icon drawn as a background or
 * marked `aria-hidden`. Each stands where the page has it, around the nodes it
 * holds. What lies inside a part the page hides stays out, as when a dialog
 * covers the page.
 */
function withUnread(
  nodes: readonly BrowserNode[],
  snapshot: PageSnapshot,
  marks: ReadonlyMap<number, ClickMark>,
): BrowserNode[] {
  const byTarget = new Map<number, BrowserNode>();
  for (const node of nodes) {
    if (node.target !== undefined && !byTarget.has(node.target)) byTarget.set(node.target, node);
  }
  const unread = new Set<number>();
  for (const [id, mark] of marks) if (!byTarget.has(id) && !mark.hidden) unread.add(id);
  if (unread.size === 0) return [...nodes];

  // Snapshot nodes are listed in the page's own order.
  const parents = new Map<number, number>();
  const order = new Map<number, number>();
  for (const { nodes: listed } of snapshot.documents ?? []) {
    const ids = listed?.backendNodeId ?? [];
    ids.forEach((id, index) => {
      order.set(id, order.size);
      const parent = ids[listed?.parentIndex?.[index] ?? -1];
      if (parent !== undefined) parents.set(id, parent);
    });
  }
  const holder = (id: number): number | undefined => {
    let above = parents.get(id);
    while (above !== undefined && !byTarget.has(above) && !unread.has(above)) {
      above = parents.get(above);
    }
    return above;
  };
  /** The marked elements the tree leaves out, by the element that holds them. */
  const added = new Map<number, number[]>();
  for (const id of unread) {
    const above = holder(id);
    if (above === undefined) continue;
    const beside = added.get(above);
    if (beside) beside.push(id);
    else added.set(above, [id]);
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const out: BrowserNode[] = [];
  /** What a node holds, once each element left out takes its place among the `kids` of its own. */
  const place = (at: number, under: string, kids: readonly string[]): string[] => {
    const waiting = [...(added.get(at) ?? [])].sort(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
    );
    if (waiting.length === 0) return [...kids];
    const taken = new Map<number, string[]>(waiting.map((id) => [id, []]));
    const own: string[] = [];
    for (const kid of kids) {
      let above = byId.get(kid)?.target;
      while (above !== undefined && above !== at && !taken.has(above)) above = parents.get(above);
      const into = above === undefined ? undefined : taken.get(above);
      if (into) into.push(kid);
      else own.push(kid);
    }
    const placed: string[] = [];
    const add = (id: number): void => {
      const node = `${under}+${id}`;
      const childIds = place(id, node, taken.get(id) ?? []);
      out.push({
        id: node,
        role: "generic",
        name: "",
        ignored: true,
        childIds,
        target: id,
        properties: {},
      });
      placed.push(node);
    };
    for (const kid of own) {
      const kidAt = order.get(byId.get(kid)?.target ?? -1);
      while (
        kidAt !== undefined &&
        waiting[0] !== undefined &&
        (order.get(waiting[0]) ?? 0) < kidAt
      ) {
        add(waiting.shift() as number);
      }
      placed.push(kid);
    }
    for (const id of waiting) add(id);
    return placed;
  };
  for (const node of nodes) {
    const holds = node.target !== undefined && byTarget.get(node.target) === node;
    out.push(
      holds && added.has(node.target as number)
        ? { ...node, childIds: place(node.target as number, node.id, node.childIds) }
        : node,
    );
  }
  return out;
}

/** What the outline writes for one clickable element. */
export type Clickable = {
  /** Its own name, or the text it holds. */
  name: string;
  /** Whether its line says all it holds, so nothing is read beneath it. */
  whole: boolean;
};

export type ClickableRules = {
  /** Whether the node carries a ref already, or is a part of the page someone types in. */
  control: (node: BrowserNode) => boolean;
  /** Whether the node gives what it holds a shape of its own: a list, a heading, a table. */
  shape: (node: BrowserNode) => boolean;
};

type Held = {
  /** A control, a clickable element or a frame. */
  control: boolean;
  shape: boolean;
  texts: string[];
  /** The time and tooltip each text's own line would show. */
  marks: string[];
  title?: string;
};

const nothing = (): Held => ({ control: false, shape: false, texts: [], marks: [] });

const markOf = ({ properties }: BrowserNode): string =>
  JSON.stringify([properties.datetime, properties.title]);

/**
 * The clickable elements that get a ref: the innermost ones only, so a
 * wrapper of a control never carries a second ref for it. One that only
 * listens for clicks counts while it holds one short piece of text or an
 * icon: a larger one is a part of the page that handles its own controls'
 * clicks.
 */
export function clickablesOf(
  nodes: readonly BrowserNode[],
  rules: ClickableRules,
): Map<string, Clickable> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Set(nodes.flatMap((node) => node.childIds));
  const found = new Map<string, Clickable>();
  const seen = new Set<string>();
  const words = (node: BrowserNode): string =>
    node.ignored ? "" : flat(node.name.replace(ICON_CHARACTERS, ""));
  const visit = (id: string): Held => {
    const node = byId.get(id);
    const held = nothing();
    if (!node || seen.has(id)) return held;
    seen.add(id);
    const own = words(node);
    if (node.role === "StaticText") {
      if (own) held.texts.push(own);
      held.marks.push(markOf(node));
      return held;
    }
    if (rules.control(node)) return { ...held, control: true };
    for (const child of node.childIds) {
      const one = visit(child);
      held.control ||= one.control;
      held.shape ||= one.shape;
      held.texts.push(...one.texts);
      held.marks.push(...one.marks);
      held.title ??= one.title;
    }
    const title = typeof node.properties.title === "string" ? node.properties.title : undefined;
    const by = node.properties.clickable;
    if (by !== undefined && node.target !== undefined && !held.control) {
      // A tooltip of its own is named on its line; one from within names an icon.
      const name = own || held.texts.join(" ") || (title ? "" : flat(held.title ?? ""));
      const small = !held.shape && name.length <= NAME_SHOWN;
      if (by === "pointer" || small) {
        const marked = held.texts.length > 0 && held.marks.some((mark) => mark !== markOf(node));
        found.set(id, { name, whole: small && !marked });
        held.control = true;
      }
    }
    held.control ||= node.role === "Iframe" || node.role === "IframePresentational";
    held.shape ||= rules.shape(node);
    if (held.texts.length === 0 && own) held.texts.push(own);
    held.title ??= title;
    return held;
  };
  for (const node of nodes) if (!children.has(node.id)) visit(node.id);
  return found;
}
