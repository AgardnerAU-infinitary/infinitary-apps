// i18n-exempt: served to the agent that wrote the card, stays English
import { LABEL_FIT_DELIMITER, LABEL_FIT_END } from "@shared/labelFit";
import { ElementType, parseDocument } from "htmlparser2";
import { GLYPH_ADVANCES } from "./cardGlyphWidths.generated";
import { declaredSize } from "./cardLint";

/**
 * Send-time label fit (docs/card-authoring.md, "Type"): SVG text never wraps,
 * so a label longer than the box it starts in is drawn past that box's edge.
 * This measures each SVG text with the card font's own advances and names the
 * labels that cross, or come near, their box. It reads typed geometry only -
 * a rect's edges, a text's anchor, size and words - and never what a label
 * means. Its words are facts for the emit_card answer; no card is refused.
 */

/** Units of room a label keeps to its box's edge; a label closer than this is flagged.
 * Chromium at default text rendering rounds each glyph advance to whole units. On the
 * headless fixtures measured (labels of 10 to 30 glyphs at 12.5 px, drawn at 750 px) its
 * words ran up to 10 units wider than the estimate, the most on the 30-glyph control. The
 * margin sits above that observed gap. It is not a guarantee for other widths or glyph counts. */
export const LABEL_EDGE_ROOM = 16;
/** Advance of a character outside U+0020..U+007E, in ems; those are rare in a figure. */
const OTHER_ADVANCE = 0.6;
/** The frame's `--text-sm`, the size SVG text draws at when nothing declares one. */
const FRAME_SVG_SIZE = 12.5;

