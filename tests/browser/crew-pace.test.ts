import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { pointAtCrewmate } from "./crew";
import { openCrewWindow, ringSize } from "./crewOrbit";

/**
 * The captain's pace for the crew scene (INA-167: 30 fps at rest, 60 while
 * you point at the scene or a fidget plays), driven through the real scene:
 * the near crew canvas is counted drawing while the pointer is away, while it
 * rests on a crewmate, and while a crewmate's spark is on its way out.
 */

let draws = 0;
const setTransform = CanvasRenderingContext2D.prototype.setTransform;
CanvasRenderingContext2D.prototype.setTransform = function (
  this: CanvasRenderingContext2D,
  ...args: unknown[]
) {
  if ((this.canvas as HTMLCanvasElement).dataset.crewLayer === "near") draws++;
  return Reflect.apply(setTransform, this, args);
} as typeof setTransform;

/** The near crew canvas's drawings, and the page's own frames, over `ms`. */
async function over(ms: number): Promise<{ drew: number; frames: number }> {
  const from = draws;
  let frames = 0;
  const started = performance.now();
  while (performance.now() - started < ms) {
    await new Promise((done) => requestAnimationFrame(done));
    frames++;
  }
  return { drew: draws - from, frames };
}

test("the crew scene draws every other frame at rest and every frame while a spark flies or a pointer rests on a crewmate", async () => {
  const crew = await openCrewWindow();
  await expect.poll(ringSize).toBe(0);

  // Section: a crewmate's spark flies out at the full pace.
  crew.arrive();
  const sparked = await over(700);
  expect(sparked.drew, "drawings while the spark flies").toBeGreaterThan(sparked.frames * 0.85);

  // Section: at rest, with the pointer away and no glide, it draws about every other frame.
  await expect.poll(ringSize).toBe(1);
  const scene = document.querySelector("[data-crew-scene]") as HTMLElement;
  await userEvent.hover(document.documentElement, { position: { x: 2, y: 2 }, force: true });
  await expect.poll(() => scene.getAnimations().length, { timeout: 15_000 }).toBe(0);
  await expect.poll(async () => (await over(1000)).drew, { timeout: 15_000 }).toBeLessThan(40);
  const rest = await over(2000);
  expect(rest.drew, "drawings at rest").toBeLessThan(rest.frames * 0.7);
  expect(rest.drew, "drawings at rest").toBeGreaterThan(rest.frames * 0.3);

  // Section: the pointer resting still on a crewmate, inside the crew's zone, holds the full pace.
  await pointAtCrewmate();
  await over(400);
  const pointed = await over(1500);
  expect(pointed.drew, "drawings with the pointer on a crewmate").toBeGreaterThan(
    pointed.frames * 0.85,
  );

  // Section: moved away, the scene lets go and comes back to half.
  await userEvent.hover(document.documentElement, { position: { x: 2, y: 2 }, force: true });
  await over(1500);
  const after = await over(2000);
  expect(after.drew, "drawings after the pointer left").toBeLessThan(after.frames * 0.7);
}, 90_000);
