import { useCallback, useEffect, useRef } from "react";
import { usePresence } from "../ambient/presence";
import { characterBehindCards, onCharacterBehindCardsChange } from "./behindCards";
import { onReducedMotionChange, prefersReducedMotion } from "./reducedMotion";
import { stageClock } from "./stageClock";

export type AnimationLoopOptions = {
  /** The home character's loops, which also stop once it has faded behind the card stack. */
  followsCards?: boolean;
  /** Draws at the scene's pace (`REST_FRAME_MS`) unless something holds the full one; default off. */
  paced?: boolean;
};

/**
 * Whether a figure's drawing can be seen. Chromium marks the page hidden
 * while the window is minimized, hidden, covered or on another Space; on a
 * locked screen, a sleeping display or a screen saver it marks no window
 * hidden, so the main process's presence reading (src/main/presence.ts)
 * covers those.
 */
export function figuresSeen(followsCards: boolean): boolean {
  if (document.hidden || usePresence.getState().away) return false;
  return !(followsCards && characterBehindCards());
}

/** Hears each change of a fact `figuresSeen` reads; returns the unsubscribe. */
export function onFiguresSeenChange(followsCards: boolean, listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  const unbindPresence = usePresence.subscribe((now, before) => {
    if (now.away !== before.away) listener();
  });
  const unbindCards = followsCards ? onCharacterBehindCardsChange(listener) : () => undefined;
  return () => {
    document.removeEventListener("visibilitychange", listener);
    unbindPresence();
    unbindCards();
  };
}

/**
 * The scene's pace (the captain's "30 fps at rest, 60 while you point at the
 * scene or a fidget plays"). A running loop draws on a deadline that moves by
 * `REST_FRAME_MS` while no one holds the full pace and by `FULL_FRAME_MS`
 * while one does, and draws the first display frame within `FRAME_SLACK_MS`
 * of it. A deadline, not a minimum gap, so a 75, 104, 120 or 144 Hz display
 * averages 30 and 60 frames a second instead of the nearest whole number of
 * refreshes. Stage time is read from the real frame time (./stageClock.ts),
 * so a skipped frame changes no speed.
 */
export const REST_FRAME_MS = 1000 / 30;
export const FULL_FRAME_MS = 1000 / 60;
/** Under half a refresh of a 144 Hz display, over a 60 Hz display's frame-time jitter. */
const FRAME_SLACK_MS = 2;

/** A hold the holder renews on every frame it draws, so it lapses a few frames after its reason ends. */
export const FRAME_HOLD_MS = 250;

/**
 * Of the time between two refreshes, a paint takes at most this much as the
 * pace's own: the rest is a stall (a hidden window, a long task), which no
 * painter catches up.
 */
export const STALL_MS = 50;

/** What the frame being drawn may step, per clock, from the refreshes since the last paint: each gap at most `STALL_MS` in that clock. */
const skipped = { stage: 0, real: 0 };

/**
 * How far a painter may step on the frame being drawn: the default step
 * (`MAX_STEP_SECONDS`, which a stall and every unpaced caller keep), or more
 * when refreshes the pace skipped came before it, so a skipped refresh costs
 * the scene no speed. Two 28 ms refreshes give 56 ms; a skipped 28 ms one
 * then a callback 56 ms late give 28 + 50. Each gap is limited in the clock
 * the caller steps in: "stage" (the default; stage motion, the crew's orbit,
 * seat springs) limits the gap's stage time, so at a tenth of normal rate a
 * skipped 8 ms refresh then a 1 s stall gives 0.8 + 50 stage ms; "real" (the
 * eyes) limits real time. Read inside a paced loop's frame callback.
 */
export function pacedStepSeconds(stepSeconds: number, clock: "stage" | "real" = "stage"): number {
  return Math.max(stepSeconds, skipped[clock] / 1000);
}

/** The first mate's step caps for the frame being drawn: its stage motion in stage time, its eyes in real time. */
export function paceSteps(sim: { maxStep: number; eyeMaxStep: number }, stepSeconds: number): void {
  sim.maxStep = pacedStepSeconds(stepSeconds);
  sim.eyeMaxStep = pacedStepSeconds(stepSeconds, "real");
}

const paceHolds = new Map<string, number>();

/** Holds the full pace for `ms` from `now` (0 lets go). Holders are named, so one's let-go keeps another's. */
export function holdFullPace(holder: string, ms: number, now = performance.now()): void {
  if (ms <= 0) paceHolds.delete(holder);
  else paceHolds.set(holder, now + ms);
}

