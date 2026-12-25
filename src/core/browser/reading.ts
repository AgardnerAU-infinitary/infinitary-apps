/**
 * Facts the host reads off a page and the core folds into the outline
 * (docs/task-browser.md, "What a crewmate reads"): a time element's
 * machine-readable time, a title tooltip, which elements the page's
 * window shows, a whole-page picture's width, and one noisy error a
 * signed-out page logs on its own.
 */

import type { BrowserNode } from "./outline";

/** One element's machine-readable time and title tooltip, keyed by the host's node id. */
export type PageMark = { datetime?: string; title?: string };

export function applyMarks(
  nodes: readonly BrowserNode[],
  marks: ReadonlyMap<number, PageMark>,
): BrowserNode[] {
  if (marks.size === 0) return [...nodes];
  return nodes.map((node) => {
    if (node.target === undefined) return node;
    const mark = marks.get(node.target);
    if (!mark) return node;
    return {
      ...node,
      properties: {
        ...node.properties,
        ...(mark.datetime ? { datetime: mark.datetime } : {}),
        ...(mark.title ? { title: mark.title } : {}),
      },
    };
  });
}

/**
 * The snapshot the host reads (`DOMSnapshot.captureSnapshot`): string
 * indexes, one attribute pair list per node. Only the fields the marks
 * need are read; the rest is ignored.
 */
export type PageSnapshot = {
  documents?: {
    nodes?: {
      nodeName?: number[];
      backendNodeId?: number[];
      attributes?: number[][];
      /** What each `input` or `textarea` holds now, by its index in this list; -1 for an empty one. */
      inputValue?: { index: number[]; value: number[] };
      textValue?: { index: number[]; value: number[] };
      /** Index of each node's parent in this list, or -1 for a root. */
      parentIndex?: number[];
    };
    /** The laid-out nodes: each one's index in `nodes`, and its box on the page. */
    layout?: { nodeIndex?: number[]; bounds?: number[][] };
    /** How far the document is scrolled, in the page's own pixels. */
    scrollOffsetX?: number;
    scrollOffsetY?: number;
  }[];
  strings?: string[];
};

export type PageSize = { width: number; height: number };

export type PageScreen = {
  laidOut: Set<number>;
  onScreen: Set<number>;
  /** Where the window shows each element that has a size, from the window's top left. */
  boxes?: Map<number, { x: number; y: number; width: number; height: number }>;
};

/**
 * Which elements of the page's own document the window shows, from a page
 * snapshot: a laid-out element whose box meets the viewport once the
 * document's scroll is taken off. A frame's document is left out, since
 * the outline does not read it.
 */
export function screenFromSnapshot(snapshot: PageSnapshot, viewport: PageSize): PageScreen {
  const laidOut = new Set<number>();
  const onScreen = new Set<number>();
  const boxes = new Map<number, { x: number; y: number; width: number; height: number }>();
  const document = snapshot.documents?.[0];
  const ids = document?.nodes?.backendNodeId ?? [];
  const indexes = document?.layout?.nodeIndex ?? [];
  const bounds = document?.layout?.bounds ?? [];
  const left = document?.scrollOffsetX ?? 0;
  const top = document?.scrollOffsetY ?? 0;
  for (let at = 0; at < indexes.length; at += 1) {
    const id = ids[indexes[at] ?? -1];
    const box = bounds[at];
    if (id === undefined || !box || box.length < 4) continue;
    laidOut.add(id);
    const [x = 0, y = 0, width = 0, height = 0] = box;
    const meets =
      x - left < viewport.width &&
      x - left + width > 0 &&
      y - top < viewport.height &&
      y - top + height > 0;
    // An empty box meets the window only where it sits inside it.
    if (meets || (width === 0 && height === 0 && y - top >= 0 && y - top < viewport.height)) {
      onScreen.add(id);
    }
    if (meets && width > 0 && height > 0) boxes.set(id, { x: x - left, y: y - top, width, height });
  }
  return { laidOut, onScreen, boxes };
}

/**
 * Mark each node the page lays out with whether its window shows it now, and where;
 * a node it does not lay out is left unmarked, and reads as where its
 * parent is.
 */
export function applyScreen(nodes: readonly BrowserNode[], screen: PageScreen): BrowserNode[] {
  if (screen.laidOut.size === 0) return [...nodes];
  return nodes.map((node) => {
    if (node.target === undefined || !screen.laidOut.has(node.target)) return node;
    const box = screen.boxes?.get(node.target);
    return { ...node, onScreen: screen.onScreen.has(node.target), ...(box ? { box } : {}) };
  });
}

