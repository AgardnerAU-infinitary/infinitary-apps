import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import {
  fullPaceHeld,
  holdFullPace,
  REST_FRAME_MS,
  useAnimationLoop,
} from "../../src/renderer/src/character/motion";

/**
 * The captain's pace for the fleet scene (INA-167: "30 fps at rest, 60 while
 * you point at the scene or a fidget plays"): a paced loop draws about every
 * other frame of a 60 Hz display until something holds the full pace, and
 * a loop that did not ask to be paced is left alone. The scene's own triggers
 * are driven in crew-pace.test.ts.
 */

function Loop({ frames, paced }: { frames: number[]; paced: boolean }) {
  useAnimationLoop((now) => frames.push(now), "k", { paced });
  return null;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The frames a loop draws in `ms`, and how far apart the display's own frames fell. */
async function drawn(paced: boolean, ms: number, during?: () => void) {
  const frames: number[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<Loop frames={frames} paced={paced} />));
    during?.();
    await wait(ms);
  } finally {
    root.unmount();
    host.remove();
  }
  return frames;
}

test("a paced loop draws at half the display's rate until the full pace is held", async () => {
  // Section: the display's own rate, from a loop that is not paced.
  const full = await drawn(false, 1000);
  expect(full.length, "the page's frames in a second").toBeGreaterThan(20);

  // Section: at rest, a paced loop draws no closer than the rest frame apart.
  const rest = await drawn(true, 1000);
  expect(rest.length).toBeLessThan(full.length * 0.7);
  expect(rest.length).toBeGreaterThan(full.length * 0.3);
  const gaps = rest.slice(1).map((t, i) => t - (rest[i] as number));
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(REST_FRAME_MS);

  // Section: held, it draws every frame.
  const held = await drawn(true, 1000, () => holdFullPace("test", 5000));
  holdFullPace("test", 0);
  expect(held.length).toBeGreaterThan(full.length * 0.85);
  expect(fullPaceHeld()).toBe(false);
});

test("a hold lapses on its own and one holder's let-go keeps another's hold", () => {
  holdFullPace("pointer", 100, 1000);
  holdFullPace("fidget", 500, 1000);
  expect(fullPaceHeld(1050)).toBe(true);
  holdFullPace("fidget", 0);
  expect(fullPaceHeld(1050)).toBe(true);
  expect(fullPaceHeld(1200)).toBe(false);
});
