import { useCallback, useEffect, useRef } from "react";
import { usePresence } from "../ambient/presence";
import { characterBehindCards, onCharacterBehindCardsChange } from "./behindCards";
import { onReducedMotionChange, prefersReducedMotion } from "./reducedMotion";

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
 * scene or a fidget plays"). A running loop draws no closer than
 * `REST_FRAME_MS` while no one holds the full pace, and no closer than
 * `FULL_FRAME_MS` while one does. Each gap sits under its period, so a 60,
 * 104, 120 or 144 Hz display lands on a whole number of refreshes near 30
 * and 60 frames a second, and a held scene on a fast display stays at 60
 * instead of following the display. Stage time is read from the real frame
 * time (./stageClock.ts), so a skipped frame changes no speed.
 */
export const REST_FRAME_MS = 27;
export const FULL_FRAME_MS = 13;

/** A hold the holder renews on every frame it draws, so it lapses a few frames after its reason ends. */
export const FRAME_HOLD_MS = 250;

const paceHolds = new Map<string, number>();

/** Holds the full pace for `ms` from `now` (0 lets go). Holders are named, so one's let-go keeps another's. */
export function holdFullPace(holder: string, ms: number, now = performance.now()): void {
  if (ms <= 0) paceHolds.delete(holder);
  else paceHolds.set(holder, now + ms);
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
    /** The frame time of the last frame drawn, null after a start. */
    let drawn: number | null = null;

    const tick = (now: number) => {
      if (
        paced &&
        drawn !== null &&
        now - drawn < (fullPaceHeld(now) ? FULL_FRAME_MS : REST_FRAME_MS)
      ) {
        raf = requestAnimationFrame(tick);
        return;
      }
      drawn = now;
      const resumed = state.stood;
      state.stood = false;
      frameRef.current(now, true, resumed);
      if (state.running && !prefersReducedMotion()) {
        raf = requestAnimationFrame(tick);
      }
    };

    const start = () => {
      if (state.running) return;
      state.running = true;
      drawn = null;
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