type Node = {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

type Box = { left: number; right: number; top: number; bottom: number };
type Style = {
  size: number;
  weight: number;
  anchor: "start" | "middle" | "end";
};
type Run = { text: string; size: number; weight: number };
type Label = {
  text: string;
  x: number;
  y: number;
  /** The outer edges of the run's glyphs, from the anchor point, before the anchor's shift. */
  lo: number;
  hi: number;
  /** The run's pen advance, which its anchor shifts by. */
  end: number;
  anchor: Style["anchor"];
  /** Where the box holding the label is looked up: the chunk's anchor point. */
  at: number;
};
type Spill = {
  text: string;
  room: number;
  edgeLeft: number;
  edgeRight: number;
  /** Whether each edge is the box that holds the label or the drawing's own edge. */
  leftBound: "box" | "drawing";
  rightBound: "box" | "drawing";
  side: "left" | "right";
};

function number(value: string | undefined, fallback = 0): number {
  const first = value
    ?.trim()
    .split(/[\s,]+/)[0]
    ?.replace(/px$/i, "");
  const parsed = first === undefined || first === "" ? Number.NaN : Number(first);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function declared(node: Node, name: string): string | undefined {
  const attrs = node.attribs ?? {};
  const style = attrs.style?.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i"))?.[1];
  return (style ?? attrs[name])?.trim();
}

function styleOf(node: Node, inherited: Style): Style {
  const size = declaredSize(node, inherited.size);
  const weight = declared(node, "font-weight");
  const anchor = declared(node, "text-anchor");
  return {
    size: Number.isFinite(size) ? size : inherited.size,
    weight:
      weight === "bold" ? 700 : weight && /^\d+$/.test(weight) ? Number(weight) : inherited.weight,
    anchor:
      anchor === "middle" || anchor === "end" || anchor === "start" ? anchor : inherited.anchor,
  };
}

/**
 * A rendered glyph. `shift` is the `dx` of the run it starts, which moves it
 * and every glyph after it along the line; a run with no glyphs moves nothing.
 */
type Glyph = { char: string; size: number; weight: number; shift?: number };

function glyphWidth(glyph: Glyph): number {
  const { char, size, weight } = glyph;
  const table = GLYPH_ADVANCES[weight >= 600 ? 600 : 400] ?? [];
  const at = char.codePointAt(0) ?? 0;
  return (at >= 32 && at <= 126 ? (table[at - 32] ?? OTHER_ADVANCE) : OTHER_ADVANCE) * size;
}

/**
 * The frame lays out SVG text with collapsed white space, trimmed at both ends.
 * A `dx` only ever sits on a visible glyph, so collapsing never moves one.
 */
function collapsed(glyphs: Glyph[]): Glyph[] {
  const out: Glyph[] = [];
  for (const glyph of glyphs) {
    if (/\s/.test(glyph.char)) {
      if (out.length === 0 || /\s/.test(out.at(-1)?.char ?? "")) continue;
      out.push({ ...glyph, char: " " });
    } else out.push(glyph);
  }
  while (/\s/.test(out.at(-1)?.char ?? "")) out.pop();
  return out;
}

/**
 * Whether a run draws any visible text, so a `dx` on it moves something. Only
 * the text and `tspan` children the glyph walker reads count: a `title` or
 * `desc` holds words the browser does not draw in the figure.
 */
function drawnIn(node: Node): boolean {
  if (node.type === ElementType.Text) return /\S/.test(node.data ?? "");
  if (node.type !== ElementType.Tag || node.name?.toLowerCase() !== "tspan") return false;
  return (node.children ?? []).some(drawnIn);
}

/**
 * The outer glyph edges of a run, from its pen start, and the pen's advance.
 * A negative `dx` can move a later glyph back over an earlier one, so the
 * edges are the extremes of all glyphs, not the pen end.
 */
function extentOf(glyphs: Glyph[]): { lo: number; hi: number; end: number } {
  let cursor = 0;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const glyph of glyphs) {
    cursor += glyph.shift ?? 0;
    lo = Math.min(lo, cursor);
    const width = glyphWidth(glyph);
    hi = Math.max(hi, cursor + width);
    cursor += width;
  }
  if (glyphs.length === 0) return { lo: 0, hi: 0, end: 0 };
  return { lo, hi, end: cursor };
}

/**
 * A text's lines. A `tspan` that names its own x starts a line there, one
 * that names y or a non-zero dy moves the line's baseline (a dy of zero keeps
 * its words on the line), and each line keeps the anchor of the element that
 * started it, as the browser lays it out.
 */
function labelsOf(node: Node, style: Style, at: { dx: number; dy: number }): Label[] {
  type Line = {
    x: number;
    y: number;
    anchor: Style["anchor"];
    glyphs: Glyph[];
    /** The line whose text chunk this one continues: a `dy` alone starts no new chunk. */
    head?: Line;
    /** The `dx` before a row that continues its chunk; the chunk places that row by its width. */
    gap?: number;
  };
  // A line's words and extent, measured once when the line is finished: a row that
  // ends is never added to again, so the same measure serves where the next row
  // starts and the label built below.
  const measured = new Map<Line, { text: string; lo: number; hi: number; end: number }>();
  const measure = (line: Line) => {
    let known = measured.get(line);
    if (!known) {
      const kept = collapsed(line.glyphs);
      known = { text: kept.map((glyph) => glyph.char).join(""), ...extentOf(kept) };
      measured.set(line, known);
    }
    return known;
  };
  /** Where the words of a line end, as an offset from the line's x. */
  const endOf = (line: Line): number => {
    const { end } = measure(line);
    return line.anchor === "middle" ? end / 2 : line.anchor === "end" ? 0 : end;
  };
  // A dx on a run with no x waits for the run's first visible glyph. `drawn`
  // counts those glyphs, so a run that drew none can give its dx back.
  let pending = 0;
  let drawn = 0;
  const attrs = node.attribs ?? {};
  const lines: Line[] = [
    {
      x: number(attrs.x) + number(attrs.dx) + at.dx,
      y: number(attrs.y) + number(attrs.dy) + at.dy,
      anchor: style.anchor,
      glyphs: [],
    },
  ];
  const add = (child: Node, inherited: Style): void => {
    if (child.type === ElementType.Text) {
      for (const char of child.data ?? "") {
        const glyph: Glyph = { char, size: inherited.size, weight: inherited.weight };
        if (/\s/.test(char)) {
          lines.at(-1)?.glyphs.push(glyph);
          continue;
        }
        if (pending !== 0) {
          glyph.shift = pending;
          pending = 0;
        }
        drawn++;
        lines.at(-1)?.glyphs.push(glyph);
      }
      return;
    }
    if (child.type !== ElementType.Tag || child.name?.toLowerCase() !== "tspan") return;
    const own = styleOf(child, inherited);
    const last = lines.at(-1);
    const rows =
      child.attribs?.y !== undefined ||
      (child.attribs?.dy !== undefined && number(child.attribs.dy) !== 0);
    // A run that draws no text moves nothing: it leaves the row, baseline, anchor
    // and x where they were, so the rows and x cases below only take it when it draws.
    const drawsText = drawnIn(child);
    const offset = number(child.attribs?.dx);
    const placed = drawsText ? offset : 0;
    const priorPending = pending;
    const drawnBefore = drawn;
    if (
      drawsText &&
      child.attribs?.x === undefined &&
      rows &&
      last &&
      last.glyphs.every((glyph) => /\s/.test(glyph.char))
    ) {
      // The first run names its own row and keeps the text's x: no earlier
      // words sit in the old row, so the line itself moves.
      last.x += placed;
      last.y =
        (child.attribs?.y !== undefined ? number(child.attribs.y) + at.dy : last.y) +
        number(child.attribs?.dy);
      last.anchor = own.anchor;
    } else if (drawsText && child.attribs?.x === undefined && rows && last) {
      // Words already sit in the old row, so this run starts a new row where
      // they end, anchored as the run says.
      const head = child.attribs?.y === undefined ? (last.head ?? last) : undefined;
      lines.push({
        head,
        x: last.x + endOf(last) + placed,
        y:
          (child.attribs?.y !== undefined ? number(child.attribs.y) + at.dy : last.y) +
          number(child.attribs?.dy),
        anchor: own.anchor,
        glyphs: [],
        gap: head ? placed : undefined,
      });
    } else if (child.attribs?.x === undefined && child.attribs?.dx !== undefined) {
      // A dx alone moves the words after it along the same line.
      pending += offset;
    }
    if (drawsText && child.attribs?.x !== undefined) {
      const y = child.attribs.y !== undefined ? number(child.attribs.y) + at.dy : (last?.y ?? 0);
      lines.push({
        x: number(child.attribs.x) + placed + at.dx,
        y: y + number(child.attribs.dy),
        anchor: own.anchor,
        glyphs: [],
      });
    }
    for (const grandchild of child.children ?? []) add(grandchild, own);
    // A run that drew nothing gives back its own dx, so it moves no later sibling.
    if (drawn === drawnBefore) pending = priorPending;
  };
  for (const child of node.children ?? []) add(child, style);
  const rows = lines.map((line) => ({ line, ...measure(line) }));
  // A chunk anchors as one: its rows share the horizontal anchor, so the
  // whole chunk's width, not each row's, decides where each row starts.
  const labels: Label[] = [];
  for (let from = 0; from < rows.length; ) {
    const head = (rows[from] as (typeof rows)[number]).line;
    let to = from + 1;
    while (to < rows.length && rows[to]?.line.head === head) to++;
    const chunk = rows.slice(from, to);
    const total = chunk.reduce((sum, row) => sum + row.end + (row.line.gap ?? 0), 0);
    const shift = head.anchor === "middle" ? total / 2 : head.anchor === "end" ? total : 0;
    let before = 0;
    for (const row of chunk) {
      before += row.line.gap ?? 0;
      if (row.text !== "") {
        const start = head.x - shift + before;
        labels.push(
          chunk.length === 1
            ? {
                text: row.text,
                x: head.x,
                at: head.x,
                y: row.line.y,
                lo: row.lo,
                hi: row.hi,
                end: row.end,
                anchor: head.anchor,
              }
            : {
                text: row.text,
                // Centred on its own pen span, so the left clearance is checked too.
                x: start + row.end / 2,
                // The first row's box is the chunk's anchor point; a later row sits where it starts.
                at: row.line === head ? head.x : start,
                y: row.line.y,
                lo: row.lo,
                hi: row.hi,
                end: row.end,
                anchor: "middle" as const,
              },
        );
      }
      before += row.end;
    }
    from = to;
  }
  return labels;
}

/** A translate-only transform moves what it holds; any other is not measured. */
function moved(node: Node, at: { dx: number; dy: number }): { dx: number; dy: number } | undefined {
  const transform = node.attribs?.transform?.trim();
  if (!transform) return at;
  const match = /^translate\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)$/.exec(transform);
  if (!match) return undefined;
  return { dx: at.dx + Number(match[1]), dy: at.dy + Number(match[2] ?? 0) };
}

