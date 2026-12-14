import { BATCH_GATE } from "@shared/batchGate";
// The crewmate glyph in orbit: the design skill's Crewmate - a 3D wireframe
// tetrahedron, the simplest solid, deliberately one dimension below the 4D
// Firstmate - plus what orbit life adds: it unfolds from a point when it
// arrives and folds back when it leaves, a working crewmate carries a
// little light of its own and a filament tick walking its edges, an idle
// one goes dim and slow. Colors are the wire tokens the caller read.
//
// Working and idle read in motion and posture: working = fast double
// rotation, pulsing nodes, the tick, a halo, sitting ON the ring; idle =
// slow tumble, a slow bob, sitting a touch farther out. Color says the same
// thing, the Firstmate's own way (captain's board call): a working crewmate
// heats from ice cyan to ember (`--wire-hot`) as the rig does on its turn,
// an idle one stays a dim ice cyan. A crewmate whose working is a
// background wait is still working, banked (INF-676, the captain's
// direction A; INF-1777): idle strength and pace, no tick and no halo,
// inside a thin dashed cyan ring whose arc travels as the fact strip's
// running checks do; reduced motion holds the ring whole and still. The
// dashes keep it apart from the beacon's full ring. Its wires say where the
// wait is: ember for local work it left running, ice cyan for checks
// outside. A crewmate waiting on the captain (INF-1543,
// the captain's direction A, the beacon) wears the Tasks row's Waiting on
// you ring: a thin accent circle round its solid, under a soft halo, that
// breathes slowly - brightening, fading and swelling a touch - with no
// onset and no new hue; reduced motion holds it whole at mid light.
//
// The solid says how strong a model the crewmate runs on (captain's board
// verdict, 2026-09-23): a richer 3D solid for a stronger slot, every one
// inscribed in the same sphere and every one still simpler than the 4D
// Firstmate - tetrahedron (low), octahedron (medium), icosahedron (high),
// geodesic sphere (premium). A crewmate whose slot is unknown keeps the
// tetrahedron, claiming no more than the app knows; it paints exactly as a
// crewmate did before tiers existed.
//
// A fixed star (INF-3634, ./fixedStars.ts), a crewmate whose task is listed
// under Pinned, wears a glint under its solid: a soft glow and four thin
// tapered rays in its own light lifted toward white, the long ones up and
// down, twinkling slowly on its own beat; reduced motion holds it steady.

import type { Slot } from "@shared/modelSlots";
import { noise1, TAU } from "../face";
import { FLICKER_TUNING, filamentWaver } from "../flicker";
import { CONSTELLATION } from "./constellation";
import { FIXED_STARS } from "./fixedStars";
import type { DustMote } from "./largeFleet";
import type { CrewmateFrame, DependencyLink, PacketFrame, ProgramFrame } from "./orbit";

export type Rgb = [number, number, number];
export type CrewColors = {
  accent: Rgb;
  hot: Rgb;
  boost: number;
  quiet?: Rgb;
  /** The app background: a supernova's white light keeps its own ink on a light one (../supernova). */
  bg?: Rgb;
};

type Vec3 = readonly [number, number, number];
type Edge = readonly [number, number];

const S3 = 1 / Math.sqrt(3);
const VERTICES: ReadonlyArray<Vec3> = [
  [S3, S3, S3],
  [S3, -S3, -S3],
  [-S3, S3, -S3],
  [-S3, -S3, S3],
];
const EDGES: ReadonlyArray<Edge> = [
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
];
/**
 * A crewmate's wireframe. Denser solids draw finer so the ring stays calm:
 * `ink` scales edge alpha, line width and node radius. `nodes` is how many
 * of the leading vertices carry a node (all when absent).
 */
export type Solid = {
  v: ReadonlyArray<Vec3>;
  e: ReadonlyArray<Edge>;
  ink: readonly [alpha: number, line: number, node: number];
  nodes?: number;
};

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const onSphere = ([x, y, z]: Vec3): Vec3 => {
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
};
/** A convex solid's edges: every pair of vertices at the shortest distance. */
function edgesOf(v: ReadonlyArray<Vec3>): Edge[] {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < v.length; i++)
    for (let j = i + 1; j < v.length; j++) min = Math.min(min, dist(v[i] as Vec3, v[j] as Vec3));
  const out: Edge[] = [];
  for (let i = 0; i < v.length; i++)
    for (let j = i + 1; j < v.length; j++)
      if (dist(v[i] as Vec3, v[j] as Vec3) < min * 1.01) out.push([i, j]);
  return out;
}
const OCTA_V: Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const PHI = (1 + Math.sqrt(5)) / 2;
/** The icosahedron: the cyclic permutations of (0, ±1, ±φ), on the unit sphere. */
const ICOSA_V: Vec3[] = [-1, 1].flatMap((a) =>
  [-1, 1].flatMap((b) =>
    (
      [
        [0, a, b * PHI],
        [a, b * PHI, 0],
        [b * PHI, 0, a],
      ] as const
    ).map(onSphere),
  ),
);
const ICOSA_E = edgesOf(ICOSA_V);

