import type { SettingsArrival } from "@shared/settingsWindow";

export type Box = { x: number; y: number; width: number; height: number };

/** How wide the Settings window opens, and the least width worth placing beside the main window. */
export const SETTINGS_WINDOW_WIDTH = 960;
export const SETTINGS_WINDOW_HEIGHT = 760;
const LEAST_BESIDE = 560;
/** How far over the main window the Settings window sits when neither side has room. */
const OVERLAP_STEP = 40;

/**
 * Where Settings first opens (docs/settings-window.md, "Where it opens"):
 * beside the main window, on the side of it with more room on its display,
 * the window's height. Where neither side has `LEAST_BESIDE`, it sits over
 * the main window's corner, inside the display, so nothing opens off screen.
 */
export function placeBeside(main: Box, workArea: Box): Box {
  const height = Math.min(SETTINGS_WINDOW_HEIGHT, workArea.height);
  const y = Math.min(Math.max(main.y, workArea.y), workArea.y + workArea.height - height);
  const left = main.x - workArea.x;
  const right = workArea.x + workArea.width - (main.x + main.width);
  const room = Math.max(left, right);
  if (room >= LEAST_BESIDE) {
    const width = Math.min(SETTINGS_WINDOW_WIDTH, room);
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

  /** The arrival the page has not taken yet, handed over once. */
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