function spillsOf(svg: Node): Spill[] {
  const viewBox = (svg.attribs?.viewBox ?? svg.attribs?.viewbox)
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (viewBox?.length !== 4 || !viewBox.every(Number.isFinite) || (viewBox[2] ?? 0) <= 0) return [];
  const drawing: Box = {
    left: viewBox[0] ?? 0,
    right: (viewBox[0] ?? 0) + (viewBox[2] ?? 0),
    top: viewBox[1] ?? 0,
    bottom: (viewBox[1] ?? 0) + (viewBox[3] ?? 0),
  };
  const boxes: Box[] = [];
  const labels: Label[] = [];
  const walk = (node: Node, style: Style, at: { dx: number; dy: number }): void => {
    if (node.type !== ElementType.Tag) return;
    const name = node.name?.toLowerCase() ?? "";
    if (
      ["script", "style", "foreignobject", "svg", "defs", "symbol", "clippath", "mask"].includes(
        name,
      )
    )
      return;
    const place = moved(node, at);
    if (!place) return;
    const own = styleOf(node, style);
    if (name === "rect") {
      const width = number(node.attribs?.width);
      const height = number(node.attribs?.height);
      if (width > 0 && height > 0) {
        const left = number(node.attribs?.x) + place.dx;
        const top = number(node.attribs?.y) + place.dy;
        boxes.push({ left, right: left + width, top, bottom: top + height });
      }
      return;
    }
    if (name === "text") {
      labels.push(...labelsOf(node, own, place));
      return;
    }
    for (const child of node.children ?? []) walk(child, own, place);
  };
  // The frame's own SVG type size (docs/card-authoring.md, "Type"), unless the root says otherwise.
  // The frame's `svg` rule outranks a font-size attribute on the root, so only its inline style moves the
  // size; the root's other presentation attributes, an anchor or a weight, still reach its text.
  const { "font-size": _overridden, ...rootAttribs } = svg.attribs ?? {};
  const root = styleOf(
    { type: ElementType.Tag, attribs: rootAttribs },
    { size: FRAME_SVG_SIZE, weight: 400, anchor: "start" },
  );
  for (const child of svg.children ?? []) walk(child, root, { dx: 0, dy: 0 });

  const spills: Spill[] = [];
  for (const label of labels) {
    const holding = boxes
      .filter(
        (box) =>
          box.left <= label.at &&
          label.at <= box.right &&
          box.top <= label.y &&
          label.y <= box.bottom,
      )
      .sort(
        (a, b) => (a.right - a.left) * (a.bottom - a.top) - (b.right - b.left) * (b.bottom - b.top),
      );
    const edge = holding[0] ?? drawing;
    const shift =
      label.anchor === "middle" ? label.end / 2 : label.anchor === "end" ? label.end : 0;
    const left = label.x - shift + label.lo;
    const right = label.x - shift + label.hi;
    const rightRoom = edge.right - right;
    // A start-anchored run that no negative dx moves left of its anchor can only cross the drawing's
    // left edge, not the box it starts in, which a left-aligned label sits close to by design.
    const startsAtAnchor = label.anchor === "start" && label.lo >= 0;
    const crossesDrawing = startsAtAnchor && left < drawing.left;
    const leftRoom = startsAtAnchor
      ? crossesDrawing
        ? left - drawing.left
        : Number.POSITIVE_INFINITY
      : left - edge.left;
    if (Math.min(rightRoom, leftRoom) < LABEL_EDGE_ROOM) {
      const side = rightRoom <= leftRoom ? "right" : "left";
      spills.push({
        text: label.text,
        room: Math.min(rightRoom, leftRoom),
        edgeLeft: crossesDrawing ? drawing.left : edge.left,
        edgeRight: edge.right,
        leftBound: holding.length > 0 && !crossesDrawing ? "box" : "drawing",
        rightBound: holding.length > 0 ? "box" : "drawing",
        side,
      });
    }
  }
  return spills;
}

