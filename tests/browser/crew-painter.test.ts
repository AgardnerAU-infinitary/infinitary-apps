import { expect, test } from "vitest";
import {
  type CrewColors,
  drawCrewmate,
  drawGalaxyDust,
  drawPacket,
} from "../../src/renderer/src/character/crew/crewmate";
import {
  type CrewmateFrame,
  CrewOrbit,
  DEFAULT_ORBIT,
  type OrbitFrame,
} from "../../src/renderer/src/character/crew/orbit";
import {
  createSim,
  drawFrame,
  resolvePointerSetup,
} from "../../src/renderer/src/character/firstmatePainter";
import type { MachineSnapshot } from "../../src/renderer/src/character/machine";
import * as before from "./legacyCrewPainter";

/**
 * INA-167's pace-and-batch part: the crew's painter now batches its wires,
 * nodes and dust and stamps its glows from sprites, and it must paint what
 * the painter before it did. Both painters draw the same frames of a real
 * ~75-crew fleet on one galaxy into real canvases (./legacyCrewPainter.ts is
 * the painter as it stood). The captain's bar: 99.5% of the frame's pixels
 * agree within 4/255, and a frame takes fewer drawing calls. A one-path stroke or
 * fill blends where its shapes overlap once, where one call each blended
 * twice, so the pixels where wires cross or dust overlaps differ by design;
 * a floor on the pixels either painter inked keeps the whole-frame figure
 * from hiding a painter that is wrong where it paints.
 */

const colors: CrewColors = {
  accent: [127, 220, 255],
  hot: [255, 162, 87],
  quiet: [148, 156, 168],
  bg: [5, 7, 13],
  boost: 1,
};
const BG = colors.bg as [number, number, number];
const CREW = 75;
const SIZE = { width: 1100, height: 860 };
const TIERS = ["low", "medium", "high", "premium"] as const;

/** The fleet's frames at a stage time, with the states a real fleet shows spread over it. */
function fleet(until: number): { frames: OrbitFrame[]; times: number[] } {
  const model = new CrewOrbit(0, { ...DEFAULT_ORBIT }, () => 0.37, "adaptive");
  for (let i = 0; i < CREW; i++) {
    model.spawn(`c${i}`, i % 3 === 0 ? "idle" : "working", 0, true, TIERS[i % TIERS.length]);
  }
  model.settleBootRoster(0);
  const frames: OrbitFrame[] = [];
  const times: number[] = [];
  for (let t = 0; t <= until; t += 16) {
    const frame = model.update(t);
    if (t >= until - 16 * 7 && (t - (until - 16 * 7)) % 16 === 0) {
      frames.push(frame);
      times.push(t);
    }
  }
  return { frames, times };
}

/** A frame whose crewmates wear every look the painter has: flicker, beacon, wait, fixed star. */
function dressed(frame: OrbitFrame): CrewmateFrame[] {
  return frame.crew.map((c, i) => ({
    ...c,
    ...(i % 23 === 0 ? { flicker: 1.2 } : {}),
    ...(i % 11 === 0 ? { captain: 1, captainBreath: 0.7 } : {}),
    ...(i % 13 === 0 ? { wait: 1, job: i % 2, waitArc: 2 } : {}),
    ...(i % 17 === 0 ? { star: 1, twinkle: 0.4 } : {}),
  }));
}

type Painter = {
  drawCrewmate: typeof drawCrewmate;
  drawGalaxyDust: typeof drawGalaxyDust;
  drawPacket: typeof drawPacket;
};
const live: Painter = {
  drawCrewmate: (ctx, cm, cx, cy, colors, now) => drawCrewmate(ctx, cm, cx, cy, colors, now, true),
  drawGalaxyDust,
  drawPacket,
};
const was: Painter = before;

function canvas() {
  const c = document.createElement("canvas");
  c.width = SIZE.width;
  c.height = SIZE.height;
  const ctx = c.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  return { c, ctx };
}

function paint(
  p: Painter,
  ctx: CanvasRenderingContext2D,
  frame: OrbitFrame,
  crew: CrewmateFrame[],
  now: number,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = `rgb(${BG.join(",")})`;
  ctx.fillRect(0, 0, SIZE.width, SIZE.height);
  const cx = SIZE.width / 2;
  const cy = SIZE.height / 2;
  if (frame.galaxy) p.drawGalaxyDust(ctx, frame.galaxy.dust, cx, cy, colors);
  for (const cm of crew) p.drawCrewmate(ctx, cm, cx, cy, colors, now);
  for (const packet of frame.packets) p.drawPacket(ctx, packet, cx, cy, colors);
}

