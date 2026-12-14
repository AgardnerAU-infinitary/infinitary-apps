import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import {
  fullPaceHeld,
  holdFullPace,
  pacedStepSeconds,
  paceSteps,
  REST_FRAME_MS,
  useAnimationLoop,
} from "../../src/renderer/src/character/motion";
import { MAX_STEP_SECONDS, stageClock } from "../../src/renderer/src/character/stageClock";

/**
 * The captain's pace for the fleet scene (INA-167: "30 fps at rest, 60 while
 * you point at the scene or a fidget plays"). A paced loop draws on a 30 fps
 * deadline until something holds the full pace, then on a 60 fps one, on
 * displays of any refresh rate; a loop that did not ask to be paced draws on
 * every display frame. The display's frames are driven here on a fake clock,
 * so the counts are the schedule's own and no machine's load moves them. The
 * scene's real triggers are driven in crew-pace.test.ts.
 */

/** What each painter would take as its step cap in the frame it is called in. */
const steps: number[] = [];
const eyeSteps: number[] = [];
const firstmate = { maxStep: 0, eyeMaxStep: 0 };

function Loop({ frames, paced }: { frames: number[]; paced: boolean }) {
  useAnimationLoop(
    (now) => {
      steps.push(pacedStepSeconds(MAX_STEP_SECONDS));
      eyeSteps.push(pacedStepSeconds(MAX_STEP_SECONDS, "real"));
      paceSteps(firstmate, MAX_STEP_SECONDS);
      frames.push(now);
    },
    "k",
    { paced },
  );
  return null;
}

/** Each display starts later than the last: the stage clock, shared by every loop, only moves forward. */
let epoch = 1000;

/** A display that fires its frames on a clock the test advances. */
function display(hz: number) {
  epoch += 100_000;
  let queued: FrameRequestCallback[] = [];
  let time = epoch;
  /** Every loop's callback the display has waiting runs on the same frame time, in the order they asked. */
  const fire = () => {
    const due = queued;
    queued = [];
    for (const cb of due) cb(time);
  };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    queued.push(cb);
    return queued.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    queued = [];
  });
  return {
    /** Runs the display for `ms`; each frame is stamped as a real frame's time. */
    run(ms: number) {
      const end = time + ms;
      while (time < end) {
        time += 1000 / hz;
        fire();
      }
    },
    /** One frame `ms` after the last time the display ran. */
    frame(ms: number) {
      time += ms;
      fire();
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

function Other({ frame }: { frame: (now: number) => void }) {
  useAnimationLoop(frame, "k", { paced: true });
  return null;
}

function mountWith(frame: (now: number) => void) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<Other frame={frame} />));
  return {
    unmount: () => {
      root.unmount();
      host.remove();
    },
  };
}

afterEach(() => {
  steps.length = 0;
  eyeSteps.length = 0;
  stageClock.settle();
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

// INA-167: "Only the number of drawn frames changes". A gap made of refreshes
// the pace skipped keeps the scene's speed; a delayed callback or a stall is
// not caught up (the card stage, never paced, always takes 50 ms).
describe("the step a paced frame may take", () => {
  it("takes a scheduled 56 ms gap, two 28 ms refreshes with one paint skipped, whole", () => {
    const screen = display(36);
    const loop = mount(true);
    try {
      screen.run(2000);
      expect(Math.max(...steps)).toBeGreaterThan(0.055);
      expect(Math.max(...steps)).toBeLessThan(0.0575);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(MAX_STEP_SECONDS);
    } finally {
      loop.unmount();
    }
  });

  // The deadline after a paint at t is t + 33.3 ms, so a refresh 28 ms later
  // is skipped and the paint comes at the next one.
  it("takes a skipped 28 ms refresh and a callback 56 ms late as 28 ms plus the 50 ms cap", () => {
    const screen = display(60);
    const loop = mount(true);
    try {
      screen.frame(16);
      steps.length = 0;
      screen.frame(28);
      screen.frame(56);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toBeCloseTo(0.078, 9);
    } finally {
      loop.unmount();
    }
  });

  it("takes two skipped 28 ms refreshes whole and one callback 56 ms after a paint as 50 ms", () => {
    const screen = display(60);
    const loop = mount(true);
    try {
      screen.frame(16);
      steps.length = 0;
      screen.frame(28);
      screen.frame(28);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toBeCloseTo(0.056, 9);
      steps.length = 0;
      screen.frame(56);
      expect(steps).toEqual([MAX_STEP_SECONDS]);
    } finally {
      loop.unmount();
    }
  });

  it("keeps 50 ms after a 2 s stall", () => {
    const screen = display(60);
    const loop = mount(true);
    try {
      screen.frame(16);
      steps.length = 0;
      screen.frame(2000);
      expect(steps).toEqual([MAX_STEP_SECONDS]);
    } finally {
      loop.unmount();
    }
  });

  // At a tenth of normal rate the stage moved 0.83 ms in an 8.3 ms skipped
  // refresh, so the stall that follows spends its 50 ms limit in stage time;
  // the eyes, which step in real time, take 8.3 + 50.
  it("limits each gap in the clock the painter steps in", () => {
    const screen = display(120);
    stageClock.rate = 0.1;
    stageClock.target = 0.1;
    const loop = mount(true);
    try {
      screen.frame(16);
      steps.length = 0;
      eyeSteps.length = 0;
      screen.frame(8.3);
      screen.frame(1000);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toBeCloseTo(0.0508, 4);
      expect(eyeSteps[0]).toBeCloseTo(0.0583, 4);
      // The first mate takes the same two caps, one for its stage motion and one for its eyes.
      expect(firstmate.maxStep).toBeCloseTo(0.0508, 4);
      expect(firstmate.eyeMaxStep).toBeCloseTo(0.0583, 4);
    } finally {
      loop.unmount();
    }
  });

  // The stage eases toward a pause across the gap: its own elapsed time,
  // 110 ms * (1 - e^(-8.3/110)) = 7.99 ms then the stall's 50, is what every
  // loop takes, whichever of two loops asks the shared clock first.
  it("takes the eased stage time of a skipped refresh in both of two loops", () => {
    const screen = display(120);
    const second = { maxStep: 0, eyeMaxStep: 0 };
    const again = mountWith(() => paceSteps(second, MAX_STEP_SECONDS));
    const loop = mount(true);
    try {
      screen.frame(16);
      stageClock.target = 0;
      steps.length = 0;
      screen.frame(8.3);
      screen.frame(1000);
      expect(steps.at(-1)).toBeCloseTo(0.05799, 4);
      expect(second.maxStep).toBeCloseTo(0.05799, 4);
    } finally {
      again.unmount();
      loop.unmount();
    }
  });

  it("keeps 50 ms in a loop that is not paced", () => {
    const screen = display(36);
    const loop = mount(false);
    try {
      screen.run(1000);
      expect(Math.max(...steps)).toBe(MAX_STEP_SECONDS);
    } finally {
      loop.unmount();
    }
  });
});
