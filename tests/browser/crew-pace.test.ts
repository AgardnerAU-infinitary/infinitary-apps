import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { crewMeteors } from "../../src/renderer/src/character/crew/meteors";
import { crewSupernova } from "../../src/renderer/src/character/crew/supernova";
import { crewWarp } from "../../src/renderer/src/character/crew/warp";
import { paceHeldBy } from "../../src/renderer/src/character/motion";
import { stageNow } from "../../src/renderer/src/character/stageClock";
import { characters, pointAtCrewmate } from "./crew";
import { openCrewWindow, ringSize } from "./crewOrbit";

/**
 * The captain's pace for the scene (INA-167: 30 fps at rest, 60 while you
 * point at the scene or a fidget plays), driven through the real scene and
 * the real triggers. What a trigger does is hold the full pace under its own
 * name (character/motion.ts); the deadline those holds steer is read on a
 * fake clock in animation-loop-pace.test.tsx, so nothing here grades a
 * machine's speed.
 */

const crewHeld = () => paceHeldBy("crew");
const nowhere = { position: { x: 2, y: 2 }, force: true } as const;

/** Frames the page runs until `ms` have passed, calling `each` on every one. */
async function frames(ms: number, each: () => void): Promise<void> {
  const started = performance.now();
  while (performance.now() - started < ms) {
    await new Promise((done) => requestAnimationFrame(done));
    each();
  }
}

/**
 * Plays one fidget effect the way the first mate does, on every page frame
 * from its start, until the scene holds the pace; then lets go the way a
 * cut-short effect does. The effect is at its first frame (a few seconds long)
 * the whole while the hold is read, so no wall time decides what is checked.
 */
async function holdsWhilePlaying(play: (startAt: number) => void, stop: (now: number) => void) {
  const startAt = stageNow();
  let held = false;
  for (let i = 0; i < 120 && !held; i++) {
    play(startAt);
    await new Promise((done) => requestAnimationFrame(done));
    held = crewHeld();
  }
  stop(stageNow());
  return held;
}

test("the scene holds the full pace while a crewmate's spark flies, a pointer rests on a crewmate or the stage glides, and lets go otherwise", async () => {
  const crew = await openCrewWindow();
  await expect.poll(ringSize).toBe(0);
  const scene = document.querySelector("[data-crew-scene]") as HTMLElement;
  const parent = scene.parentElement as HTMLElement;
  expect(crewHeld(), "an empty ring at rest").toBe(false);

  // Section: a spark flies out. The scene's own glides are switched off here,
  // so the pace is held by the spark alone.
  scene.style.transition = "none";
  crew.arrive();
  // Read on every page frame from the arrival, so the spark's own span, not a poll's interval, is what is read.
  let held = false;
  for (let i = 0; i < 600 && !held; i++) {
    await new Promise((done) => requestAnimationFrame(done));
    held = crewHeld();
  }
  expect(held, "the spark holds the pace").toBe(true);
  expect(scene.getAnimations().length, "a glide running on the scene").toBe(0);
  scene.style.removeProperty("transition");

  // Section: at rest, with the pointer away from the zone, nothing holds the pace,
  // and a pointer moving over bare space outside the zone holds nothing.
  await expect.poll(ringSize).toBe(1);
  await expect.poll(() => scene.getAnimations().length, { timeout: 15_000 }).toBe(0);
  await userEvent.hover(document.documentElement, nowhere);
  await expect.poll(crewHeld, { timeout: 5_000 }).toBe(false);
  await userEvent.hover(document.documentElement, { position: { x: 5, y: 9 }, force: true });
  await frames(600, () => expect(crewHeld()).toBe(false));

  // Section: the pointer resting still on a crewmate, inside the crew's zone, holds it.
  await pointAtCrewmate();
  await expect.poll(crewHeld, { timeout: 5_000 }).toBe(true);
  await frames(1500, () => expect(crewHeld(), "a resting pointer").toBe(true));

  // Section: the stage glides away from under the resting pointer. The pointer
  // has not moved, but the crew has, so it is no longer in the zone once the
  // glide ends and the pace is let go.
  parent.style.transition = "transform 400ms linear";
  parent.style.transform = "translateY(300px)";
  try {
    await expect.poll(() => parent.getAnimations().length, { timeout: 4000 }).toBeGreaterThan(0);
    await expect.poll(() => parent.getAnimations().length, { timeout: 8000 }).toBe(0);
    await expect.poll(crewHeld, { timeout: 5_000 }).toBe(false);
  } finally {
    parent.style.removeProperty("transition");
    parent.style.removeProperty("transform");
  }

  // Section: moved away, the scene lets go.
  await userEvent.hover(document.documentElement, nowhere);
  await expect.poll(crewHeld, { timeout: 5_000 }).toBe(false);

  // Section: the stage holding the scene glides, which holds the pace until it ends.
  parent.style.transition = "transform 600ms linear";
  parent.style.transform = "translateY(60px)";
  try {
    await expect.poll(() => parent.getAnimations().length, { timeout: 4000 }).toBeGreaterThan(0);
    await expect.poll(crewHeld, { timeout: 2000 }).toBe(true);
    await expect.poll(() => parent.getAnimations().length, { timeout: 8000 }).toBe(0);
    await expect.poll(crewHeld, { timeout: 5_000 }).toBe(false);
  } finally {
    parent.style.removeProperty("transition");
    parent.style.removeProperty("transform");
  }

  // Section: a fade of the stage moves nothing and holds nothing.
  parent.style.transition = "opacity 600ms linear";
  parent.style.opacity = "0.9";
  try {
    await expect.poll(() => parent.getAnimations().length, { timeout: 4000 }).toBeGreaterThan(0);
    await frames(300, () => expect(crewHeld(), "a fade").toBe(false));
  } finally {
    parent.style.removeProperty("transition");
    parent.style.removeProperty("opacity");
  }

  // Section: the crew's warp, supernova and meteors each hold it alone, with the
  // pointer out of the zone and nothing gliding, and let go once they stop.
  await userEvent.hover(document.documentElement, nowhere);
  await expect.poll(crewHeld, { timeout: 5_000 }).toBe(false);
  for (const [name, play, stop] of [
    [
      "a warp",
      (at: number) => crewWarp.playing("tunnel", at, 81, 0),
      (now: number) => crewWarp.stopped(now),
    ],
    [
      "a supernova",
      (at: number) => crewSupernova.playing(at, 81, 0),
      (now: number) => crewSupernova.stopped(now),
    ],
    [
      "a meteor shower",
      (at: number) => crewMeteors.playing("shower", at, 81, 0, new Float64Array(32), []),
      (now: number) => crewMeteors.stopped(now),
    ],
  ] as const) {
    expect(await holdsWhilePlaying(play, stop), `${name} holds the full pace`).toBe(true);
    await expect.poll(crewHeld, { timeout: 8_000, message: `${name} lets go` }).toBe(false);
  }

  // Section: the first mate's fidget holds it under the first mate's own name.
  const canvas = characters().find((c) => c.getClientRects().length > 0);
  expect(canvas, "the first mate's canvas").toBeDefined();
  expect(paceHeldBy("firstmate"), "an idle first mate").toBe(false);
  await userEvent.click(canvas as HTMLCanvasElement, { force: true });
  await expect
    .poll(() => characters()[0]?.getAttribute("aria-label"), { timeout: 5_000 })
    .toBe("First mate - fidget");
  await expect.poll(() => paceHeldBy("firstmate"), { timeout: 2_000 }).toBe(true);
}, 90_000);
