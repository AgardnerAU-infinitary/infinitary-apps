import type { BrowserWindow, MouseInputEvent, WebContents, WebFrameMain } from "electron";
import type { PreferenceSource } from "./windowSize";

/** A pointer drag shorter than this many pixels is a click, not a selection. */
const DRAG_PIXELS = 4;

/** The isolated world the window's own script runs in; no page script shares it. */
const READING_WORLD = 7301;

/** A read that takes longer than this is dropped: the gesture it belongs to is over. */
const READ_MS = 500;

export type Press = { x: number; y: number; clicks: number };

/** What the focused frame says after a gesture: selection events the person's own gesture made, and the words now selected. */
export type Reading = { changes: number; words: string };

/**
 * Whether a left-button release ends a pointer selection: the gesture made
 * the selection (so identical words selected again count, and an old
 * selection the gesture never touched does not), it holds words, and the
 * gesture was a drag or a second or third click.
 */
export function releaseSelects(press: Press, release: { x: number; y: number }, now: Reading) {
  // Blank space is no words: a double-click on empty room never replaces the clipboard.
  if (now.words.trim() === "" || now.changes === 0) return false;
  if (press.clicks >= 2) return true;
  return Math.hypot(release.x - press.x, release.y - press.y) >= DRAG_PIXELS;
}

/**
 * Installed in each frame when it loads, so it hears the press before any
 * handler of the page's. A first press of a click sequence starts counting
 * selection events the person's own gestures make (isTrusted); a second or
 * third click keeps counting. The main frame runs it in an isolated world,
 * so its page cannot forge what it reports.
 */
const SETUP = `
  const state = (globalThis.__copyOnSelect ??= (() => {
    const s = { changes: 0, started: false };
    const count = (event) => { if (event.isTrusted && s.started) s.changes += 1; };
    document.addEventListener("selectionchange", count, true);
    document.addEventListener("select", count, true);
    document.addEventListener("mousedown", (event) => {
      if (!event.isTrusted || event.button !== 0 || event.detail > 1) return;
      s.changes = 0;
      s.started = true;
    }, true);
    return s;
  })());`;

/**
 * Reads after a short wait, because the page queues its selection events as
 * tasks and the ones a gesture made must run before counting, and
 * names the words selected in a field or the document. A password field
 * reads as nothing, and so do the words of a field the person left, which the
 * document reports as a collapsed selection.
 */
const READ_SELECTION = `(async () => {${SETUP}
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
      const selection = getSelection();
      if (selection && !selection.isCollapsed) words = String(selection);
    }
  } catch {}
  return { changes: state.changes, words };
})()`;
// i18n-exempt: a script run in the page, read by no person
const INSTALL = `(() => {${SETUP} return true; })()`;

function key(frame: WebFrameMain): string {
  return `${frame.processId}:${frame.routingId}`;
}

function isReading(value: unknown): value is Reading {
  const v = value as Reading | null;
  return typeof v?.changes === "number" && typeof v.words === "string";
}

/**
 * The main frame runs in the isolated world. A card's body is a sandboxed
 * frame, which Electron gives no isolated world: it runs in the frame's own
 * world, where the page could answer for itself. Even then the copy is the
 * native one of the words really selected, after the person's own press and
 * release.
 */
async function run(contents: WebContents, frame: WebFrameMain, code: string): Promise<unknown> {
  try {
    if (frame === contents.mainFrame) {
      return await contents.executeJavaScriptInIsolatedWorld(READING_WORLD, [{ code }]);
    }
    return await frame.executeJavaScript(code);
  } catch {
    return null;
  }
}

async function read(contents: WebContents, frame: WebFrameMain): Promise<Reading | null> {
  const value = await Promise.race([
    run(contents, frame, READ_SELECTION),
    new Promise<null>((done) => setTimeout(() => done(null), READ_MS)),
  ]);
  return isReading(value) ? value : null;
}

/**
 * Copy on select (docs/copy-on-select.md): while the switch is on, letting go
 * of the pointer after selecting words copies them as the copy key would. It
 * hears only the person's own presses, so a card's script cannot start a copy.
 * Each release is bound to its own gesture: any newer input, blur or
 * navigation ends it, and the focused frame, the window and the switch are
 * checked again just before the copy.
 */
export function followCopyOnSelect(win: BrowserWindow, preferences: PreferenceSource): void {
  const contents = win.webContents;
  // One bit, seeded now and kept by the subscription: a press never reads the whole look.
  let on = preferences.get().appearance.copyOnSelect === true;
  const stop = preferences.subscribe((value) => {
    on = value.appearance.copyOnSelect === true;
  });
  win.once("closed", stop);
  const enabled = () => on;
  /** Counts the person's gestures and the events that end one; a release copies only while its own is current. */
  let gesture = 0;
  let press: Press | null = null;

  const end = () => {
    gesture += 1;
    press = null;
  };
  win.on("blur", end);
  contents.on("before-input-event", end);
  // Only the window's own page ends a gesture: cards drawing their frames navigate beside it.
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame) end();
  });
  contents.on("did-frame-finish-load", (_event, _isMain, processId, routingId) => {
    const frame = contents.mainFrame.framesInSubtree.find(
      (f) => f.processId === processId && f.routingId === routingId,
    );
    if (frame) void run(contents, frame, INSTALL);
  });

  // A frame the load event missed is set up while the pointer travels to its words, before any press.
  let installedAt = 0;
  contents.on("before-mouse-event", (_event, mouse: MouseInputEvent) => {
    if (mouse.type === "mouseMove" && enabled() && Date.now() - installedAt > 250) {
      installedAt = Date.now();
      for (const frame of contents.mainFrame.framesInSubtree) void run(contents, frame, INSTALL);
    }
    if (mouse.button !== "left") return;
    if (mouse.type === "mouseDown") {
      gesture += 1;
      press = enabled() ? { x: mouse.x, y: mouse.y, clicks: mouse.clickCount ?? 1 } : null;
      if (press) {
        const focused = contents.focusedFrame ?? contents.mainFrame;
        void run(contents, focused, INSTALL);
      }
      return;
    }
    if (mouse.type !== "mouseUp" || !press) return;
    const down = press;
    const mine = gesture;
    const release = { x: mouse.x, y: mouse.y };
    void (async () => {
      // The press moves focus into a card's frame as it lands, possibly after this release is heard: every frame is read, and the one focused once they answer is the one that counts.
      const frames = contents.mainFrame.framesInSubtree;
      const readings = await Promise.all(frames.map((frame) => read(contents, frame)));
      if (contents.isDestroyed() || win.isDestroyed() || mine !== gesture || !enabled()) return;
      const focused = contents.focusedFrame ?? contents.mainFrame;
      const now = readings[frames.findIndex((frame) => key(frame) === key(focused))];
      if (now && releaseSelects(down, release, now)) contents.copy();
    })();
  });
}
