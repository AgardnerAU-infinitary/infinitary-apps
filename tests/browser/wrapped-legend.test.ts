import type { UsageWrapped, UsageWrappedModel } from "@shared/usageWrapped";
import { WRAPPED_COLORS, type WrappedColors } from "@shared/wrappedPicture";
import { beforeAll, expect, test } from "vitest";
import "../../src/renderer/src/design/styles.css";
import { drawWrapped } from "../../src/renderer/src/settings/wrappedDraw";
import { inLanguage } from "../../src/shared/i18n/current";
import { formatNumber } from "../../src/shared/i18n/format";
import * as m from "../../src/shared/i18n/messages.generated";

/**
 * Tiles names every part of its Models bar (docs/usage.md, "Wrapped"). The
 * bug: a person's picture drew 37% of the bar in gray with no name, since the
 * legend stopped after two lines and dropped Others, its last part.
 *
 * Drawn by the real painter on a real canvas in the app's own typefaces,
 * reading what the canvas was told to draw.
 */

function model(name: string, share: number): UsageWrappedModel {
  return { provider: null, providerName: null, model: name, name, share };
}

/** The reported picture's four named models and shares; the 37% behind them is several models. */
const REPORTED = [
  model("Claude Opus 5.5", 19),
  model("GPT-6.2 Sol", 15),
  model("GPT-6.1 Terra", 15),
  model("GPT-6 Luna", 14),
  model("Claude Sonnet 5", 13),
  model("GPT-5.5", 12),
  model("Claude Fable 5", 12),
];

/** Model ids as a custom provider lists them, too long for two of them to share a full-size line. */
const LONG_IDS = [
  model("meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8", 30),
  model("deepseek-ai/DeepSeek-R1-Distill-Llama-70B", 25),
  model("nvidia/Llama-3.1-Nemotron-Ultra-253B-v1", 20),
  model("Qwen/Qwen3-235B-A22B-Thinking-2507", 15),
  model("mistralai/Mistral-Small-3.2-24B-Instruct-2506", 10),
];

/** A month whose first day finished the most, so a day bar stands at its tallest under the legend. */
const DAYS = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-11-${String(i + 1).padStart(2, "0")}`,
  finished: 30 - i,
}));

beforeAll(async () => {
  await Promise.all(
    ['500 30px "JetBrains Mono"', '600 52px "Space Grotesk"'].map((face) =>
      document.fonts.load(face),
    ),
  );
});

type Box = { color: string; x: number; y: number; w: number; h: number };
type Words = { words: string; left: number; right: number; bottom: number };

/** Draws Tiles and answers the bar's parts, the legend's squares and words, and where the day bars start. */
function drawLegend(models: UsageWrappedModel[], lang: string, colors: WrappedColors) {
  const read: UsageWrapped = {
    query: { period: "30d" },
    since: 0,
    at: Date.parse("2026-11-30T12:00:00"),
    firstDay: "2026-11-01",
    lastDay: "2026-11-30",
    models,
    days: DAYS,
  };
  const canvas = document.createElement("canvas");
  const c = canvas.getContext("2d");
  if (!c) throw new Error("No 2D canvas");
  const parts: Box[] = [];
  const boxes: Box[] = [];
  const words: Words[] = [];
  const { fillRect, roundRect, fillText } = c;
  c.fillRect = (x, y, w, h) => {
    // The ground is a gradient over the whole picture; only the bar's parts are plain rectangles.
    if (typeof c.fillStyle === "string") parts.push({ color: c.fillStyle, x, y, w, h });
    fillRect.call(c, x, y, w, h);
  };
  c.roundRect = (x: number, y: number, w: number, h: number, radii?: number) => {
    boxes.push({ color: String(c.fillStyle), x, y, w, h });
    roundRect.call(c, x, y, w, h, radii);
  };
  c.fillText = (text, x, y) => {
    const ink = c.measureText(text);
    words.push({
      words: text,
      left: x - ink.actualBoundingBoxLeft,
      right: x + ink.actualBoundingBoxRight,
      bottom: y + ink.actualBoundingBoxDescent,
    });
    fillText.call(c, text, x, y);
  };
  inLanguage(lang, () =>
    drawWrapped(canvas, {
      look: "tiles",
      colors,
      read,
      figures: [],
      name: "",
      fonts: { ui: '"Space Grotesk", sans-serif', mono: '"JetBrains Mono", monospace' },
      lang,
    }),
  );
  const last = parts.at(-1);
  if (!last) throw new Error("Tiles drew no Models bar");
  const underBar = last.y + last.h;
  // The day bars are the last boxes drawn, one a day; the legend's squares are the ones before them.
  const dayBars = boxes.slice(-DAYS.length);
  const squares = boxes.slice(0, -DAYS.length).filter((box) => box.y > underBar);
  const daysTop = Math.min(...dayBars.map((bar) => bar.y));
  const legend = words.filter((line) => line.bottom > underBar && line.bottom < daysTop + 40);
  return { parts, squares, legend, daysTop };
}

test.each([
  ["the reported picture's models", REPORTED, [19, 15, 15, 14, 37]],
  ["models with long ids", LONG_IDS, [30, 25, 20, 15, 10]],
] as const)(
  "Tiles names every part of the bar for %s, in every language and color set",
  (_, models, shares) => {
    const read: Record<string, unknown> = {};
    const expected: typeof read = {};
    for (const lang of m.CATALOG_LANGUAGES)
      for (const colors of WRAPPED_COLORS) {
        const { parts, squares, legend, daysTop } = drawLegend([...models], lang, colors);
        const key = `${lang} ${colors}`;
        read[key] = {
          names: legend.map((line) => line.words),
          squares: squares.map((square) => square.color),
          underDays: legend.filter((line) => line.bottom >= daysTop).map((line) => line.words),
          // The picture's side margins are 60 px.
          outside: legend.filter((line) => line.left < 60 || line.right > 1020).map((l) => l.words),
        };
        expected[key] = {
          names: inLanguage(lang, () =>
            [...models.slice(0, 4).map((one) => one.name), m.wrappedOtherModels()].map((name, i) =>
              m.wrappedModelShare({
                name,
                share: formatNumber((shares[i] ?? 0) / 100, { style: "percent" }),
              }),
            ),
          ),
          squares: parts.map((part) => part.color),
          underDays: [],
          outside: [],
        };
      }
    expect(read).toEqual(expected);
  },
);