/**
 * The gem's wires in the order a program's finished parts add them (the
 * captain's INF-5365 answer, "Build a gem round it"): the icosahedron's
 * edges, each next one closing the most faces with the wires before it, so
 * the gem grows as one piece rather than scattered strokes.
 */
export const GEM_WIRES: readonly Edge[] = (() => {
  const left = [...ICOSA_E];
  const wires: Edge[] = [];
  const has = (a: number, b: number) =>
    wires.some(([p, q]) => (p === a && q === b) || (p === b && q === a));
  while (left.length > 0) {
    let best = 0;
    let bestScore = -1;
    for (const [i, [a, b]] of left.entries()) {
      let score = 0;
      for (let c = 0; c < ICOSA_V.length; c++) if (has(a, c) && has(b, c)) score += 3;
      if (wires.some(([p, q]) => p === a || q === a || p === b || q === b)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    wires.push(...left.splice(best, 1));
  }
  return wires;
})();

/**
 * The geodesic sphere: the icosahedron with every face split into four and
 * the new corners pushed out to the sphere. Its first 12 vertices are the
 * icosahedron's own, and only those carry a node - a node on each of 42
 * corners at orbit size is noise, not structure.
 */
function geodesic(): Solid {
  const v: Vec3[] = [...ICOSA_V];
  const midpoints = new Map<string, number>();
  const mid = (p: number, q: number): number => {
    const key = `${Math.min(p, q)}:${Math.max(p, q)}`;
    const known = midpoints.get(key);
    if (known !== undefined) return known;
    const a = v[p] as Vec3;
    const b = v[q] as Vec3;
    v.push(onSphere([a[0] + b[0], a[1] + b[1], a[2] + b[2]]));
    midpoints.set(key, v.length - 1);
    return v.length - 1;
  };
  const adjacent = new Set(ICOSA_E.map(([p, q]) => `${p}:${q}`));
  const touches = (p: number, q: number) => adjacent.has(`${Math.min(p, q)}:${Math.max(p, q)}`);
  const edges = new Map<string, Edge>();
  const add = (p: number, q: number) => edges.set(`${Math.min(p, q)}:${Math.max(p, q)}`, [p, q]);
  for (let a = 0; a < 12; a++)
    for (let b = a + 1; b < 12; b++)
      for (let c = b + 1; c < 12; c++) {
        if (!touches(a, b) || !touches(b, c) || !touches(a, c)) continue;
        const ab = mid(a, b);
        const bc = mid(b, c);
        const ca = mid(c, a);
        for (const [p, q] of [
          [a, ab],
          [ab, b],
          [b, bc],
          [bc, c],
          [c, ca],
          [ca, a],
          [ab, bc],
          [bc, ca],
          [ca, ab],
        ] as const)
          add(p, q);
      }
  // The finest ink on the ring; its twelve nodes at four-fifths of the
  // icosahedron's own (0.66), so the corners still read through the mesh.
  return { v, e: [...edges.values()], ink: [0.62, 0.62, 0.66 * 0.8], nodes: 12 };
}

const TETRAHEDRON: Solid = { v: VERTICES, e: EDGES, ink: [1, 1, 1] };
/** Each slot's solid, all inscribed in the unit sphere. */
export const TIER_SOLIDS: Readonly<Record<Slot, Solid>> = {
  low: TETRAHEDRON,
  medium: { v: OCTA_V, e: edgesOf(OCTA_V), ink: [0.92, 0.95, 0.9] },
  high: { v: ICOSA_V, e: ICOSA_E, ink: [0.8, 0.82, 0.66] },
  premium: geodesic(),
};

/** The solid a crewmate is drawn as: its slot's, or the tetrahedron when the slot is unknown. */
export function solidFor(tier: Slot | undefined): Solid {
  return tier ? TIER_SOLIDS[tier] : TETRAHEDRON;
}

const WHITE_HOT: Rgb = [255, 244, 224];
/** The filament tick's cycle: one edge lights per period, for the first 30% of it. */
const TICK_PERIOD_MS = 900;
const TICK_ON = 0.3;

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const STYLE_CACHE_MAX = 4096;
const styles = new Map<number, string>();

/**
 * A color string as the canvas reads it. A frame asks for the same few
 * colors again and again, so a string whose alpha is a whole thousandth
 * (the constants, a wire's solid 1, a fully faded 0) is made once and kept by
 * its rounded channels; any other alpha is formatted as it is.
 */
function rgba(c: Rgb, alpha: number): string {
  const r = Math.round(c[0]);
  const g = Math.round(c[1]);
  const b = Math.round(c[2]);
  const clamped = Math.max(0, Math.min(1, alpha));
  const thousandths = Math.round(clamped * 1000);
  if (Math.abs(clamped * 1000 - thousandths) > 1e-9) return `rgba(${r},${g},${b},${clamped})`;
  const key = (((r & 255) * 256 + (g & 255)) * 256 + (b & 255)) * 1001 + thousandths;
  let style = styles.get(key);
  if (style === undefined) {
    if (styles.size >= STYLE_CACHE_MAX) styles.clear();
    style = `rgba(${r},${g},${b},${clamped})`;
    styles.set(key, style);
  }
  return style;
}

/** The sprite's side, px: a smooth ramp scales up from it without a visible step. */
const SPRITE_PX = 128;
/** A glow's color is kept to this many channel levels, so a heating crewmate shares sprites. */
const SPRITE_STEP = 4;
const SPRITE_CACHE_MAX = 256;
const sprites = new Map<number, CanvasImageSource | null>();

function spriteCanvas(): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(SPRITE_PX, SPRITE_PX);
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_PX;
  canvas.height = SPRITE_PX;
  return canvas;
}

/**
 * The glow's picture for a color: its radial ramp from the color at full
 * alpha at the centre to the same color at none at the rim, drawn once.
 * Null where no canvas can be made, and the glow falls back to its gradient.
 */
function glowSprite(c: Rgb): CanvasImageSource | null {
  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v / SPRITE_STEP) * SPRITE_STEP));
  const r = q(c[0]);
  const g = q(c[1]);
  const b = q(c[2]);
  const key = (r * 256 + g) * 256 + b;
  const known = sprites.get(key);
  if (known !== undefined) return known;
  if (sprites.size >= SPRITE_CACHE_MAX) sprites.clear();
  let sprite: CanvasImageSource | null = null;
  const canvas = spriteCanvas();
  const pen = canvas?.getContext("2d") as CanvasRenderingContext2D | null | undefined;
  if (canvas && pen) {
    const half = SPRITE_PX / 2;
    const ramp = pen.createRadialGradient(half, half, 0, half, half, half);
    ramp.addColorStop(0, `rgba(${r},${g},${b},1)`);
    ramp.addColorStop(1, `rgba(${r},${g},${b},0)`);
    pen.fillStyle = ramp;
    pen.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
    sprite = canvas;
  }
  sprites.set(key, sprite);
  return sprite;
}