/** The calls that make the canvas rasterize or build a gradient: what a path's building does not cost. */
const DRAWS = new Set([
  "stroke",
  "fill",
  "drawImage",
  "createRadialGradient",
  "createLinearGradient",
]);

/** Counts every call the painter makes on a context. */
function counted(ctx: CanvasRenderingContext2D) {
  const calls = { n: 0, draws: 0, by: {} as Record<string, number> };
  const proxy = new Proxy(ctx, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.n++;
        calls.by[String(key)] = (calls.by[String(key)] ?? 0) + 1;
        if (DRAWS.has(String(key))) calls.draws++;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
    set(target, key, value) {
      calls.n++;
      return Reflect.set(target, key, value);
    },
  });
  return { ctx: proxy, calls };
}

test("the batched painter paints the fleet's frames as the painter before it did, for fewer calls", async () => {
  const { frames, times } = fleet(6000);
  expect(frames[0]?.galaxy?.dust.length, "the fleet draws one galaxy").toBeGreaterThan(300);
  expect(frames[0]?.crew.length).toBe(CREW);

  // Section: pixels. Every pixel either painter changed from the background.
  const a = canvas();
  const b = canvas();
  let all = 0;
  let allAgreeing = 0;
  let touched = 0;
  let agreeing = 0;
  let worst = 0;
  for (const [i, frame] of frames.entries()) {
    const crew = dressed(frame);
    const now = times[i] as number;
    paint(was, a.ctx, frame, crew, now);
    paint(live, b.ctx, frame, crew, now);
    const x = a.ctx.getImageData(0, 0, SIZE.width, SIZE.height).data;
    const y = b.ctx.getImageData(0, 0, SIZE.width, SIZE.height).data;
    for (let p = 0; p < x.length; p += 4) {
      const inkX = x[p] !== BG[0] || x[p + 1] !== BG[1] || x[p + 2] !== BG[2];
      const inkY = y[p] !== BG[0] || y[p + 1] !== BG[1] || y[p + 2] !== BG[2];
      all++;
      if (!inkX && !inkY) {
        allAgreeing++;
        continue;
      }
      touched++;
      const diff = Math.max(
        Math.abs((x[p] as number) - (y[p] as number)),
        Math.abs((x[p + 1] as number) - (y[p + 1] as number)),
        Math.abs((x[p + 2] as number) - (y[p + 2] as number)),
      );
      worst = Math.max(worst, diff);
      if (diff <= 4) {
        agreeing++;
        allAgreeing++;
      }
    }
  }
  expect(touched, "the frames paint real ink").toBeGreaterThan(20_000);
  console.info(
    `painter agreement: ${((allAgreeing / all) * 100).toFixed(3)}% of ${all} pixels, ${((agreeing / touched) * 100).toFixed(3)}% of the ${touched} inked, within 4/255 (worst ${worst}/255)`,
  );
  expect(allAgreeing / all).toBeGreaterThanOrEqual(0.995);
  expect(agreeing / touched).toBeGreaterThanOrEqual(0.97);

  // Section: calls. The same frame, counted on each painter.
  const frame = frames[3] as OrbitFrame;
  const crew = dressed(frame);
  const callsBefore = counted(a.ctx);
  paint(was, callsBefore.ctx, frame, crew, times[3] as number);
  const callsAfter = counted(b.ctx);
  paint(live, callsAfter.ctx, frame, crew, times[3] as number);
  console.info(
    `canvas calls in one frame: ${callsBefore.calls.n} before (${callsBefore.calls.draws} stroke, fill and gradient), ${callsAfter.calls.n} after (${callsAfter.calls.draws}); ${JSON.stringify(callsBefore.calls.by)} -> ${JSON.stringify(callsAfter.calls.by)}`,
  );
  expect(callsAfter.calls.draws).toBeLessThan(callsBefore.calls.draws * 0.25);
  expect(callsAfter.calls.n).toBeLessThan(callsBefore.calls.n * 0.8);

  // Section: time, reported and not graded: a duration moves with the machine's load,
  // so the calls above are what this test holds and the quiet performance proof grades the time.
  // Interleaved so a busy moment lands on both; each frame's
  // cost includes the raster, forced by reading one pixel back.
  const cost = (p: Painter, target: ReturnType<typeof canvas>, i: number) => {
    const start = performance.now();
    paint(p, target.ctx, frame, crew, (times[3] as number) + i * 16);
    target.ctx.getImageData(0, 0, 1, 1);
    return performance.now() - start;
  };
  for (let i = 0; i < 20; i++) {
    cost(was, a, i);
    cost(live, b, i);
  }
  const old: number[] = [];
  const now: number[] = [];
  for (let i = 0; i < 120; i++) {
    old.push(cost(was, a, i));
    now.push(cost(live, b, i));
  }
  const median = (xs: number[]) =>
    [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)] as number;
  console.info(
    `per-frame cost: ${median(old).toFixed(2)} ms before, ${median(now).toFixed(2)} ms after`,
  );
});

