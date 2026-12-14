import { expect, test } from "vitest";
import { openCrewWindow, paint, ringSize } from "./crewOrbit";

/**
 * INA-167's pace-and-batch part: the crew ring's loop read the scene's
 * computed style and its parent's box on every frame, which forces a style
 * and layout pass. It reads them only while the scene glides, when its own
 * writes or the room changed, and at most once a second otherwise.
 */

test("a resting crew ring reads computed style and layout about once a second, not every frame", async () => {
  const crew = await openCrewWindow();
  await expect.poll(ringSize).toBe(0);
  crew.arrive();
  await expect.poll(ringSize).toBe(1);
  await expect.poll(() => paint().count).toBeGreaterThan(0);
  const scene = document.querySelector("[data-crew-scene]") as HTMLElement;
  // The arrival's scene glide is a running transition; at rest there is none.
  await expect.poll(() => scene.getAnimations().length, { timeout: 8000 }).toBe(0);
  await new Promise((done) => setTimeout(done, 200));

  const parent = scene.parentElement as HTMLElement;
  let styleReads = 0;
  let boxReads = 0;
  const read = window.getComputedStyle;
  const box = parent.getBoundingClientRect;
  window.getComputedStyle = ((element: Element, ...rest: [string?]) => {
    if (element === scene) styleReads++;
    return read.call(window, element, ...rest);
  }) as typeof window.getComputedStyle;
  parent.getBoundingClientRect = () => {
    boxReads++;
    return box.call(parent);
  };
  let frames = 0;
  try {
    const started = performance.now();
    while (performance.now() - started < 3000) {
      await new Promise((done) => requestAnimationFrame(done));
      frames++;
    }
  } finally {
    window.getComputedStyle = read;
    parent.getBoundingClientRect = box;
  }
  expect(frames, "the page's frames in three seconds").toBeGreaterThan(60);
  expect(styleReads, "computed-style reads of the scene").toBeLessThanOrEqual(5);
  expect(boxReads, "layout reads of the scene's parent").toBeLessThanOrEqual(5);
});