/**
 * A soft round glow of `color`, strongest at its centre and gone at `radius`:
 * the sprite stamped at `alpha`, which paints what a gradient filled in a
 * circle would, without making a gradient each frame.
 */
function drawGlow(
  ctx: CanvasRenderingContext2D,
  color: Rgb,
  x: number,
  y: number,
  radius: number,
  alpha: number,
  stamped = true,
): void {
  const sprite = stamped && typeof ctx.drawImage === "function" ? glowSprite(color) : null;
  if (sprite) {
    // The stamp multiplies the alpha the caller holds, as a gradient fill did.
    const held = ctx.globalAlpha;
    ctx.globalAlpha = held * Math.max(0, Math.min(1, alpha));
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = held;
    return;
  }
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, rgba(color, alpha));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

/**
 * A crewmate's wire color and strength at a working blend (0 idle .. 1
 * working): the rig's heat ramp, ice cyan to ember, and an idle crewmate
 * receding by strength, never by a second hue (components/mate/Crewmate).
 * `wait` banks it for a background wait, and `job` is the share of that wait
 * that is local work, which keeps the ember; a wait on checks is ice cyan.
 */
export function crewmateLight(
  colors: CrewColors,
  work: number,
  wait = 0,
  captain = 0,
  job = 0,
): { color: Rgb; strength: number } {
  const w = Math.max(0, Math.min(1, work));
  const c = Math.max(0, Math.min(1, wait));
  const k = Math.max(0, Math.min(1, captain));
  const j = Math.max(0, Math.min(1, job));
  // A background wait banks it to idle strength, ember only for local work.
  const working = 0.55 + 0.45 * w;
  const banked = working + (WAIT_LIGHT.strength - working) * c;
  return {
    color: mix(colors.accent, colors.hot, Math.max(w, c * j)),
    strength: banked + (CAPTAIN_LIGHT.wire - banked) * k,
  };
}

/**
 * The banked wire strength, the wait ring around the solid as a share of the
 * glyph, its travelling arc's sweep, and how many dashes break the ring.
 */
export const WAIT_LIGHT = {
  strength: 0.6,
  ring: 0.8,
  arc: 1.1,
  dashes: 12,
  dashShare: 0.55,
} as const;

/**
 * The beacon, as the captain set it in INF-1543's preview: the ring as a
 * share of the glyph, its light breathing between `lo` and `hi` of the
 * accent, its swell, the halo's strength and reach, and the waiting
 * crewmate's wire strength.
 */
export const CAPTAIN_LIGHT = {
  ring: 0.9,
  lo: 0.25,
  hi: 0.85,
  swell: 0.06,
  halo: 0.12,
  haloReach: 1.3,
  wire: 0.55,
  line: 1.2,
} as const;

/**
 * The beacon (INF-1543): the Tasks row's Waiting on you ring round the
 * solid, under a soft halo, breathing; a settled frame holds it at mid light.
 */