function textAt(strings: string[], index: number | undefined): string {
  if (index === undefined || index < 0) return "";
  return strings[index] ?? "";
}

/** Inputs that hold no typed text: their value is the page's own word for them, or a pick. */
const UNTYPED_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Inputs whose value stays empty until what was typed makes a whole number or
 * date, such as `123-45-6789` in a number field, though the browser names
 * things by what is there so far. Only their type tells that they may hold some.
 */
const PARTLY_TYPED_INPUTS = new Set(["date", "datetime-local", "month", "number", "time", "week"]);

/**
 * The elements that hold text someone typed, from a page snapshot: a field
 * with a value, or one that may be partly filled, and every element of an
 * editable part. The snapshot holds the parts of a page it does not draw,
 * whose fields the accessibility tree names no value for.
 */
export function typedFromSnapshot(snapshot: PageSnapshot): Set<number> {
  const typed = new Set<number>();
  const strings = snapshot.strings ?? [];
  for (const { nodes } of snapshot.documents ?? []) {
    if (!nodes) continue;
    const ids = nodes.backendNodeId ?? [];
    const attribute = (at: number, name: string): string | undefined => {
      const pairs = nodes.attributes?.[at] ?? [];
      for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
        if (textAt(strings, pairs[pair]).toLowerCase() === name)
          return textAt(strings, pairs[pair + 1])
            .trim()
            .toLowerCase();
      }
      return undefined;
    };
    for (const held of [nodes.inputValue, nodes.textValue]) {
      held?.index.forEach((at, place) => {
        const id = ids[at];
        const type = attribute(at, "type") ?? "";
        if (id === undefined || UNTYPED_INPUTS.has(type)) return;
        if (textAt(strings, held.value[place]) || PARTLY_TYPED_INPUTS.has(type)) typed.add(id);
      });
    }
    const editable: boolean[] = [];
    ids.forEach((id, at) => {
      // The list holds each element after its parent.
      const own = attribute(at, "contenteditable");
      editable[at] =
        own === undefined || own === "inherit"
          ? (editable[nodes.parentIndex?.[at] ?? -1] ?? false)
          : own !== "false";
      if (editable[at]) typed.add(id);
    });
  }
  return typed;
}

/**
 * Say of each node what the accessibility tree does not: whether the page has
 * typed text in there that the tree leaves out (`BrowserNode.typedInside`).
 * The tree has no node at all for some elements that the browser still names
 * things by. In `namedBy` such a one reads as the parts in it that the tree
 * does have, and stays there itself while the page holds typed text.
 *
 * With no snapshot nothing tells. Then each element the tree leaves out with
 * nothing inside it may hold typed text, one that wraps parts the tree does
 * read being only a wrapper, and so may each it has no node for.
 */
export function applyTyped(
  nodes: readonly BrowserNode[],
  snapshot: PageSnapshot | undefined,
): BrowserNode[] {
  const typed = snapshot && typedFromSnapshot(snapshot);
  const around = snapshot && typed && aroundTyped(snapshot, typed);
  const holds = (node: BrowserNode): boolean => {
    if (!typed || !around) return node.ignored && node.childIds.length === 0;
    if (node.target === undefined || !around.has(node.target)) return false;
    // A field that the tree reads says itself what it holds, and may hold the crewmate's own text.
    return node.ignored || !typed.has(node.target);
  };
  const inTree = new Set(nodes.map((node) => node.target));
  const inside = childrenInSnapshot(snapshot);
  const partsOf = (element: number): number[] =>
    inTree.has(element) ? [element] : (inside.get(element) ?? []).flatMap(partsOf);
  const unread = (element: number): boolean => !inTree.has(element) && typed?.size !== 0;
  const named = (element: number): number[] =>
    unread(element) ? [element, ...partsOf(element)] : partsOf(element);
  return nodes.map((node) => ({
    ...node,
    ...(node.namedBy ? { namedBy: node.namedBy.flatMap(named) } : {}),
    ...(holds(node) ? { typedInside: true } : {}),
  }));
}

function childrenInSnapshot(snapshot: PageSnapshot | undefined): Map<number, number[]> {
  const inside = new Map<number, number[]>();
  for (const { nodes } of snapshot?.documents ?? []) {
    const ids = nodes?.backendNodeId ?? [];
    ids.forEach((id, at) => {
      const parent = ids[nodes?.parentIndex?.[at] ?? -1];
      if (parent === undefined) return;
      const beside = inside.get(parent);
      if (beside) beside.push(id);
      else inside.set(parent, [id]);
    });
  }
  return inside;
}