/** Every figure label whose measured words reach, or come within `LABEL_EDGE_ROOM` units of, its box's edge. */
export function figureLabelSpills(body: string): Spill[] {
  const found: Spill[] = [];
  const walk = (node: Node): void => {
    if (node.type !== ElementType.Tag) return;
    if (node.name?.toLowerCase() === "svg") {
      found.push(...spillsOf(node));
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const node of parseDocument(body).children as Node[]) walk(node);
  return found;
}

function spillWords(spill: Spill): string {
  const units = Math.abs(Math.round(spill.room));
  const right = spill.side === "right";
  const edge = Math.round(right ? spill.edgeRight : spill.edgeLeft);
  const quoted = spill.text.length > 48 ? `${spill.text.slice(0, 47)}...` : spill.text;
  const from = right ? "ends" : "starts";
  // i18n-exempt: served to the agent, stays English
  const where =
    boundOf(spill) === "drawing"
      ? `the drawing's ${right ? "right" : "left"} edge (${edge})`
      : `its box's ${right ? "right" : "left"} edge (${edge})`;
  // i18n-exempt: served to the agent, stays English
  return spill.room < 0
    ? `"${quoted}" ${from} an estimated ${units} units past ${where}`
    : `"${quoted}" ${from} an estimated ${units} units inside ${where}`;
}

/**
 * What the emit_card answer adds when a card's figure labels do not fit, or
 * nothing. A fact, never a refusal.
 */
export function figureLabelFacts(body: string): string {
  const spills = figureLabelSpills(body);
  if (spills.length === 0) return "";
  const listed = spills.map(spillWords).join("; ");
  const past = spills.filter((spill) => spill.room < 0).length;
  // A box repair fits only a label measured against its box; a label measured against the drawing's edge
  // needs the label moved inside, so each repair is scoped to the labels it fixes.
  // i18n-exempt: served to the agent, stays English
  const fixes = [
    ...(spills.some((spill) => boundOf(spill) === "box")
      ? [
          "Shorten the label, widen the box, or draw the box as HTML, whose words wrap and whose height grows",
        ]
      : []),
    ...(spills.some((spill) => boundOf(spill) === "drawing")
      ? ["move a label that reaches the drawing's edge inside it"]
      : []),
  ];
  return `${LABEL_FIT_DELIMITER} SVG text does not wrap. Estimated with the default typeface's widths (Space Grotesk), not the font the label draws in: ${past} of ${spills.length} flagged label${spills.length === 1 ? "" : "s"} ${past === 1 ? "runs" : "run"} past its edge; the rest sit within ${LABEL_EDGE_ROOM} units of an edge, where the width of the card can tip them over: ${listed}. ${fixes.join("; and ")}, ${LABEL_FIT_END}`;
}

/** The edge a spill is measured from on its own side: its holding box, or the drawing's edge. */
function boundOf(spill: Spill): "box" | "drawing" {
  return spill.side === "left" ? spill.leftBound : spill.rightBound;
}
