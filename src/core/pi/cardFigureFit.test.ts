import { describe, expect, it, vi } from "vitest";
import { figureLabelFacts, figureLabelSpills } from "./cardFigureFit";
import { GLYPH_ADVANCES } from "./cardGlyphWidths.generated";
import { createEmitCardTool } from "./cardTool";
import { piToolOf } from "./toolSpec";

// The captain's report (a card whose step labels ran past their boxes) is
// rebuilt with made-up houseplant steps in the same geometry: 160-unit boxes
// in a 750-unit drawing, labels 12 units in, 13 and 12.5 unit type. Each
// expected end below was read from Chromium drawing that card in the app's
// own frame at 750 px (the browser-layer reproduction): units past the edge
// of the box the label starts in.
const STEPS: [string, string[]][] = [
  ["1  Water the plant", ["The day before you start"]],
  ["2  Loosen the roots (if root-bound)", ["Tease them apart by hand"]],
  ["3  Choose the new pot", ["Two to five cm wider"]],
  ["4  Add fresh soil", ["Peat-free mix (any brand)"]],
  ["5  Check the depth", []],
  ["6  Trim old roots (optional)", ["Cut only dead roots", "Healthy roots stay"]],
  ["7  Settle the plant", ["Press the soil down", "Water until it drains"]],
  ["8  Watch for a week", ["Keep out of direct sun", "Then feed monthly"]],
];

function stepsBody(steps = STEPS): string {
  const parts = steps
    .map(([head, lines], i) => {
      const x = 10 + (i % 4) * 190;
      const y = i < 4 ? 10 : 120;
      const h = i < 4 ? 70 : 90;
      const tx = x + 12;
      const rect = `<rect x="${x}" y="${y}" width="160" height="${h}" rx="8" fill="none"/>`;
      const title = `<text x="${tx}" y="${y + 26}" font-size="13">${head}</text>`;
      const rest = lines
        .map((line, n) => `<text x="${tx}" y="${y + 48 + n * 20}" font-size="12.5">${line}</text>`)
        .join("");
      return rect + title + rest;
    })
    .join("\n");
  return `<p>Repot the plant in eight steps.</p><figure aria-label="Eight steps"><svg viewBox="0 0 750 230" width="100%">${parts}</svg></figure>`;
}

