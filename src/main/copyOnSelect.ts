import type { BrowserWindow, MouseInputEvent, WebContents, WebFrameMain } from "electron";

/** A pointer drag shorter than this many pixels is a click, not a selection. */
const DRAG_PIXELS = 4;

/** The isolated world the window's own reading script runs in; no page script shares it. */
const READING_WORLD = 7301;

export type Press = { x: number; y: number; clicks: number };

/** What one frame says at a moment: how many selections the person's own gestures made, and the words now selected. */
export type Reading = { changes: number; words: string };

/**
 * Whether a left-button release ends a pointer selection in the focused
 * frame: the frame's selection was made anew since the press (so identical
 * words selected again count, and an old selection a focus move left behind
 * does not), it holds words, and the gesture was a drag or a second or third
 * click.
 */
export function releaseSelects(
  press: Press,
  release: { x: number; y: number },
  before: Reading | undefined,
  now: Reading,
) {
  // Blank space is no words: a double-click on empty room never replaces the clipboard.
  if (now.words.trim() === "") return false;
  if (before === undefined || now.changes === before.changes) return false;
  if (press.clicks >= 2) return true;
  return Math.hypot(release.x - press.x, release.y - press.y) >= DRAG_PIXELS;
}

/**
 * Run in the window's own isolated world, so a page cannot forge what it
 * reports: counts only selection events the person's own gestures made
 * (isTrusted), and reads the field's or document's selected words. A
 * password field reads as nothing.
 */
const READ_SELECTION = `(async () => {
  const state = (globalThis.__copyOnSelect ??= (() => {
    const s = { changes: 0 };
    const count = (event) => { if (event.isTrusted) s.changes += 1; };
    document.addEventListener("selectionchange", count, true);
    document.addEventListener("select", count, true);
    return s;
  })());
  // The page queues its selectionchange events as tasks: let those already queued run before counting.
  await new Promise((done) => setTimeout(done, 30));
  let words = "";
  try {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      const { selectionStart: start, selectionEnd: end } = field;
      if (field.type !== "password" && start !== null && end !== null && start !== end) {
        words = field.value.slice(start, end);
      }
    } else {
      words = String(getSelection() ?? "");
    }
  } catch {}
  return { changes: state.changes, words };
})()`;

function key(frame: WebFrameMain): string {
  return `${frame.processId}:${frame.routingId}`;
}

function isReading(value: unknown): value is Reading {
  const v = value as Reading | null;
  return typeof v?.changes === "number" && typeof v.words === "string";
}

/**
 * The main frame reads in the isolated world. A card's body is a sandboxed
 * frame, which Electron gives no isolated world: it is read in the frame's own
 * world, where the page could answer for itself. Even then the copy is the
 * native one of the words really selected, and only after the person's own
 * press and release.
 */
async function read(contents: WebContents, frame: WebFrameMain): Promise<Reading | null> {
  try {
    if (frame === contents.mainFrame) {
      const value: unknown = await contents.executeJavaScriptInIsolatedWorld(READING_WORLD, [
        { code: READ_SELECTION },
      ]);
      return isReading(value) ? value : null;
    }
    const value: unknown = await frame.executeJavaScript(READ_SELECTION);
    return isReading(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Copy on select (docs/copy-on-select.md): while the switch is on, letting go
 * of the pointer after selecting words copies them as the copy key would. It
 * hears only the person's own presses, so a card's script cannot start a copy.
 */
export function followCopyOnSelect(win: BrowserWindow, enabled: () => boolean): void {
  const contents = win.webContents;
  /** Each frame's reading at the first press of the current click sequence, read once the press is heard. */
  let baseline: Promise<Map<string, Reading>> = Promise.resolve(new Map());
  /** Each frame's reading at the last release, which is settled before the next sequence's first press. */
  let released = new Map<string, Reading>();
  let sequenceStart = released;
  let press: Press | null = null;

  const readAll = async () => {
    const frames = contents.mainFrame.framesInSubtree;
    const found = await Promise.all(
      frames.map(async (frame) => [key(frame), await read(contents, frame)] as const),
    );
    return new Map(found.filter((entry): entry is [string, Reading] => entry[1] !== null));
  };

  contents.on("before-mouse-event", (_event, mouse: MouseInputEvent) => {
    if (mouse.button !== "left") return;
    if (mouse.type === "mouseDown") {
      if (!enabled()) {
        press = null;
        return;
      }
      const clicks = mouse.clickCount ?? 1;
      // A second or third click selects as it lands, before a read of the press could run: its baseline is the last release before the sequence began.
      if (clicks < 2) {
        baseline = readAll();
        sequenceStart = released;
      }
      press = { x: mouse.x, y: mouse.y, clicks };
      return;
    }
    if (mouse.type !== "mouseUp" || !press) return;
    const down = press;
    press = null;
    const release = { x: mouse.x, y: mouse.y };
    const pressed = down.clicks >= 2 ? Promise.resolve(sequenceStart) : baseline;
    void (async () => {
      const [before, readings] = await Promise.all([pressed, readAll()]);
      released = readings;
      const focused = key(contents.focusedFrame ?? contents.mainFrame);
      const now = readings.get(focused);
      if (contents.isDestroyed() || !enabled() || !now) return;
      if (releaseSelects(down, release, before.get(focused), now)) contents.copy();
    })();
  });
}
