import type { SettingsArrival } from "@shared/settingsWindow";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";

export type Box = { x: number; y: number; width: number; height: number };

/** How wide the Settings window opens: no less than the smallest window the app makes. */
export const SETTINGS_WINDOW_WIDTH = SMALLEST_WINDOW.width;
export const SETTINGS_WINDOW_HEIGHT = 760;
/** How far over the main window the Settings window sits when neither side has room. */
const OVERLAP_STEP = 40;

/**
 * Where Settings first opens (docs/settings-window.md, "Where it opens"):
 * beside the main window, on the side of it with more room on its display,
 * the window's height. Where neither side has room for its width, which is never
 * less than the window's own minimum (`SMALLEST_WINDOW`), it sits over
 * the main window's corner, inside the display, so nothing opens off screen.
 */
export function placeBeside(main: Box, workArea: Box): Box {
  const height = Math.min(SETTINGS_WINDOW_HEIGHT, workArea.height);
  const y = Math.min(Math.max(main.y, workArea.y), workArea.y + workArea.height - height);
  const left = main.x - workArea.x;
  const right = workArea.x + workArea.width - (main.x + main.width);
  const room = Math.max(left, right);
  if (room >= SETTINGS_WINDOW_WIDTH) {
    const width = SETTINGS_WINDOW_WIDTH;
    const x = right >= left ? main.x + main.width : main.x - width;
    return { x, y, width, height };
  }
  const width = Math.min(SETTINGS_WINDOW_WIDTH, workArea.width);
  const x = Math.min(
    Math.max(main.x + OVERLAP_STEP, workArea.x),
    workArea.x + workArea.width - width,
  );
  return { x, y, width, height };
}

/**
 * The smallest the Settings window may be made on this display: the app's smallest window, or
 * the whole work area where that is smaller, so its close control can never lie off screen.
 */
export function settingsMinimum(workArea: Box): { width: number; height: number } {
  return {
    width: Math.min(SMALLEST_WINDOW.width, workArea.width),
    height: Math.min(SMALLEST_WINDOW.height, workArea.height),
  };
}

/**
 * Where a window left on a display that has changed since stays reachable:
 * inside the display's work area, no larger than it.
 */
export function keepReachable(box: Box, workArea: Box): Box {
  const width = Math.min(box.width, workArea.width);
  const height = Math.min(box.height, workArea.height);
  return {
    x: Math.min(Math.max(box.x, workArea.x), workArea.x + workArea.width - width),
    y: Math.min(Math.max(box.y, workArea.y), workArea.y + workArea.height - height),
    width,
    height,
  };
}

/**
 * The one Settings window's slot: at most one window exists, and an arrival
 * that comes before its page asks for it waits here until the page takes it.
 */
export class SettingsWindowSlot<W> {
  private current: W | null = null;
  private waiting: SettingsArrival | null = null;

  window(): W | null {
    return this.current;
  }

  made(win: W, arrival: SettingsArrival): void {
    this.current = win;
    this.waiting = arrival;
  }

  /** The arrival waiting for the page, left in place for a page that starts twice. */
  peek(): SettingsArrival | undefined {
    return this.waiting ?? undefined;
  }

  /** The arrival waiting for the page, dropped: a later one, a reload or the close replaces it. */
  take(): SettingsArrival | undefined {
    const arrival = this.waiting ?? undefined;
    this.waiting = null;
    return arrival;
  }

  /** An arrival for the open window that its page has not taken: the newest replaces it. */
  hold(arrival: SettingsArrival): void {
    this.waiting = arrival;
  }

  gone(win: W): void {
    if (this.current !== win) return;
    this.current = null;
    this.waiting = null;
  }
}
