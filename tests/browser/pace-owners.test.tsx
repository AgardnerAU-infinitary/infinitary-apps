import { expect, test, vi } from "vitest";
import { CrewOrbit } from "../../src/renderer/src/character/crew/orbit";
import { PointerGaze } from "../../src/renderer/src/character/face";
import { fullPaceHeld } from "../../src/renderer/src/character/motion";
import { MAX_STEP_SECONDS } from "../../src/renderer/src/character/stageClock";
import { openCrewWindow, ringSize } from "./crewOrbit";

/**
 * INA-167: "Only the number of drawn frames changes". The paced loop gives a
 * painter the time of refreshes it skipped (pacedStepSeconds, motion.ts), and
 * the crew ring's loop (CrewOrbit.tsx) has to pass that to its orbit, whose
 * home orbit, seat springs and clusters step by it. The step the ring's orbit
 * takes is read from the real window, on a display this test runs
 * frame by frame: a scheduled 56 ms gap, a skipped 28 ms refresh then a
 * callback 56 ms late, and a stall. animation-loop-pace.test.tsx reads the
 * scheduler's own step.
 */

const crewSteps: number[] = [];
const update = CrewOrbit.prototype.update;
CrewOrbit.prototype.update = function (this: CrewOrbit, ...args: Parameters<typeof update>) {
  crewSteps.push(this.maxStep);
  return Reflect.apply(update, this, args);
};

// The first mate's eyes step in real time by the cap its loop sets with
// `paceSteps` (Firstmate.tsx), which sets its stage cap in the same call; the
// pointer gaze is the one eye reader a class method lets this test see. The
// stage cap's use is read in crew-painter.test.ts, since nothing of the stage
// motion is reachable from the window.
const eyeSteps: number[] = [];
const gazeUpdate = PointerGaze.prototype.update;
PointerGaze.prototype.update = function (this: PointerGaze, dt: number) {
  eyeSteps.push(dt);
  return Reflect.apply(gazeUpdate, this, [dt]);
};

/** The page's frames, run one at a time on a clock the test sets. */
function display() {
  let queued: FrameRequestCallback[] = [];
  let time = performance.now();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    queued.push(cb);
    return queued.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    queued = [];
  });
  return {
    frame(ms: number) {
      time += ms;
      const run = queued;
      queued = [];
      for (const cb of run) cb(time);
    },
    now: () => time,
  };
}

test("the crew ring's loop steps by the time of the refreshes the pace skipped, and by 50 ms after a stall", async () => {
  const crew = await openCrewWindow();
  await expect.poll(ringSize).toBe(0);
  void crew;
  // The page's own frames keep running until the stubbed ones take over.
  const screen = display();
  await new Promise((done) => setTimeout(done, 300));
  // Past any hold the arrival or the greeting placed, so the pace is the rest one.
  for (let i = 0; i < 400 && fullPaceHeld(screen.now()); i++) screen.frame(100);
  expect(fullPaceHeld(screen.now()), "no hold left").toBe(false);
  for (let i = 0; i < 10; i++) screen.frame(100);
  screen.frame(60);
  const after = (gaps: number[]) => {
    crewSteps.length = 0;
    eyeSteps.length = 0;
    for (const gap of gaps) screen.frame(gap);
    return [...crewSteps];
  };
  // A paint opens each case; the gaps after it are the ones graded.
  const near = (steps: number[], expected: number) => {
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(step).toBeCloseTo(expected, 9);
  };

  screen.frame(60);
  const scheduled = after([28, 28]);
  near(scheduled, 0.056);
  near([...eyeSteps], 0.056);

  screen.frame(60);
  const mixed = after([28, 56]);
  near(mixed, 0.078);
  near([...eyeSteps], 0.078);

  screen.frame(60);
  const delayed = after([56]);
  near(delayed, MAX_STEP_SECONDS);
  near([...eyeSteps], MAX_STEP_SECONDS);

  screen.frame(60);
  const stall = after([2000]);
  near(stall, MAX_STEP_SECONDS);
  near([...eyeSteps], MAX_STEP_SECONDS);
}, 60_000);