function drawCaptainRing(
  ctx: CanvasRenderingContext2D,
  f: CrewmateFrame,
  px: number,
  py: number,
  colors: CrewColors,
  stamped: boolean,
): void {
  const k = (f.captain ?? 0) * f.alpha * f.unfold;
  if (k <= 0.01) return;
  const b = f.captainBreath ?? 0.5;
  const haloR = f.size * CAPTAIN_LIGHT.haloReach;
  const haloA = CAPTAIN_LIGHT.halo * (0.4 + 0.6 * b) * k;
  if (haloA > 0.005) drawGlow(ctx, colors.accent, px, py, haloR, haloA, stamped);
  const r = f.size * CAPTAIN_LIGHT.ring * (1 + CAPTAIN_LIGHT.swell * (b - 0.5));
  ctx.globalAlpha = 1;
  ctx.lineCap = "round";
  ctx.strokeStyle = rgba(
    colors.accent,
    (CAPTAIN_LIGHT.lo + (CAPTAIN_LIGHT.hi - CAPTAIN_LIGHT.lo) * b) * k * colors.boost,
  );
  ctx.lineWidth = CAPTAIN_LIGHT.line;
  ctx.beginPath();
  ctx.arc(px, py, r, 0, TAU);
  ctx.stroke();
}

/**
 * The wait ring (INF-676, INF-1777): the fact strip's running-checks mark
 * carried onto the stage, a faint dashed accent circle - never the beacon's
 * full one - with a brighter arc travelling round it, or the dashed circle
 * whole and still on a settled frame.
 */
