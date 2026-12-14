import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { pointAtCrewmate } from "./crew";
import { openCrewWindow, paint, ringSize } from "./crewOrbit";

/**
 * INA-167's pace-and-batch part: the crew ring's loop read the scene's
 * computed style and its parent's box on every frame, and an open summary
 * measured the formation, its name and its panel on every frame, each a style
 * or layout pass. The ring reads them only while the scene glides, when its
 * own writes or the room changed, and at most once a second otherwise; the
 * reads it keeps never leave the scene's geometry behind a glide of the
 * stage that holds it.
 */

let paints = 0;
const setTransform = CanvasRenderingContext2D.prototype.setTransform;
CanvasRenderingContext2D.prototype.setTransform = function (
  this: CanvasRenderingContext2D,
  ...args: unknown[]
) {
  if ((this.canvas as HTMLCanvasElement).dataset.crewLayer === "near") paints++;
  return Reflect.apply(setTransform, this, args);
} as typeof setTransform;

/** Paints of the ring a read count waits for: two seconds at the rest pace. */
const PAINTS = 60;

/** The reads a scene makes over `paintsWanted` of its own paints, counted on the scene and its parent. */
async function readsOver(scene: HTMLElement, paintsWanted: number) {
  const parent = scene.parentElement as HTMLElement;
  const reads = { style: 0, parentBox: 0, sceneBox: 0, painted: 0 };
  const paintedFrom = paints;
  const computed = window.getComputedStyle;
  const parentBox = parent.getBoundingClientRect;
  const sceneBox = scene.getBoundingClientRect;
  window.getComputedStyle = ((element: Element, ...rest: [string?]) => {
    if (element === scene) reads.style++;
    return computed.call(window, element, ...rest);
  }) as typeof window.getComputedStyle;
  parent.getBoundingClientRect = () => {
    reads.parentBox++;
    return parentBox.call(parent);
  };
  scene.getBoundingClientRect = () => {
    reads.sceneBox++;
    return sceneBox.call(scene);
  };
  try {
    while (paints - paintedFrom < paintsWanted) {
      await new Promise((done) => requestAnimationFrame(done));
    }
  } finally {
    window.getComputedStyle = computed;
    parent.getBoundingClientRect = parentBox;
    scene.getBoundingClientRect = sceneBox;
  }
  reads.painted = paints - paintedFrom;
  return reads;
}

/** Resolves when the loop next reads the scene's computed style: the start of a stretch with no fallback read due for a second. */
async function untilRead(scene: HTMLElement): Promise<number> {
  const computed = window.getComputedStyle;
  let read = 0;
  window.getComputedStyle = ((element: Element, ...rest: [string?]) => {
    if (element === scene && read === 0) read = performance.now();
    return computed.call(window, element, ...rest);
  }) as typeof window.getComputedStyle;
  try {
    await expect.poll(() => read, { timeout: 5000 }).toBeGreaterThan(0);
  } finally {
    window.getComputedStyle = computed;
  }
  return read;
}