/** The elements that have typed text inside them, and those that hold it. */
function aroundTyped(snapshot: PageSnapshot, typed: ReadonlySet<number>): Set<number> {
  const around = new Set<number>();
  for (const { nodes } of snapshot.documents ?? []) {
    const ids = nodes?.backendNodeId ?? [];
    ids.forEach((id, held) => {
      if (!typed.has(id)) return;
      for (let at = held; at >= 0; at = nodes?.parentIndex?.[at] ?? -1) {
        const holder = ids[at];
        if (holder === undefined || around.has(holder)) return;
        around.add(holder);
      }
    });
  }
  return around;
}

/**
 * The machine-readable time and title tooltip of each element that has
 * one, from a page snapshot. A `time` or `relative-time` element's
 * `datetime`, and any element's `title`.
 */
export function marksFromSnapshot(snapshot: PageSnapshot): Map<number, PageMark> {
  const marks = new Map<number, PageMark>();
  const strings = snapshot.strings ?? [];
  for (const document of snapshot.documents ?? []) {
    const nodes = document.nodes;
    if (!nodes) continue;
    const ids = nodes.backendNodeId ?? [];
    const attributes = nodes.attributes ?? [];
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      if (id === undefined) continue;
      const pairs = attributes[index] ?? [];
      let datetime: string | undefined;
      let title: string | undefined;
      for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
        const key = textAt(strings, pairs[pair]).toLowerCase();
        const value = textAt(strings, pairs[pair + 1]).trim();
        if (!value) continue;
        if (key === "datetime") datetime = value;
        else if (key === "title") title = value;
      }
      if (!datetime && !title) continue;
      const held = marks.get(id);
      marks.set(id, {
        ...(datetime || held?.datetime ? { datetime: datetime ?? held?.datetime } : {}),
        ...(title || held?.title ? { title: title ?? held?.title } : {}),
      });
    }
  }
  return spreadToDescendants(snapshot, marks);
}

/**
 * A time or a title often sits on an element the accessibility tree does
 * not name, while the text inside it does. Copy each mark onto that
 * element's descendants, so the line the crewmate reads carries it.
 */
function spreadToDescendants(
  snapshot: PageSnapshot,
  marks: Map<number, PageMark>,
): Map<number, PageMark> {
  if (marks.size === 0) return marks;
  const spread = new Map(marks);
  for (const document of snapshot.documents ?? []) {
    const nodes = document.nodes;
    if (!nodes) continue;
    const ids = nodes.backendNodeId ?? [];
    const parents = nodes.parentIndex ?? [];
    const children = new Map<number, number[]>();
    for (let index = 0; index < ids.length; index += 1) {
      const parent = parents[index];
      if (parent === undefined || parent < 0) continue;
      const list = children.get(parent) ?? [];
      list.push(index);
      children.set(parent, list);
    }
    const visit = (index: number, mark: PageMark): void => {
      const id = ids[index];
      if (id !== undefined) {
        const held = spread.get(id);
        spread.set(id, {
          ...(mark.datetime || held?.datetime ? { datetime: held?.datetime ?? mark.datetime } : {}),
          ...(mark.title || held?.title ? { title: held?.title ?? mark.title } : {}),
        });
      }
      for (const child of children.get(index) ?? []) visit(child, mark);
    };
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      if (id === undefined) continue;
      const mark = marks.get(id);
      if (mark) visit(index, mark);
    }
  }
  return spread;
}

/**
 * A whole-page picture's size. The page's own width leaves out the
 * scrollbar, so a picture of the check's page is at least as wide as the
 * window it was read in, and never taller than `maxHeight`.
 */
export function fullPageClip(viewport: PageSize, content: PageSize, maxHeight: number): PageSize {
  return {
    width: Math.max(1, viewport.width, Math.ceil(Math.min(content.width, viewport.width * 2))),
    height: Math.max(1, Math.ceil(Math.min(content.height, maxHeight))),
  };
}

/**
 * An error the page logs that says nothing about the page the crewmate
 * opened: a signed-out site asking for its own navigation payload and
 * getting nothing. A real error on that page is still said.
 */
export function isPageNoise(text: string): boolean {
  return text.includes("/_global-navigation/payloads.json") && /\b404\b|Not Found/i.test(text);
}