function drawWaitRing(
  ctx: CanvasRenderingContext2D,
  f: CrewmateFrame,
  px: number,
  py: number,
  colors: CrewColors,
): void {
  const k = (f.wait ?? 0) * f.alpha * f.unfold;
  if (k <= 0.01) return;
  if (f.batch) {
    const half = (BATCH_GATE.arcDeg * Math.PI) / 360;
    const turn = f.batchTurn ?? 0;
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineWidth = BATCH_GATE.line;
    ctx.strokeStyle = rgba(colors.accent, BATCH_GATE.alpha * k * colors.boost);
    for (const center of [0, Math.PI]) {
      ctx.beginPath();
      ctx.arc(px, py, f.size * BATCH_GATE.ring, center - half + turn, center + half + turn);
      ctx.stroke();
    }
    return;
  }
  const r = f.size * WAIT_LIGHT.ring;
  const dash = (TAU * r) / WAIT_LIGHT.dashes;
  ctx.lineCap = "butt";
  ctx.globalAlpha = 1;
  ctx.strokeStyle = rgba(colors.accent, (f.waitArc === undefined ? 0.6 : 0.3) * k * colors.boost);
  ctx.lineWidth = 1;
  ctx.setLineDash([dash * WAIT_LIGHT.dashShare, dash * (1 - WAIT_LIGHT.dashShare)]);
  ctx.beginPath();
  ctx.arc(px, py, r, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  if (f.waitArc === undefined) return;
  ctx.lineCap = "round";
  ctx.strokeStyle = rgba(mix(colors.accent, WHITE_HOT, 0.2), 0.9 * k);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(px, py, r, f.waitArc, f.waitArc + WAIT_LIGHT.arc);
  ctx.stroke();
}

/** A fixed star's light: the crewmate's own, lifted toward white. */
function starColor(f: CrewmateFrame, colors: CrewColors): Rgb {
  return mix(
    crewmateLight(colors, f.work, f.wait, f.captain, f.job).color,
    WHITE_HOT,
    FIXED_STARS.lift,
  );
}

/**
 * The glint of a fixed star (INF-3634): a glow one glyph across and four
 * tapered rays, the long ones up and down, breathing with its twinkle.
 */
function drawGlint(
  ctx: CanvasRenderingContext2D,
  f: CrewmateFrame,
  px: number,
  py: number,
  colors: CrewColors,
  stamped: boolean,
): void {
  const on = (f.star ?? 0) * f.alpha * f.unfold;
  if (on <= 0.01) return;
  const tw = f.twinkle ?? 0;
  const color = starColor(f, colors);
  const a = on * (FIXED_STARS.light + FIXED_STARS.twinkleLight * tw) * colors.boost;
  const s = f.size;
  const long = FIXED_STARS.rays * s * (1 + FIXED_STARS.twinkleLength * tw);
  ctx.globalAlpha = 1;
  drawGlow(ctx, color, px, py, s, FIXED_STARS.glow * a, stamped);
  const w = FIXED_STARS.rayWidth;
  for (const [dx, dy, share] of [
    [0, -1, 1],
    [0, 1, 1],
    [-1, 0, FIXED_STARS.sideRay],
    [1, 0, FIXED_STARS.sideRay],
  ] as const) {
    const tx = px + dx * long * share;
    const ty = py + dy * long * share;
    const ray = ctx.createLinearGradient(px, py, tx, ty);
    ray.addColorStop(0, rgba(color, a));
    ray.addColorStop(0.4, rgba(color, a * 0.5));
    ray.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = ray;
    ctx.beginPath();
    ctx.moveTo(px - dy * w, py + dx * w);
    ctx.lineTo(tx, ty);
    ctx.lineTo(px + dy * w, py - dx * w);
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * The large fleet's star dust (./largeFleet.ts): faint motes along the
 * galaxy's arms, each its own mix of the accent and the quiet foreground,
 * under the crew on the far layer.
 */
export function drawGalaxyDust(
  ctx: CanvasRenderingContext2D,
  dust: readonly DustMote[],
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  const quiet = colors.quiet ?? colors.accent;
  // Motes of one tint and one alpha step are one fill: 520 motes make a few
  // dozen paths. A step is a thirtieth of alpha, a mote's faintness.
  for (const mote of dust) {
    if (mote.alpha <= 0.005) continue;
    const alpha = Math.round(Math.min(1, mote.alpha * colors.boost) * DUST_ALPHA_STEPS);
    const tint = Math.round(Math.max(0, Math.min(1, mote.tint)) * DUST_TINT_STEPS);
    // A mote fainter than half a step rounds to no ink at all.
    if (alpha === 0) continue;
    const key = tint * (DUST_ALPHA_STEPS + 1) + alpha;
    let group = dustGroups.get(key);
    if (!group) {
      group = [];
      dustGroups.set(key, group);
    }
    group.push(cx + mote.x, cy + mote.y, mote.size);
  }
  for (const [key, group] of dustGroups) {
    // A group kept from an earlier frame and empty now draws nothing.
    if (group.length === 0) continue;
    const alpha = key % (DUST_ALPHA_STEPS + 1);
    const tint = (key - alpha) / (DUST_ALPHA_STEPS + 1);
    ctx.fillStyle = rgba(
      mix(colors.accent, quiet, tint / DUST_TINT_STEPS),
      alpha / DUST_ALPHA_STEPS,
    );
    ctx.beginPath();
    for (let i = 0; i < group.length; i += 3) {
      const x = group[i] as number;
      const r = group[i + 2] as number;
      ctx.moveTo(x + r, group[i + 1] as number);
      ctx.arc(x, group[i + 1] as number, r, 0, TAU);
    }
    ctx.fill();
    group.length = 0;
  }
}

const DUST_ALPHA_STEPS = 32;
const DUST_TINT_STEPS = 4;
/** The motes of the frame being drawn, by tint and alpha step; each group is emptied as it is filled. */
const dustGroups = new Map<number, number[]>();

/**
 * The hairline between two fixed stars (INF-3634), in the later star's
 * light, leaving a gap round each solid.
 */
export function drawStarJoin(
  ctx: CanvasRenderingContext2D,
  from: CrewmateFrame,
  to: CrewmateFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const gap = from.size * FIXED_STARS.joinGap;
  if (length <= gap * 2) return;
  const k = Math.min(from.star ?? 0, to.star ?? 0) * Math.min(from.alpha, to.alpha);
  if (k <= 0.01) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = 1;
  ctx.strokeStyle = rgba(starColor(to, colors), FIXED_STARS.joinLight * k * colors.boost);
  ctx.beginPath();
  ctx.moveTo(cx + from.x + (dx / length) * gap, cy + from.y + (dy / length) * gap);
  ctx.lineTo(cx + to.x - (dx / length) * gap, cy + to.y - (dy / length) * gap);
  ctx.stroke();
  ctx.restore();
}

/** The light a spark or a packet carries: the Firstmate's accent lifted toward white. */
function sparkColor(colors: CrewColors): Rgb {
  return mix(colors.accent, WHITE_HOT, 0.4);
}

/**
 * The black hole's rush (./rush.ts): the arc a racing crewmate just swept,
 * in its own light lifted toward white, thinning and fading away from it.
 */
function drawStreak(
  ctx: CanvasRenderingContext2D,
  streak: ReadonlyArray<{ x: number; y: number }>,
  f: CrewmateFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  const color = mix(crewmateLight(colors, f.work, f.wait, f.captain, f.job).color, WHITE_HOT, 0.25);
  const segments = streak.length - 1;
  ctx.lineCap = "round";
  for (let i = 0; i < segments; i++) {
    const P = streak[i];
    const Q = streak[i + 1];
    if (!P || !Q) continue;
    const fade = 1 - i / segments;
    ctx.strokeStyle = rgba(color, 0.42 * fade * fade * f.alpha * f.unfold * colors.boost);
    ctx.lineWidth = Math.max(0.6, f.size * 0.2 * fade);
    ctx.beginPath();
    ctx.moveTo(cx + P.x, cy + P.y);
    ctx.lineTo(cx + Q.x, cy + Q.y);
    ctx.stroke();
  }
}

/** A wire's alpha: nearer wires read stronger, within a floor and a ceiling. */
function wireAlpha(
  P: readonly [number, number, number],
  Q: readonly [number, number, number],
  base: number,
  inkAlpha: number,
): number {
  return Math.max(0.35, Math.min(0.9, 0.4 + ((P[2] + Q[2]) / 2 - 0.85) * 0.9)) * base * inkAlpha;
}

/** A node's alpha, by its own depth. */
function nodeAlpha(P: readonly [number, number, number], base: number, inkAlpha: number): number {
  return Math.max(0.5, Math.min(1, 0.5 + (P[2] - 0.85) * 0.8)) * base * inkAlpha;
}

/** Alpha steps a batch of wires is grouped by: a wire drawn within half a step of its own. */
const WIRE_ALPHA_STEPS = 32;

/**
 * Line segments grouped by alpha, so a solid's wires draw as one stroke
 * for each alpha step instead of one each. Reused by every crewmate: it
 * holds coordinates only between `add` and `stroke`.
 */
class AlphaBatch {
  private readonly lines: number[][] = Array.from({ length: WIRE_ALPHA_STEPS + 1 }, () => []);
  private used: number[] = [];

  clear(): void {
    for (const step of this.used) (this.lines[step] as number[]).length = 0;
    this.used.length = 0;
  }

  add(alpha: number, x0: number, y0: number, x1: number, y1: number): void {
    const step = Math.round(Math.max(0, Math.min(1, alpha)) * WIRE_ALPHA_STEPS);
    const line = this.lines[step] as number[];
    if (line.length === 0) this.used.push(step);
    line.push(x0, y0, x1, y1);
  }

  stroke(ctx: CanvasRenderingContext2D): void {
    for (const step of this.used) {
      const line = this.lines[step] as number[];
      ctx.globalAlpha = step / WIRE_ALPHA_STEPS;
      ctx.beginPath();
      for (let i = 0; i < line.length; i += 4) {
        ctx.moveTo(line[i] as number, line[i + 1] as number);
        ctx.lineTo(line[i + 2] as number, line[i + 3] as number);
      }
      ctx.stroke();
    }
    this.clear();
  }
}
const wireBuckets = new AlphaBatch();

/**
 * Paint one crewmate at its frame position, relative to (cx, cy) - the
 * Firstmate's center on this canvas.
 */
export function drawCrewmate(
  ctx: CanvasRenderingContext2D,
  f: CrewmateFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
  now: number,
  /**
   * Draws wires, nodes and glows in few calls (the crew ring). Off, the
   * solid is drawn wire by wire with gradient glows, as the card stage draws it.
   */
  batched = false,
): void {
  const jitter = f.nudge > 0.001 ? f.nudge * 3 : 0;
  const px = cx + f.x + (jitter ? noise1((now / 1000) * 14 + f.seed) * jitter : 0);
  const py = cy + f.y + (jitter ? noise1((now / 1000) * 13 + f.seed * 1.7) * jitter : 0);
  const s = f.size;
  const R = s * 0.4;
  const bright = sparkColor(colors);

  if (f.streak && f.unfold > 0.01) drawStreak(ctx, f.streak, f, cx, cy, colors);

  // The travelling spark and its ghosts (spawn) or the fading ember (home).
  if (f.spark > 0.01) {
    for (let g = 0; g < f.trail.length; g++) {
      const ghost = f.trail[g];
      if (!ghost) continue;
      ctx.fillStyle = rgba(bright, (0.55 - g * 0.15) * f.spark * f.alpha);
      ctx.beginPath();
      ctx.arc(cx + ghost.x, cy + ghost.y, (2.2 - g * 0.4) * (s / 30), 0, TAU);
      ctx.fill();
    }
    const sr = 2.8 * f.spark * (s / 30) + 0.6;
    drawGlow(ctx, colors.accent, px, py, sr * 4, 0.35 * f.spark * f.alpha, batched);
    ctx.fillStyle = rgba(bright, 0.95 * f.spark * f.alpha);
    ctx.beginPath();
    ctx.arc(px, py, sr, 0, TAU);
    ctx.fill();
  }
  if (f.unfold <= 0.01) return;

  drawGlint(ctx, f, px, py, colors, batched);
  drawCaptainRing(ctx, f, px, py, colors, batched);
  drawWaitRing(ctx, f, px, py, colors);
  const work = f.work;
  const flick = f.flicker;
  const light = crewmateLight(colors, work, f.wait, f.captain, f.job);
  // A working crewmate carries a little light of its own, in its own heat;
  // a completed request's flicker is a filament on the wires, so only a
  // whisper of it spills here (../flicker `glowSpill`).
  const spill = flick * FLICKER_TUNING.glowSpill;
  const haloA = (0.14 * work + 0.5 * spill) * f.alpha * f.unfold;
  const haloR = s * (0.95 + 0.2 * spill);
  if (haloA > 0.005) drawGlow(ctx, light.color, px, py, haloR, haloA, batched);

  const col = mix(light.color, WHITE_HOT, Math.min(1, f.flash * 0.5 + spill * 0.4));
  // Double rotation; the spin rate already carries the
  // working/idle difference (./orbit.ts).
  const ca = Math.cos(f.spin);
  const sa = Math.sin(f.spin);
  const cb = Math.cos(f.spin * 0.6);
  const sb = Math.sin(f.spin * 0.6);
  const u = f.unfold;
  const solid = solidFor(f.tier);
  const [inkAlpha, inkLine, inkNode] = solid.ink;
  const pts = solid.v.map(([x, y, z]) => {
    const x1 = x * ca - z * sa;
    const z1 = x * sa + z * ca;
    const y1 = y * cb - z1 * sb;
    const z2 = y * sb + z1 * cb;
    const k = 3 / (3 - z2);
    // Unfolding: every vertex grows out from the centroid.
    return [px + x1 * k * R * u, py + y1 * k * R * u, k] as const;
  });
  const base = light.strength * f.alpha * colors.boost;
  const lw = Math.max(1, Math.min(1.6, 1.4 * (s / 30))) * inkLine;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.strokeStyle = rgba(col, 1);
  const seedOff = Math.floor(f.seed * 8);
  if (flick > 0 || !batched) {
    // The flicker is the filament: each edge wavers on its own color and
    // alpha, so a flickering solid keeps a stroke for every wire.
    for (let ei = 0; ei < solid.e.length; ei++) {
      const [p, q] = solid.e[ei] as Edge;
      const P = pts[p];
      const Q = pts[q];
      if (!P || !Q) continue;
      const fw = flick > 0 ? flick * filamentWaver(ei + seedOff, now) : 0;
      if (flick > 0) ctx.strokeStyle = rgba(mix(col, WHITE_HOT, Math.min(1, fw * 0.7)), 1);
      ctx.globalAlpha = Math.min(1, wireAlpha(P, Q, base, inkAlpha) * (1 + 0.9 * fw));
      ctx.beginPath();
      ctx.moveTo(P[0], P[1]);
      ctx.lineTo(Q[0], Q[1]);
      ctx.stroke();
    }
  } else {
    // Wires of one alpha share a color, so each alpha step is one stroke.
    for (let ei = 0; ei < solid.e.length; ei++) {
      const [p, q] = solid.e[ei] as Edge;
      const P = pts[p];
      const Q = pts[q];
      if (!P || !Q) continue;
      wireBuckets.add(wireAlpha(P, Q, base, inkAlpha), P[0], P[1], Q[0], Q[1]);
    }
    wireBuckets.stroke(ctx);
  }
  // The filament tick: one edge at a time lights white-hot, walking the
  // solid - the working crewmate's "hands busy" cue, the rig's own filament.
  if (work > 0.05 && u > 0.9) {
    const cycle = now / TICK_PERIOD_MS + f.seed;
    const ph = cycle - Math.floor(cycle);
    if (ph < TICK_ON) {
      const k = Math.sin((ph / TICK_ON) * Math.PI) * work * f.alpha;
      const edge = solid.e[Math.floor(cycle) % solid.e.length];
      const P = edge ? pts[edge[0]] : undefined;
      const Q = edge ? pts[edge[1]] : undefined;
      if (P && Q) {
        ctx.globalAlpha = k;
        ctx.strokeStyle = rgba(mix(light.color, WHITE_HOT, 0.75), 1);
        ctx.lineWidth = lw * 0.6;
        ctx.beginPath();
        ctx.moveTo(P[0], P[1]);
        ctx.lineTo(Q[0], Q[1]);
        ctx.stroke();
        ctx.lineWidth = lw;
      }
    }
  }
  ctx.fillStyle = rgba(col, 1);
  const nodeCount = solid.nodes ?? pts.length;
  if (flick > 0 || !batched) {
    // Inside a flicker each node wavers white-hot on its own phase too.
    for (let i = 0; i < nodeCount; i++) {
      const P = pts[i];
      if (!P) continue;
      const pulseK = 1 + 0.5 * work * Math.max(0, Math.sin(now / 300 + i * 1.3 + f.seed));
      const nw = flick > 0 ? flick * filamentWaver(i + seedOff + 20, now) : 0;
      if (flick > 0) ctx.fillStyle = rgba(mix(col, WHITE_HOT, Math.min(1, nw * 0.6)), 1);
      ctx.globalAlpha = Math.min(1, nodeAlpha(P, base, inkAlpha) * (1 + 0.45 * nw));
      ctx.beginPath();
      ctx.arc(
        P[0],
        P[1],
        1.2 * (s / 28) * (pulseK + 0.15 * flick) * (0.4 + 0.6 * u) * inkNode,
        0,
        TAU,
      );
      ctx.fill();
    }
  } else {
    // Nodes are the same color and a depth's difference of alpha, so they
    // are filled together at their mean alpha.
    let sum = 0;
    let counted = 0;
    ctx.beginPath();
    for (let i = 0; i < nodeCount; i++) {
      const P = pts[i];
      if (!P) continue;
      const pulseK = 1 + 0.5 * work * Math.max(0, Math.sin(now / 300 + i * 1.3 + f.seed));
      sum += nodeAlpha(P, base, inkAlpha);
      counted++;
      const r = 1.2 * (s / 28) * pulseK * (0.4 + 0.6 * u) * inkNode;
      ctx.moveTo(P[0] + r, P[1]);
      ctx.arc(P[0], P[1], r, 0, TAU);
    }
    if (counted > 0) {
      ctx.globalAlpha = Math.min(1, sum / counted);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * The arrow's clearance from the glyph it leaves and the glyph it points at,
 * and the least line it keeps when the two crowd together on screen.
 */
const LINK = { startPx: 18, endPx: 21, minLinePx: 6 } as const;

/**
 * An arrow from a waiting crewmate or a reviewer to the crewmate it waits on
 * or reviews. The arrowhead sits at the blocker. It is drawn at every
 * distance (INF-304): as the two glyphs close in on screen, the clearances
 * give way so the line never shrinks below `LINK.minLinePx`. Each kind has
 * its own color (captain, INF-556): a wait is the quiet gray and lights in
 * the accent; a review is the working ember, at rest and lit.
 */
export function drawDependencyLink(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
  cx: number,
  cy: number,
  colors: CrewColors,
  lit: boolean,
  kind: DependencyLink["kind"] = "wait",
): void {
  const ax = cx + from.x;
  const ay = cy + from.y;
  const bx = cx + to.x;
  const by = cy + to.y;
  let dx = bx - ax;
  let dy = by - ay;
  const length = Math.hypot(dx, dy);
  // Two glyphs drawn on one spot leave the arrow no direction to point.
  if (length < 1) return;
  dx /= length;
  dy /= length;
  const room = Math.min(1, Math.max(0, length - LINK.minLinePx) / (LINK.startPx + LINK.endPx));
  const startX = ax + dx * LINK.startPx * room;
  const startY = ay + dy * LINK.startPx * room;
  const endX = bx - dx * LINK.endPx * room;
  const endY = by - dy * LINK.endPx * room;
  const color =
    kind === "review" ? colors.hot : lit ? colors.accent : (colors.quiet ?? colors.accent);
  ctx.save();
  ctx.strokeStyle = rgba(color, lit ? 0.7 : 0.28);
  ctx.lineWidth = lit ? 1.4 : 1;
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.lineTo(endX, endY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(endX - dx * 5 - dy * 3, endY - dy * 5 + dx * 3);
  ctx.lineTo(endX, endY);
  ctx.lineTo(endX - dx * 5 + dy * 3, endY - dy * 5 - dx * 3);
  ctx.stroke();
  ctx.restore();
}

export function drawPacket(
  ctx: CanvasRenderingContext2D,
  p: PacketFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  const x = cx + p.x;
  const y = cy + p.y;
  drawGlow(ctx, colors.accent, x, y, 9, 0.3 * p.alpha);
  ctx.fillStyle = rgba(sparkColor(colors), 0.95 * p.alpha);
  ctx.beginPath();
  ctx.arc(x, y, 2.4, 0, TAU);
  ctx.fill();
}

/**
 * A task with parts (INF-5365, "Moons"): the faint rings its running parts
 * circle on, brighter on their near half, and the program's mark, a hollow
 * ring that lights as a result lands. Once a part has finished, a gem turns
 * round the mark with a wire for each share of the parts finished, the
 * newest lit as a result lands, whole when the program is done. Each running
 * part is its crewmate, painted by `drawCrewmate`; a finished or unstarted
 * part draws nothing (INF-1037).
 */
export function drawConstellation(
  ctx: CanvasRenderingContext2D,
  program: ProgramFrame,
  cx: number,
  cy: number,
  colors: CrewColors,
): void {
  if (program.alpha <= 0.01) return;
  const quiet = colors.quiet ?? colors.accent;
  ctx.save();
  ctx.globalAlpha = program.alpha;
  ctx.lineWidth = 1;
  for (const line of program.rings)
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      if (!a || !b) continue;
      ctx.strokeStyle = rgba(
        quiet,
        a.near ? CONSTELLATION.ringLineNear : CONSTELLATION.ringLineFar,
      );
      ctx.beginPath();
      ctx.moveTo(cx + a.x, cy + a.y);
      ctx.lineTo(cx + b.x, cy + b.y);
      ctx.stroke();
    }
  const x = cx + program.x;
  const y = cy + program.y;
  const r = CONSTELLATION.rootMarkPx;
  const gem = program.gem > 0;
  if (program.lit > 0.01) {
    const reach = gem ? CONSTELLATION.gemPx * 2.6 : r * 3;
    drawGlow(ctx, colors.accent, x, y, reach, 0.3 * program.lit);
  }
  ctx.strokeStyle = rgba(
    mix(quiet, colors.accent, program.lit),
    (0.5 + 0.5 * program.lit) * colors.boost,
  );
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  if (gem) {
    const ca = Math.cos(program.spin);
    const sa = Math.sin(program.spin);
    const cb = Math.cos(program.spin * 0.6);
    const sb = Math.sin(program.spin * 0.6);
    const at = ICOSA_V.map(([p, q, w]) => {
      const x1 = p * ca - w * sa;
      const z1 = p * sa + w * ca;
      return {
        x: x + x1 * CONSTELLATION.gemPx,
        y: y + (q * cb - z1 * sb) * CONSTELLATION.gemPx,
        z: q * sb + z1 * cb,
      };
    });
    const wires = Math.max(1, Math.round(GEM_WIRES.length * Math.min(1, program.gem)));
    for (const [i, [p, q]] of GEM_WIRES.slice(0, wires).entries()) {
      const a = at[p];
      const b = at[q];
      if (!a || !b) continue;
      const newest = i === wires - 1 ? program.lit * 0.6 : 0;
      ctx.strokeStyle = rgba(
        mix(colors.accent, WHITE_HOT, newest),
        Math.min(1, (0.34 + 0.1 * (a.z + b.z) + 0.4 * program.lit) * colors.boost),
      );
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}