/** Whether the named holder holds the full pace at `now`. */
export function paceHeldBy(holder: string, now = performance.now()): boolean {
  return (paceHolds.get(holder) ?? 0) > now;
}

/** Whether anything holds the full pace at `now`. */
export function fullPaceHeld(now = performance.now()): boolean {
  for (const [holder, until] of paceHolds) {
    if (until > now) return true;
    paceHolds.delete(holder);
  }
  return false;
}

/**
 * Drives a canvas animation loop that runs only while its drawing can be
 * seen, and collapses to a single static frame under prefers-reduced-motion.
 * Each running frame calls `frame(now, true, resumed)`, `resumed` true on
 * the first frame after the loop stood unseen. The returned `step` asks for
 * one `frame(now, false, false)` soon, only while the loop is stopped
 * because nothing can be seen: such a frame keeps something other than the
 * picture current, such as a label, and draws only on a canvas that holds
 * no picture yet. The loop steps once whenever it finds itself unseen, so
 * a canvas that mounted behind the card stack still gets that picture. The
 * preference is read through ./reducedMotion so a review page can simulate
 * it.
 */
export function useAnimationLoop(
  frame: (now: number, paint: boolean, resumed: boolean) => void,
  resetKey: unknown,
  options: AnimationLoopOptions = {},
): () => void {
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const followsCards = options.followsCards ?? false;
  const paced = options.paced ?? false;
  const loop = useRef({ running: false, mounted: false, stepQueued: false, stood: false });

  const step = useCallback(() => {
    const state = loop.current;
    if (state.running || state.stepQueued) return;
    state.stepQueued = true;
    // Several facts changing together are one step.
    queueMicrotask(() => {
      state.stepQueued = false;
      if (state.mounted && !state.running) frameRef.current(performance.now(), false, false);
    });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the caller's redraw input
  useEffect(() => {
    const state = loop.current;
    state.mounted = true;
    let raf = 0;
    /** When the next frame is due, null after a start. */
    let due: number | null = null;
    let lastRefresh: number | null = null;
    /** The stage time at the last refresh. */
    let lastStage = 0;
    /** What the refreshes since the last paint add to the next paint's step. */
    const since = { stage: 0, real: 0 };

    const tick = (now: number) => {
      // The shared clock advances to a frame time exactly and answers the same to
      // every loop, so the stage gap is the clock's own, whichever loop asks first.
      const stage = paced ? stageClock.advance(now) : 0;
      if (lastRefresh !== null) {
        since.real += Math.min(now - lastRefresh, STALL_MS);
        since.stage += Math.min(stage - lastStage, STALL_MS);
      }
      lastRefresh = now;
      lastStage = stage;
      if (paced && due !== null && now < due - FRAME_SLACK_MS) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (paced) {
        const period = fullPaceHeld(now) ? FULL_FRAME_MS : REST_FRAME_MS;
        // A late frame starts a new schedule rather than drawing a burst to catch up.
        due = due === null || now - due > period ? now + period : due + period;
      }
      const resumed = state.stood;
      state.stood = false;
      skipped.real = paced ? since.real : 0;
      skipped.stage = paced ? since.stage : 0;
      since.real = since.stage = 0;
      frameRef.current(now, true, resumed);
      skipped.real = skipped.stage = 0;
      if (state.running && !prefersReducedMotion()) {
        raf = requestAnimationFrame(tick);
      }
    };

    const start = () => {
      if (state.running) return;
      state.running = true;
      due = null;
      lastRefresh = null;
      since.real = since.stage = 0;
      raf = requestAnimationFrame(tick);
    };

    const stop = () => {
      state.running = false;
      cancelAnimationFrame(raf);
    };

    // Shown again after a stop, the loop draws a fresh frame, so a
    // reduced-motion still comes back current too.
    const follow = () => {
      if (figuresSeen(followsCards)) start();
      else {
        // Only standing unseen makes the next frame a resumed one: a
        // restart for a new resetKey or a motion toggle is not a gap.
        state.stood = true;
        stop();
        step();
      }
    };

    // A reduced-motion toggle repaints one fresh static frame; turning it off
    // resumes the loop.
    const onMotionChange = () => {
      stop();
      follow();
    };

    const unbindSeen = onFiguresSeenChange(followsCards, follow);
    const unbindMotion = onReducedMotionChange(onMotionChange);
    follow();

    return () => {
      stop();
      state.mounted = false;
      unbindSeen();
      unbindMotion();
    };
  }, [resetKey, followsCards, paced]);

  return step;
}
