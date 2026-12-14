import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  fullPaceHeld,
  holdFullPace,
  REST_FRAME_MS,
  useAnimationLoop,
} from "../../src/renderer/src/character/motion";

/**
 * The captain's pace for the fleet scene (INA-167: "30 fps at rest, 60 while
 * you point at the scene or a fidget plays"). A paced loop draws on a 30 fps
 * deadline until something holds the full pace, then on a 60 fps one, on
 * displays of any refresh rate; a loop that did not ask to be paced draws on
 * every display frame. The display's frames are driven here on a fake clock,
 * so the counts are the schedule's own and no machine's load moves them. The
 * scene's real triggers are driven in crew-pace.test.ts.
 */

function Loop({ frames, paced }: { frames: number[]; paced: boolean }) {
  useAnimationLoop((now) => frames.push(now), "k", { paced });
  return null;
}

/** A display that fires its frames on a clock the test advances. */
function display(hz: number) {
  let queued: FrameRequestCallback | null = null;
  let time = 1000;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    queued = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    queued = null;
  });
  return {
    /** Runs the display for `ms`; each frame is stamped as a real frame's time. */
    run(ms: number) {
      const end = time + ms;
      while (time < end) {
        time += 1000 / hz;
        const cb = queued;
        queued = null;
        cb?.(time);
      }
    },
    /** A stall: the display runs no frame for `ms`. */
    stall(ms: number) {
      time += ms;
    },
    now: () => time,
  };
}

function mount(paced: boolean) {
  const frames: number[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<Loop frames={frames} paced={paced} />));
  return {
    frames,
    unmount: () => {
      root.unmount();
      host.remove();
    },
  };
}

afterEach(() => {
  holdFullPace("test", 0);
  vi.unstubAllGlobals();
});

const REFRESH_RATES = [60, 75, 104, 120, 144];

test.each(REFRESH_RATES)(
  "a paced loop draws 30 frames a second at rest and 60 held on a %i Hz display",
  (hz) => {
    const screen = display(hz);
    const loop = mount(true);
    try {
      screen.run(10_000);
      const rest = loop.frames.length;
      expect(rest / 10, "frames a second at rest").toBeGreaterThan(29);
      expect(rest / 10, "frames a second at rest").toBeLessThan(31);

      holdFullPace("test", 60_000, screen.now());
      loop.frames.length = 0;
      screen.run(10_000);
      expect(loop.frames.length / 10, "frames a second held").toBeGreaterThan(59);
      expect(loop.frames.length / 10, "frames a second held").toBeLessThan(61);
    } finally {
      loop.unmount();
    }
  },
);

test("a paced loop on a 36 Hz display keeps 30 frames a second at rest and draws every frame held", () => {
  const screen = display(36);
  const loop = mount(true);
  try {
    screen.run(10_000);
    // Deadlines advance by their period, so frames 27.8 ms apart still average the target.
    expect(loop.frames.length / 10, "frames a second at rest").toBeGreaterThan(29);
    expect(loop.frames.length / 10, "frames a second at rest").toBeLessThan(31);
    holdFullPace("test", 60_000, screen.now());
    loop.frames.length = 0;
    screen.run(10_000);
    expect(loop.frames.length / 10, "frames a second held").toBeGreaterThan(35);
    expect(loop.frames.length / 10, "frames a second held").toBeLessThan(37);
  } finally {
    loop.unmount();
  }
});

test("a loop that is not paced draws on every display frame", () => {
  const screen = display(144);
  const loop = mount(false);
  try {
    screen.run(1000);
    expect(loop.frames.length).toBeGreaterThan(140);
  } finally {
    loop.unmount();
  }
});

test("after a stall the loop draws once and goes back to its pace, with no burst to catch up", () => {
  const screen = display(60);
  const loop = mount(true);
  try {
    screen.run(1000);
    loop.frames.length = 0;
    screen.stall(1000);
    screen.run(500);
    const gaps = loop.frames.slice(1).map((t, i) => t - (loop.frames[i] as number));
    expect(gaps.length).toBeGreaterThan(10);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(REST_FRAME_MS - 3.5);
  } finally {
    loop.unmount();
  }
});

test("a hold lapses on its own and one holder's let-go keeps another's hold", () => {
  holdFullPace("pointer", 100, 1000);
  holdFullPace("fidget", 500, 1000);
  expect(fullPaceHeld(1050)).toBe(true);
  holdFullPace("fidget", 0);
  expect(fullPaceHeld(1050)).toBe(true);
  expect(fullPaceHeld(1200)).toBe(false);
});