test("a crewmate drawn without the batched mode is painted exactly as before, as the phones' card stage draws it", () => {
  const { frames, times } = fleet(6000);
  const a = canvas();
  const b = canvas();
  const frame = frames[3] as OrbitFrame;
  const crew = dressed(frame);
  const stock: Painter = {
    drawCrewmate: (ctx, cm, cx, cy, colors, now) => drawCrewmate(ctx, cm, cx, cy, colors, now),
    drawGalaxyDust,
    drawPacket,
  };
  paint(was, a.ctx, { ...frame, galaxy: undefined, packets: [] }, crew, times[3] as number);
  paint(stock, b.ctx, { ...frame, galaxy: undefined, packets: [] }, crew, times[3] as number);
  const x = a.ctx.getImageData(0, 0, SIZE.width, SIZE.height).data;
  const y = b.ctx.getImageData(0, 0, SIZE.width, SIZE.height).data;
  let differing = 0;
  for (let p = 0; p < x.length; p++) if (x[p] !== y[p]) differing++;
  expect(differing).toBe(0);
});

// INA-167: no phone change. The card stage makes its first mate with createSim
// as it always did and draws it across any gap at most 50 ms; the desktop's
// paced loop sets the sim's step cap to a scheduled gap (pacedStepSeconds in
// motion.ts), so only it keeps its speed across a skipped refresh. The
// crystal's ease advances by the step, so how far it moved over a 56 ms gap
// shows which cap was used.
test("a first mate takes at most 50 ms of a gap unless the paced loop sets its cap to a scheduled one", () => {
  const snap: MachineSnapshot = {
    state: "working",
    busy: true,
    phase: 0,
    emoteT: 0,
    variant: null,
    clip: "none",
    blendT: 1,
    crystalActive: true,
    folding: false,
  };
  const crystalAfter = (gap: number, cap?: number) => {
    const canvas = document.createElement("canvas");
    const sim = createSim(100, canvas, 0, 0);
    if (cap) sim.maxStep = cap;
    sim.last = 0;
    sim.lastReal = 0;
    drawFrame(sim, canvas, gap, gap, snap, 0, 0, resolvePointerSetup(false));
    return sim.crystal;
  };
  expect(crystalAfter(56)).toBeCloseTo(crystalAfter(50), 12);
  expect(crystalAfter(2000)).toBeCloseTo(crystalAfter(50), 12);
  expect(crystalAfter(56, 0.056)).toBeGreaterThan(crystalAfter(50) + 0.005);
});

// The eyes step in real time, so their cap is their own (`sim.eyeMaxStep`): a
// cap given to the stage's motion must not stretch them, nor theirs the stage's.
test("a first mate's eyes take their own step cap and its stage motion takes the other", () => {
  const snap: MachineSnapshot = {
    state: "working",
    busy: true,
    phase: 0,
    emoteT: 0,
    variant: null,
    clip: "none",
    blendT: 1,
    crystalActive: true,
    folding: false,
  };
  const run = (stage: number, eyes: number) => {
    const canvas = document.createElement("canvas");
    const sim = createSim(100, canvas, 0, 0);
    sim.maxStep = stage;
    sim.eyeMaxStep = eyes;
    sim.last = 0;
    sim.lastReal = 0;
    let eyeDt = 0;
    const update = sim.pointer.update.bind(sim.pointer);
    sim.pointer.update = (dt: number) => {
      eyeDt = dt;
      return update(dt);
    };
    drawFrame(sim, canvas, 300, 300, snap, 0, 0, resolvePointerSetup(false));
    return { eyeDt, crystal: sim.crystal };
  };
  expect(run(0.2, 0.05).eyeDt).toBeCloseTo(0.05, 12);
  expect(run(0.05, 0.2).eyeDt).toBeCloseTo(0.2, 12);
  expect(run(0.2, 0.05).crystal).toBeGreaterThan(run(0.05, 0.2).crystal + 0.005);
});