test("a settled crew ring reads style and layout about once a second, in a resting ring and under an open summary, and follows a glide of the stage holding it", async () => {
  const crew = await openCrewWindow();
  await expect.poll(ringSize).toBe(0);
  crew.arrive();
  await expect.poll(ringSize).toBe(1);
  await expect.poll(() => paint().count).toBeGreaterThan(0);
  const scene = document.querySelector("[data-crew-scene]") as HTMLElement;
  const parent = scene.parentElement as HTMLElement;
  // The arrival's scene glide is a running transition; at rest there is none.
  await expect.poll(() => scene.getAnimations().length, { timeout: 8000 }).toBe(0);
  await userEvent.hover(document.documentElement, { position: { x: 2, y: 2 }, force: true });
  await new Promise((done) => setTimeout(done, 400));

  // Section: a resting ring.
  // Reads are held to a fraction of the ring's own paints, so a reader on
  // every paint fails however many paints the machine managed.
  const resting = await readsOver(scene, PAINTS);
  expect(resting.style, "computed-style reads of the scene").toBeLessThanOrEqual(
    resting.painted / 5,
  );
  expect(resting.parentBox, "layout reads of the scene's parent").toBeLessThanOrEqual(
    resting.painted / 5,
  );

  // Section: a summary open on a crewmate the pointer rests on, the stage paused under it.
  await pointAtCrewmate();
  await expect.poll(() => document.querySelector("[data-crew-summary]")).not.toBeNull();
  await new Promise((done) => setTimeout(done, 600));
  const summary = await readsOver(scene, PAINTS);
  expect(summary.style, "computed-style reads under an open summary").toBeLessThanOrEqual(
    summary.painted / 5,
  );
  expect(summary.parentBox, "layout reads of the parent under an open summary").toBeLessThanOrEqual(
    summary.painted / 5,
  );
  expect(summary.sceneBox, "layout reads of the scene under an open summary").toBeLessThanOrEqual(
    summary.painted / 5,
  );
  await userEvent.hover(document.documentElement, { position: { x: 2, y: 2 }, force: true });
  await new Promise((done) => setTimeout(done, 600));

  // Section: the stage holding the scene glides vertically, which moves its box and resizes nothing.
  const outline = () =>
    Number.parseFloat(document.documentElement.style.getPropertyValue("--crew-outline-top"));
  const before = outline();
  // Started right after a read, so the one-second fallback cannot be what
  // brings the geometry up to date half way.
  const readAt = await untilRead(scene);
  parent.style.transition = "translate 600ms linear";
  parent.style.translate = "0 80px";
  try {
    await expect.poll(() => parent.getAnimations().length, { timeout: 4000 }).toBeGreaterThan(0);
    // Held half way through the glide, the geometry has followed it, with no
    // later read to wait for.
    const glide = parent.getAnimations()[0] as Animation;
    glide.pause();
    glide.currentTime = 300;
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
    // The fallback read is due a second after that read; the measurement
    // counts only if it was taken before then, whatever the runner's speed.
    expect(performance.now() - readAt, "ms from the last read to the half way check").toBeLessThan(
      900,
    );
    expect(outline() - before, "half way through an 80 px glide").toBeGreaterThan(30);
    expect(outline() - before, "half way through an 80 px glide").toBeLessThan(50);
    glide.finish();
    await expect.poll(() => parent.getAnimations().length, { timeout: 8000 }).toBe(0);
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
    expect(outline() - before, "at the end of an 80 px glide").toBeGreaterThan(70);
    expect(outline() - before, "at the end of an 80 px glide").toBeLessThan(90);
  } finally {
    parent.style.removeProperty("transition");
    parent.style.removeProperty("translate");
  }

  // Section: a rail docks beside the scene, which glides the room it draws in
  // through the stage's own `--crew-room-left` transition, not a box of ours.
  const left = () =>
    Number.parseFloat(document.documentElement.style.getPropertyValue("--crew-outline-left"));
  const roomLeft = () =>
    Number.parseFloat(getComputedStyle(scene).getPropertyValue("--crew-room-left"));
  const leftBefore = left();
  const railRead = await untilRead(scene);
  const root = document.documentElement;
  root.style.setProperty("--rail-docked-left", "240px");
  try {
    await expect
      .poll(
        () =>
          scene
            .getAnimations()
            .some((a) => (a as CSSTransition).transitionProperty === "--crew-room-left"),
        {
          timeout: 4000,
        },
      )
      .toBe(true);
    const slide = scene
      .getAnimations()
      .find((a) => (a as CSSTransition).transitionProperty === "--crew-room-left") as Animation;
    slide.pause();
    slide.currentTime = Number(slide.effect?.getComputedTiming().duration ?? 0) * 0.15;
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
    expect(
      performance.now() - railRead,
      "ms from the last read to the half way check",
    ).toBeLessThan(900);
    const mid = roomLeft();
    expect(mid, "the room half way through the rail's glide").toBeGreaterThan(20);
    expect(mid, "the room half way through the rail's glide").toBeLessThan(200);
    expect(left() - leftBefore, "the outline follows the room half way").toBeCloseTo(mid, 0);
    slide.finish();
    await expect.poll(() => scene.getAnimations().length, { timeout: 8000 }).toBe(0);
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
    expect(left() - leftBefore, "the outline at the end of the rail's glide").toBeCloseTo(240, 0);
  } finally {
    root.style.removeProperty("--rail-docked-left");
  }
}, 90_000);