describe("figureLabelSpills", () => {
  it("flags a label 8 to 16 units inside its box, where Chromium's rounding can tip it past the edge", () => {
    // Ten "n" from x=10 end at 86.6, 14.4 units inside a 101-unit box: inside the 16-unit margin,
    // outside the old 8-unit one. A 200-unit box leaves 113.4 units and is silent.
    const at = (width: number) =>
      `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="${width}" height="60"/><text x="10" y="30">${"n".repeat(10)}</text></svg>`;
    const [spill] = figureLabelSpills(at(101));
    expect(spill?.room).toBeCloseTo(14.4, 0);
    expect(figureLabelSpills(at(200))).toEqual([]);
  });

  it("names the labels that run past their boxes, or sit within the margin of one, with how far", () => {
    const spills = figureLabelSpills(stepsBody());
    expect(spills.map((spill) => spill.text)).toEqual([
      "The day before you start",
      "2 Loosen the roots (if root-bound)",
      "Tease them apart by hand",
      "3 Choose the new pot",
      "Peat-free mix (any brand)",
      "6 Trim old roots (optional)",
      "Keep out of direct sun",
    ]);
    // Chromium: +7, +69, +13, +11, +15 units past the edge at 750 px; the
    // width table agrees within 3 units. The two labels added by the margin
    // sit inside their boxes in Chromium and are not checked here.
    const chromium: Record<string, number> = {
      "The day before you start": 7,
      "2 Loosen the roots (if root-bound)": 69,
      "Tease them apart by hand": 13,
      "Peat-free mix (any brand)": 11,
      "6 Trim old roots (optional)": 15,
    };
    for (const spill of spills) {
      const units = chromium[spill.text];
      if (units !== undefined)
        expect(Math.abs(Math.round(-spill.room) - units)).toBeLessThanOrEqual(3);
    }
  });

  it("names nothing when every label sits well inside its box", () => {
    const short = STEPS.map(([, lines]): [string, string[]] => [
      "1  Water",
      lines.map((line) => line.slice(0, 12)),
    ]);
    expect(figureLabelSpills(stepsBody(short))).toEqual([]);
  });

  it("measures a label against the drawing's edge when no box holds it, and a centred one on both sides", () => {
    const body = `<svg viewBox="0 0 400 60"><text x="390" y="20">Past the drawing edge</text><text x="30" y="50" text-anchor="middle">A centred label that runs off the left</text></svg>`;
    expect(figureLabelSpills(body).map((spill) => [spill.text, spill.side])).toEqual([
      ["Past the drawing edge", "right"],
      ["A centred label that runs off the left", "left"],
    ]);
  });

  it("reports the tighter edge of a centred label when both ends are within the margin", () => {
    // 25 letters "n" are 191.6 units wide. Centred at 98 in a box from 0 to 200,
    // the label runs 2.2 units from the left edge and 6.2 from the right.
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="200" height="60"/><text x="98" y="30" text-anchor="middle">${"n".repeat(25)}</text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.side).toBe("left");
    expect(spill?.room).toBeCloseTo(2.2, 0);
  });

  it("draws unsized text at the frame's 12.5 px, and sizes from the root, ems and a style", () => {
    // 18 letters "n" (0.613 em each, 11.03 em) from x=10 end at 147.9 drawn at 12.5 px
    // and at 142.4 at 12 px; the box edge at 160 leaves 12.1 units or 17.6.
    const text = "n".repeat(18);
    const at = (attrs: string, svgAttrs = ""): number | undefined =>
      figureLabelSpills(
        `<svg viewBox="0 0 750 60" ${svgAttrs}><rect x="0" y="0" width="160" height="60"/><text x="10" y="30" ${attrs}>${text}</text></svg>`,
      )[0]?.room;
    expect(at("")).toBeCloseTo(12.1, 0);
    expect(at('font-size="12"')).toBeUndefined();
    expect(at("", 'style="font-size: 16px"')).toBeLessThan(0);
    expect(at('style="font-size: 1.5em"')).toBeLessThan(0);
    expect(at('font-size="16"')).toBeLessThan(0);
  });

  it("splits a label at a tspan that names its own x, as the browser lays it out", () => {
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="200" height="60"/><text x="10" y="20" font-size="12.5">Short<tspan x="10" y="40">A second line that is far too long for this box</tspan></text></svg>`;
    expect(figureLabelSpills(body).map((spill) => spill.text)).toEqual([
      "A second line that is far too long for this box",
    ]);
  });

  it("trims a positioned tspan's indentation before measuring it", () => {
    // Ten letters "n" from x=100 end at 176.6 in a box to 194: 17.4 units of room, just outside the
    // 16-unit margin. The frame collapses the five spaces of indentation to one (3.2 units), so
    // counting that one space would leave 14.2, inside the margin.
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="194" height="60"/><text x="10" y="20">Fits<tspan x="100" dy="20">     ${"n".repeat(10)}</tspan></text></svg>`;
    expect(figureLabelSpills(body)).toEqual([]);
    // Ten "n" from x=100 end at 176.6, so a 186-unit box leaves 9.4 units; a counted space would leave 6.2.
    const narrow = body.replace('width="194"', 'width="186"');
    expect(figureLabelSpills(narrow).map((spill) => spill.room)[0]).toBeCloseTo(9.4, 1);
  });

  it("measures a first tspan that names its own row against the box in that row", () => {
    // The label (about 140 units wide) fits the wide box in the first row but not the 100-unit box below.
    const body = `<svg viewBox="0 0 400 130"><rect x="0" y="0" width="300" height="50"/><rect x="0" y="60" width="100" height="50"/><text x="10" y="30">\n      <tspan y="90">A label of moderate length</tspan>\n    </text></svg>`;
    expect(figureLabelSpills(body).map((spill) => [spill.text, spill.edgeRight])).toEqual([
      ["A label of moderate length", 100],
    ]);
    const moved = body.replace('y="90"', 'dy="60"');
    expect(figureLabelSpills(moved).map((spill) => spill.edgeRight)).toEqual([100]);
  });

  it("measures a tspan that names only a new row after words from where those words end", () => {
    // "Step one" fits the wide box above; the run below starts where it ends and passes the 100-unit box.
    const body = `<svg viewBox="0 0 400 130"><rect x="0" y="0" width="300" height="50"/><rect x="0" y="60" width="100" height="50"/><text x="20" y="30">Step one<tspan dy="60">A label of moderate length</tspan></text></svg>`;
    const spills = figureLabelSpills(body);
    expect(spills.map((spill) => [spill.text, spill.edgeRight])).toEqual([
      ["A label of moderate length", 100],
    ]);
    expect(
      figureLabelSpills(body.replace('dy="60"', 'y="90"')).map((spill) => spill.edgeRight),
    ).toEqual([100]);
  });

  it("starts a row-moving tspan where the words before it end, not at the text's x", () => {
    // Ten "n" at 12.5px are 76.6 units. Started at x=20 they would end at 96.6, 33.4 units inside the
    // 130-unit box, so only a run that continues after "Step one" (ending near 148) is flagged.
    const run = "n".repeat(10);
    const body = (move: string) =>
      `<svg viewBox="0 0 400 130"><rect x="0" y="0" width="300" height="50"/><rect x="0" y="60" width="130" height="50"/><text x="20" y="30">Step one<tspan ${move}>${run}</tspan></text></svg>`;
    expect(figureLabelSpills(body('y="90"')).map((spill) => spill.text)).toEqual([run]);
    expect(figureLabelSpills(body('dy="60"')).map((spill) => spill.text)).toEqual([run]);
  });

  it("anchors a dy-only row with the words before it as one chunk, so a long row pushes the first row's left edge out", () => {
    // Centred at 200, "Step one" plus thirty "n" (about 255 units) starts near 72: past the left edge (130)
    // of the first row's box. Centring each row on its own would keep "Step one" inside it.
    const body = `<svg viewBox="0 0 400 130"><rect x="130" y="0" width="170" height="50"/><rect x="0" y="60" width="400" height="50"/><text x="200" y="30" text-anchor="middle">Step one<tspan dy="60">${"n".repeat(30)}</tspan></text></svg>`;
    expect(figureLabelSpills(body).map((spill) => [spill.text, spill.side])).toEqual([
      ["Step one", "left"],
    ]);
  });

  it("looks up the box of a dy-only row at the place the row starts", () => {
    // Start-anchored at x=20, "Step one" is followed by thirty "n" on the row below. The row starts
    // after "Step one", past the 40-unit box under x=20 and inside the wide box beside it.
    const body = `<svg viewBox="0 0 400 130"><rect x="0" y="0" width="300" height="50"/><rect x="0" y="60" width="40" height="50"/><rect x="40" y="60" width="360" height="50"/><text x="20" y="30">Step one<tspan dy="60">${"n".repeat(30)}</tspan></text></svg>`;
    expect(figureLabelSpills(body)).toEqual([]);
  });

  it("carries a tspan's dx into the place its words are measured when the dx moves a row", () => {
    // Ten "n" at 12.5px are 76.6 units. Moved by a dx of 20 from x=10 they end at 106.6, 0.4 units
    // inside the 107-unit box, within the margin; without the dx they end at 86.6, 20.4 units inside
    // it and are silent.
    const row = (dx: number) =>
      `<svg viewBox="0 0 400 130"><rect x="0" y="0" width="107" height="130"/><text x="10" y="30"><tspan dy="60" dx="${dx}">${"n".repeat(10)}</tspan></text></svg>`;
    expect(figureLabelSpills(row(0))).toEqual([]);
    expect(figureLabelSpills(row(20)).map((spill) => spill.text)).toEqual(["n".repeat(10)]);
  });

  it("carries a tspan's dx into the place its words are measured when the dx stays on the line", () => {
    // Ten "n" from x=10 end at 86.6, then a dx of 40 moves the second run's ten "n" to end at 203.2,
    // past a 200-unit box. Without the dx the twenty "n" end at 163.2, 36.8 units inside it.
    const line = (dx: number) =>
      `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="200" height="60"/><text x="10" y="30">${"n".repeat(10)}<tspan dx="${dx}">${"n".repeat(10)}</tspan></text></svg>`;
    expect(figureLabelSpills(line(0))).toEqual([]);
    expect(figureLabelSpills(line(40)).map((spill) => spill.text)).toEqual(["n".repeat(20)]);
  });

  it("measures a run that a negative dx doubles back over its earlier glyphs by their outer edge", () => {
    // Twenty "n" from x=10 reach 163.2, 13.2 units past a 150-unit box. A dx of -100 moves the
    // next ten "n" back to end at 139.8, inside it, but the earlier glyphs still reach 163.2.
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="150" height="60"/><text x="10" y="30">${"n".repeat(20)}<tspan dx="-100">${"n".repeat(10)}</tspan></text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.side).toBe("right");
    expect(spill?.room).toBeCloseTo(-13.2, 0);
  });

  it("measures a run that a negative dx moves past the left edge, which a start anchor does not hide", () => {
    // Two "n" from x=30 reach 15.3 units in. A dx of -40 moves the next ten "n" back to start at
    // 5.3, 14.7 units past the box's left edge at 20.
    const body = `<svg viewBox="0 0 400 60"><rect x="20" y="0" width="180" height="60"/><text x="30" y="30">${"n".repeat(2)}<tspan dx="-40">${"n".repeat(10)}</tspan></text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.side).toBe("left");
    expect(spill?.room).toBeCloseTo(-14.7, 0);
  });

  it("does not turn a dx of zero on a run after a space into a second space", () => {
    // Twenty "n", a space and ten "n" end at 243.0, 19.0 units inside a 262-unit box: silent. The
    // frame collapses the two spaces where a dx of zero starts the next run with one, so that run's
    // space must not count as a second one; a second space would take the label inside the margin.
    const plain = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="262" height="60"/><text x="10" y="30">${"n".repeat(20)} ${"n".repeat(10)}</text></svg>`;
    const withZero = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="262" height="60"/><text x="10" y="30">${"n".repeat(20)} <tspan dx="0"> ${"n".repeat(10)}</tspan></text></svg>`;
    expect(figureLabelSpills(plain)).toEqual([]);
    expect(figureLabelSpills(withZero)).toEqual([]);
  });

  it("applies a dx on a run whose first glyph is nested once, and not again to the plain text after it", () => {
    // Ten "n", one more "n" and ten "n" from x=10 end at 190.9 with the 20-unit dx on the middle
    // "n", 4.1 units inside a 195-unit box. The nested run must place its "n" the same way, and
    // the text after it must not move a second time.
    const n = "n".repeat(10);
    const flat = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="195" height="60"/><text x="10" y="30">${n}<tspan dx="20">n${n}</tspan></text></svg>`;
    const nested = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="195" height="60"/><text x="10" y="30">${n}<tspan dx="20"><tspan font-weight="400">n</tspan>${n}</tspan></text></svg>`;
    expect(figureLabelSpills(flat)[0]?.room).toBeCloseTo(4.1, 0);
    expect(figureLabelSpills(nested)[0]?.room).toBeCloseTo(4.1, 0);
  });

  it("keeps a tspan with a dy of zero on its line, so its words measure as one label", () => {
    // Thirty "n" from x=10 in a 150-unit box end at 10 + 30 × the "n" advance, read from the glyph table
    // (not the estimator); the zero-dy tspan of ten must not split them into two rows.
    const advance = (GLYPH_ADVANCES[400] ?? [])["n".charCodeAt(0) - 32] ?? 0;
    const zeroDy = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="150" height="60"/><text x="10" y="30">${"n".repeat(20)}<tspan dy="0">${"n".repeat(10)}</tspan></text></svg>`;
    const spills = figureLabelSpills(zeroDy);
    expect(spills.map((spill) => spill.text)).toEqual(["n".repeat(30)]);
    expect(spills[0]?.side).toBe("right");
    expect(spills[0]?.room).toBeCloseTo(150 - (10 + 30 * advance * 12.5), 1);
  });

  it("reads a rect's pixel width as its number, so the box it names is measured", () => {
    // Twenty "n" from x=10 end at 163.2, past a 150px box by 13.2 units.
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="150px" height="60px"/><text x="10" y="30">${"n".repeat(20)}</text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.room).toBeCloseTo(-13.2, 0);
  });

  it("names the drawing's edge as the one a start-anchored label crosses, not the box it starts in", () => {
    // A box starts at -20 and the drawing at 0; the label starts at -5, so it is 5 units past the drawing's edge.
    const body = `<svg viewBox="0 0 400 60"><rect x="-20" y="0" width="180" height="60"/><text x="-5" y="30">${"n".repeat(2)}</text></svg>`;
    const facts = figureLabelFacts(body);
    expect(facts).toContain("starts an estimated 5 units past the drawing's left edge (0)");
    // A box cannot fix a label that starts left of the drawing, so the advice names the drawing's edge only.
    expect(facts).toContain("move a label that reaches the drawing's edge inside it");
    expect(facts).not.toContain("widen the box");
  });

  it("warns when a start-anchored label crosses the drawing's left edge", () => {
    // A start at x=-5 with two "n" begins 5 units left of the drawing's edge at 0.
    const body = `<svg viewBox="0 0 400 60"><text x="-5" y="30">${"n".repeat(2)}</text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.side).toBe("left");
    expect(spill?.room).toBeCloseTo(-5, 0);
  });

  it("reads an explicit pixel length on a text's x as its number", () => {
    // Twenty "n" from x=10px end at 163.2, 13.2 units past a 150-unit box; read as 0 they would end at 153.2.
    const body = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="150" height="60"/><text x="10px" y="30">${"n".repeat(20)}</text></svg>`;
    const [spill] = figureLabelSpills(body);
    expect(spill?.room).toBeCloseTo(-13.2, 0);
  });

  it("does not move a row for a dx on a positioned run that draws nothing", () => {
    // The row below starts where the words above end, 96.6 units from x=0 (ten "n" from x=20). Five "n"
    // there end at 134.9, 35 units inside the 170-unit box at y 60. Each empty run below would move that row
    // into a box it does not sit in, so each must leave the row where it is. The boxes: a narrow
    // box at x 200 holds the explicit x; a narrow box at x 80 below y 120 holds the nonzero dy.
    const boxes = `<rect x="0" y="0" width="200" height="50"/><rect x="0" y="60" width="170" height="50"/><rect x="200" y="60" width="40" height="50"/><rect x="80" y="120" width="20" height="50"/>`;
    const row = (empty: string) =>
      `<svg viewBox="0 0 400 180">${boxes}<text x="20" y="30">${"n".repeat(10)}${empty}<tspan dy="60">${"n".repeat(5)}</tspan></text></svg>`;
    expect(figureLabelSpills(row(""))).toEqual([]);
    for (const empty of [
      '<tspan dy="0" dx="30"></tspan>',
      '<tspan dy="60"></tspan>',
      '<tspan x="200"></tspan>',
      '<tspan dx="30"> </tspan>',
      '<tspan dy="60"><title>Tooltip words that draw nothing</title></tspan>',
    ])
      expect(figureLabelSpills(row(empty))).toEqual([]);
  });

  it("does not let an empty run's dx move the words after it", () => {
    // Thirty "n" from x=10 end at 239.8. An empty run with a dx of 30 before ten more "n" must not
    // move those ten, so the label ends at 239.8 in both, 30.2 units inside a 270-unit box.
    const plain = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="270" height="60"/><text x="10" y="30">${"n".repeat(20)}${"n".repeat(10)}</text></svg>`;
    const withEmpty = `<svg viewBox="0 0 400 60"><rect x="0" y="0" width="270" height="60"/><text x="10" y="30">${"n".repeat(20)}<tspan dx="30"></tspan>${"n".repeat(10)}</text></svg>`;
    expect(figureLabelSpills(plain)).toEqual([]);
    expect(figureLabelSpills(withEmpty)).toEqual([]);
  });

  it("takes the root's size from an inline style, not from a presentation attribute the frame overrides", () => {
    const at = (svgAttrs: string): number | undefined =>
      figureLabelSpills(
        `<svg viewBox="0 0 750 60" ${svgAttrs}><rect x="0" y="0" width="154" height="60"/><text x="10" y="30">${"n".repeat(18)}</text></svg>`,
      )[0]?.room;
    expect(at('font-size="32"')).toBeCloseTo(6.1, 0);
    expect(at('style="font-size: 32px"')).toBeLessThan(0);
  });

  it("keeps a root's text-anchor, which the frame does not override", () => {
    // 25 letters "n" (191.6 units) centred at 98 in a box from 0 to 200: 2.2 units from the left edge.
    const body = `<svg viewBox="0 0 400 60" text-anchor="middle"><rect x="0" y="0" width="200" height="60"/><text x="98" y="30">${"n".repeat(25)}</text></svg>`;
    expect(figureLabelSpills(body)[0]?.side).toBe("left");
  });
});

type Tool = {
  execute: (
    id: string,
    params: Record<string, unknown>,
  ) => Promise<{ content: { text: string }[] }>;
};

async function sendThroughTool(
  body: string,
  onCard: () => string | { shown: string; line: string; bodyShown: boolean },
): Promise<string> {
  const tool = piToolOf(createEmitCardTool(onCard)) as unknown as Tool;
  const result = await tool.execute("t1", { title: "Repotting steps", body });
  return result.content[0]?.text ?? "";
}

describe("emit_card answer", () => {
  it("names every spilling label and every repair after the card is shown", async () => {
    const onCard = vi.fn(() => "card-fm-1-abc");
    const text = await sendThroughTool(stepsBody(), onCard);
    expect(text.startsWith("Card shown: Repotting steps (card-fm-1-abc)\n\nLabel fit:")).toBe(true);
    for (const label of [
      "The day before you start",
      "2 Loosen the roots (if root-bound)",
      "Tease them apart by hand",
      "Peat-free mix (any brand)",
      "6 Trim old roots (optional)",
    ])
      expect(text).toContain(`"${label}"`);
    // Chromium drew the long title 69 units past its box.
    const long = /"2 Loosen the roots \(if root-bound\)" ends an estimated (\d+) units past/.exec(
      text,
    );
    expect(Math.abs(Number(long?.[1]) - 69)).toBeLessThanOrEqual(3);
    // The distances are estimates from the default typeface's widths, not the label's own font.
    expect(text).toContain("Estimated with the default typeface's widths (Space Grotesk)");
    for (const repair of ["Shorten the label", "widen the box", "draw the box as HTML"])
      expect(text).toContain(repair);
    expect(onCard).toHaveBeenCalledTimes(1);
  });

  it("names the drawing's right edge, not a box, for a label near it with no box around it", () => {
    // Ten "n" from x=390 end at 466.6, 66.6 units past the drawing's right edge at 400, and no rect holds them.
    const body = `<svg viewBox="0 0 400 60"><text x="390" y="30">${"n".repeat(10)}</text></svg>`;
    const facts = figureLabelFacts(body);
    expect(facts).toContain("ends an estimated 67 units past the drawing's right edge (400)");
    expect(facts).toContain("move a label that reaches the drawing's edge inside it");
    expect(facts).not.toContain("widen the box");
  });

  it("names all seven spilling labels, with none dropped, after a blank line", async () => {
    const labels = Array.from(
      { length: 7 },
      (_, i) =>
        `<text x="${10 + i * 4}" y="${20 + i * 20}">A label far too long for its small box ${i}</text>`,
    ).join("");
    const body = `<svg viewBox="0 0 400 200"><rect x="0" y="0" width="100" height="200"/>${labels}</svg>`;
    const text = await sendThroughTool(body, () => "card-fm-1-abc");
    expect(text.split("\n\nLabel fit:")[0]).toBe("Card shown: Repotting steps (card-fm-1-abc)");
    for (let i = 0; i < 7; i++)
      expect(text).toContain(`"A label far too long for its small box ${i}"`);
    expect(text).toContain("7 of 7 flagged labels run past its edge");
  });

  it("adds nothing for a card whose labels fit, or that has no figure", async () => {
    const short = STEPS.map(([, lines]): [string, string[]] => [
      "1  Water",
      lines.map((line) => line.slice(0, 12)),
    ]);
    expect(await sendThroughTool(stepsBody(short), () => "card-fm-1-abc")).toBe(
      "Card shown: Repotting steps (card-fm-1-abc)",
    );
    expect(await sendThroughTool("<p>No drawing here.</p>", () => "card-fm-1-abc")).toBe(
      "Card shown: Repotting steps (card-fm-1-abc)",
    );
  });

  it("adds the facts when a first mate's revision with a line did show the body", async () => {
    const text = await sendThroughTool(stepsBody(), () => ({
      shown: "card-fm-1-abc",
      line: "Your line is message 4.",
      bodyShown: true,
    }));
    expect(text).toContain("(card-fm-1-abc). Your line is message 4.\n\nLabel fit:");
  });

  it("adds nothing when the host answers with a thread line, which is not this body shown", async () => {
    const text = await sendThroughTool(stepsBody(), () => ({
      shown: "card-fm-1-abc",
      line: "Your reply was written on the card.",
      bodyShown: false,
    }));
    expect(text).toBe(
      "Card shown: Repotting steps (card-fm-1-abc). Your reply was written on the card.",
    );
  });
});
