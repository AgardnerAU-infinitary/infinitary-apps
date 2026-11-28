import type { BrowserWindow, MouseInputEvent, WebContents } from "electron";
import type { PreferenceSource } from "./windowSize";

/** A pointer drag shorter than this many pixels is a click, not a selection. */
const DRAG_PIXELS = 4;

/** The isolated world the window's own script runs in, in every frame; no page script shares it. */
const READING_WORLD = "copy-on-select";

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
 * Installed in each frame while the switch is on, so it hears the press
 * before any handler of the page's. A trusted press arms the frame and keeps
 * where the pointer went down; a trusted release keeps where it came up. The
 * first press of a click sequence also takes the selection as it stood and
 * counts the selection events until the frame is read. It runs in an
 * isolated world the window reaches through Chromium's own debugging
 * channel, in the main frame and in every card's sandboxed frame alike, so no
 * page script can reach its state or forge a press.
 */
// i18n-exempt: a script run in the page, read by no person
const SETUP = `
  const state = (globalThis.__copyOnSelect ??= (() => {
    const s = { id: Math.random().toString(36).slice(2) + Date.now().toString(36), changes: 0, armed: false, clicks: 1, base: null, at: 0, down: null, up: null, timer: 0 };
    const snap = () => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        return { field, start: field.selectionStart, end: field.selectionEnd };
      }
      const selection = getSelection();
      return { field: null, range: selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
    };
    s.moved = () => {
      const a = s.base;
      const b = snap();
      if (!a || a.field !== b.field) return true;
      if (a.field) return a.start !== b.start || a.end !== b.end;
      if (!a.range || !b.range) return a.range !== b.range;
      return a.range.compareBoundaryPoints(Range.START_TO_START, b.range) !== 0 ||
        a.range.compareBoundaryPoints(Range.END_TO_END, b.range) !== 0;
    };
    const blockOf = (node) => {
      let el = node.nodeType === 1 ? node : node.parentElement;
      while (el && getComputedStyle(el).display.startsWith("inline")) el = el.parentElement;
      return el;
    };
    s.attributed = () => {
      if (!s.down || !s.up) return false;
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        return document.elementFromPoint(s.down.x, s.down.y) === field && field.selectionStart !== field.selectionEnd;
      }
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
      const from = document.caretRangeFromPoint(s.down.x, s.down.y);
      const to = document.caretRangeFromPoint(s.up.x, s.up.y);
      if (!from || !to) return false;
      if (s.clicks <= 1) {
        const forward = from.compareBoundaryPoints(Range.START_TO_START, to) <= 0;
        const first = forward ? from : to;
        const last = forward ? to : from;
        const span = document.createRange();
        span.setStart(first.startContainer, first.startOffset);
        span.setEnd(last.startContainer, last.startOffset);
        return span.toString() === String(selection);
      }
      const range = selection.getRangeAt(0);
      const block = blockOf(from.startContainer);
      return !!block && range.isPointInRange(from.startContainer, from.startOffset) &&
        block.contains(range.startContainer) &&
        (block.contains(range.endContainer) || range.endOffset === 0);
    };
    const count = (event) => { if (event.isTrusted && s.armed) s.changes += 1; };
    const hear = [
      ["selectionchange", count],
      ["select", count],
      ["mousedown", (event) => {
        if (!event.isTrusted || event.button !== 0) return;
        clearTimeout(s.timer);
        if (event.detail <= 1) { s.changes = 0; s.base = snap(); }
        s.clicks = Math.max(event.detail, 1);
        s.down = { x: event.clientX, y: event.clientY };
        s.up = null;
        s.armed = true;
        s.at = Date.now();
      }],
      ["mouseup", (event) => {
        if (!event.isTrusted || event.button !== 0) return;
        s.up = { x: event.clientX, y: event.clientY };
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { s.armed = false; }, 400);
      }],
    ];
    for (const [type, handler] of hear) document.addEventListener(type, handler, true);
    s.dispose = () => {
      clearTimeout(s.timer);
      for (const [type, handler] of hear) document.removeEventListener(type, handler, true);
      delete globalThis.__copyOnSelect;
    };
    return s;
  })());`;

/**
 * The words a frame holds after a short wait, because the page queues its
 * selection events as tasks and the ones a gesture made must run before
 * counting. A frame the pointer never pressed in, or pressed in for another
 * gesture than the one asked about, answers with nothing and keeps its
 * arming. The one that did names its document, whether it holds focus itself
 * (not as the parent of a frame that does), whether the person's own pointer
 * made the selection (the words are the span between where it went down and
 * came up, or a word or paragraph under the click, or a field's own text), and
 * the words. A password field reads as nothing, and so do the words of a field
 * the person left, which the document reports as a collapsed selection.
 */
// i18n-exempt: a script run in the page, read by no person
const readSelection = (wall: number) => `(async () => {
  const state = globalThis.__copyOnSelect;
  const none = { armed: false, focus: false, doc: "", at: 0, changes: 0, words: "" };
  if (!state || !state.armed || state.at < ${wall} - 5 || state.at > ${wall} + 500) return none;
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
  const multi = state.clicks >= 2;
  const made = state.attributed() && (state.moved() || (multi && state.changes > 0));
  state.armed = false;
  return {
    armed: true,
    focus: document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement),
    doc: state.id,
    at: state.at,
    changes: made ? Math.max(state.changes, 1) : 0,
    words,
  };
})()`;
// i18n-exempt: a script run in the page, read by no person
const confirmSelection = (doc: string, at: number) =>
  `(() => { const s = globalThis.__copyOnSelect; return !!s && s.id === ${JSON.stringify(doc)} && s.at === ${at} && document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement); })()`;
// i18n-exempt: scripts run in the page, read by no person
const INSTALL = `(() => {${SETUP} })()`;
// i18n-exempt: a script run in the page, read by no person
const DISABLE = `(() => { globalThis.__copyOnSelect?.dispose(); })()`;

type Answer = Reading & { armed: boolean; focus: boolean; doc: string; at: number };

function isAnswer(value: unknown): value is Answer {
  const v = value as Answer | null;
  return (
    typeof v?.changes === "number" &&
    typeof v.words === "string" &&
    typeof v.armed === "boolean" &&
    typeof v.focus === "boolean" &&
    typeof v.doc === "string" &&
    typeof v.at === "number"
  );
}

/** A reading, and a check that the document it came from still holds the same press and focus. */
export type Taken = Reading & { confirm: () => Promise<boolean> };

type FrameTree = { frame: { id: string }; childFrames?: FrameTree[] };
const frameIds = (tree: FrameTree): string[] => [
  tree.frame.id,
  ...(tree.childFrames ?? []).flatMap(frameIds),
];

type TargetEvent = { sessionId?: string; targetInfo?: { type: string } };

/** A step that takes longer than this many milliseconds to close the reader is left behind. */
const CLOSE_MS = 300;

/**
 * The window's reach into the isolated world of every frame, through the
 * debugging channel Electron gives the window's own process, attached only
 * while the switch is on. Electron's frame object runs script in a frame's own
 * world alone, where the page could answer for itself. A card's frame lives
 * in a process of its own, so each such frame is attached as a target of its
 * own, paused until the script is in; any other target (a worker) is let go.
 */
class FrameReader {
  private attached = false;
  private readonly sessions = new Set<string>();
  private closing: Promise<void> = Promise.resolve();
  private listen: ((event: unknown, method: string, params: TargetEvent) => void) | null = null;

  constructor(private readonly contents: WebContents) {}

  /** Whether the channel is up; false after a detach the window did not ask for. */
  get ready(): boolean {
    return this.attached;
  }

  private send(method: string, params?: object, session?: string): Promise<unknown> {
    return this.contents.debugger.sendCommand(method, params, session);
  }

  private async arm(session?: string): Promise<void> {
    await this.send("Page.enable", undefined, session);
    await this.send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: INSTALL, worldName: READING_WORLD, runImmediately: true },
      session,
    );
    await this.send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      session,
    );
  }

  private onTarget(method: string, params: TargetEvent): void {
    const session = params.sessionId;
    if (!session) return;
    if (method === "Target.detachedFromTarget") {
      this.sessions.delete(session);
      return;
    }
    if (method !== "Target.attachedToTarget") return;
    const resume = () => this.send("Runtime.runIfWaitingForDebugger", undefined, session);
    if (params.targetInfo?.type !== "iframe") {
      void resume()
        .then(() => this.send("Target.detachFromTarget", { sessionId: session }))
        .catch(() => {});
      return;
    }
    this.sessions.add(session);
    // A frame paused at its start always resumes, armed or not.
    void this.arm(session)
      .catch(() => this.sessions.delete(session))
      .then(resume)
      .catch(() => {});
  }

  /** Arms every frame now and every frame loaded later; false when the channel is taken. */
  async start(): Promise<boolean> {
    await this.closing;
    if (this.attached) return true;
    const channel = this.contents.debugger;
    if (this.contents.isDestroyed() || channel.isAttached()) return false;
    const listen = (_event: unknown, method: string, params: TargetEvent) =>
      this.onTarget(method, params);
    try {
      channel.attach("1.3");
      this.attached = true;
      this.listen = listen;
      channel.on("message", listen);
      channel.once("detach", () => this.release());
      await this.arm();
      return true;
    } catch {
      await this.stop();
      return false;
    }
  }

  private release(): void {
    this.attached = false;
    this.sessions.clear();
    const listen = this.listen;
    this.listen = null;
    try {
      if (listen) this.contents.debugger.removeListener("message", listen);
    } catch {
      // The window is already gone with its listeners.
    }
  }

  /**
   * Opting out. Reads stop at once; every document is told to remove its
   * script, for a bounded moment, and the channel is let go whatever a
   * stalled renderer answers. Switching on again installs a fresh script.
   */
  stop(): Promise<void> {
    if (!this.attached) return this.closing;
    this.attached = false;
    const sessions = [undefined, ...this.sessions];
    this.sessions.clear();
    this.closing = (async () => {
      const quiet = Promise.all(
        sessions.map((session) => this.everyFrame(session, DISABLE).catch(() => {})),
      );
      await Promise.race([quiet, new Promise((done) => setTimeout(done, CLOSE_MS))]);
      try {
        if (!this.contents.isDestroyed() && this.contents.debugger.isAttached()) {
          this.contents.debugger.detach();
        }
      } catch {
        // A window already closing has nothing left to detach.
      }
      this.release();
    })();
    return this.closing;
  }

  /** Runs a script in the reading world of every frame of a target, handing each result on as it arrives. */
  private async everyFrame(
    session: string | undefined,
    expression: string,
    each?: (value: unknown, run: (expression: string) => Promise<unknown>) => void,
  ): Promise<void> {
    const tree = (await this.send("Page.getFrameTree", undefined, session)) as {
      frameTree: FrameTree;
    };
    await Promise.all(
      frameIds(tree.frameTree).map(async (frameId) => {
        try {
          const world = (await this.send(
            "Page.createIsolatedWorld",
            { frameId, worldName: READING_WORLD },
            session,
          )) as { executionContextId: number };
          const run = async (script: string) => {
            const result = (await this.send(
              "Runtime.evaluate",
              {
                expression: script,
                contextId: world.executionContextId,
                awaitPromise: true,
                returnByValue: true,
              },
              session,
            )) as { result?: { value?: unknown } };
            return result.result?.value;
          };
          each?.(await run(expression), run);
        } catch {
          // A frame that went away or answers slowly never holds the others back.
        }
      }),
    );
  }

  /**
   * What the document the pointer pressed in for the gesture begun at
   * `wall` reports, once the page has run the selection events the gesture
   * queued: only a frame armed by that press, holding focus itself (where
   * native Copy acts), answers, and the first to do so decides without
   * waiting for the others. Null when none does by the deadline. `confirm`
   * asks that same document again just before the copy.
   */
  read(wall: number): Promise<Taken | null> {
    if (!this.attached) return Promise.resolve(null);
    return new Promise((resolve) => {
      let open = true;
      const finish = (taken: Taken | null) => {
        if (!open) return;
        open = false;
        clearTimeout(deadline);
        resolve(taken);
      };
      const deadline = setTimeout(() => finish(null), READ_MS);
      const all = Promise.all(
        [undefined, ...this.sessions].map((session) =>
          this.everyFrame(session, readSelection(wall), (value, run) => {
            if (!isAnswer(value) || !value.armed || !value.focus) return;
            finish({
              changes: value.changes,
              words: value.words,
              confirm: async () =>
                this.attached && (await run(confirmSelection(value.doc, value.at))) === true,
            });
          }).catch(() => {}),
        ),
      );
      void all.then(() => finish(null));
    });
  }
}

/** How long after a release the focused frame is chosen: the press moves focus into a card's frame as it lands. */
const SETTLE_MS = 40;

/**
 * One pointer gesture at a time. A release takes its press once, and it is
 * still its own only while no later press, key, blur or opt-out has come
 * and the frame it reads has not navigated since the press.
 */
export class Gesture {
  private epoch = 0;
  private clock = 0;
  private down: { press: Press; at: number; wall: number } | null = null;
  private readonly navigated = new Map<string, number>();

  /** Anything that supersedes the gesture in progress. */
  end(): void {
    this.epoch += 1;
    this.down = null;
  }

  /** A press of the left button, or none to record a press of another button or one while off. */
  press(press: Press | null): void {
    this.end();
    if (!press) return;
    this.clock += 1;
    this.down = { press, at: this.clock, wall: Date.now() };
  }

  navigate(frame: string): void {
    this.clock += 1;
    this.navigated.set(frame, this.clock);
  }

  /** The left button's release takes its press, once. */
  release(): { press: Press; at: number; wall: number; epoch: number } | null {
    const down = this.down;
    this.down = null;
    return down ? { ...down, epoch: this.epoch } : null;
  }

  /** Whether a taken release is still its own, for a read of `frame`. */
  holds(taken: { at: number; epoch: number }, frame: string): boolean {
    return taken.epoch === this.epoch && (this.navigated.get(frame) ?? 0) < taken.at;
  }
}

/**
 * Copy on select (docs/copy-on-select.md): while the switch is on, letting go
 * of the pointer after selecting words copies them as the copy key would. It
 * hears only the person's own presses, so a card's script cannot start a copy.
 * Each release is bound to its own gesture (`Gesture`) and reads only the
 * frame focused once the press has landed; the window, the switch and the
 * frame are checked again just before the copy.
 */
export function followCopyOnSelect(win: BrowserWindow, preferences: PreferenceSource): void {
  const contents = win.webContents;
  const gesture = new Gesture();
  const reader = new FrameReader(contents);
  // One bit, seeded now and kept by the subscription: a press never reads the whole look.
  let on = preferences.get().appearance.copyOnSelect === true;
  if (on) void reader.start();
  const stop = preferences.subscribe((value) => {
    const next = value.appearance.copyOnSelect === true;
    if (next !== on) {
      gesture.end();
      if (next) void reader.start();
      else void reader.stop();
    }
    on = next;
  });
  win.once("closed", () => {
    stop();
    void reader.stop();
  });
  win.on("blur", () => gesture.end());
  contents.on("before-input-event", () => gesture.end());
  contents.on("did-frame-navigate", (_event, _url, _code, _text, _isMain, processId, routingId) =>
    gesture.navigate(`${processId}:${routingId}`),
  );
  contents.on("before-mouse-event", (_event, mouse: MouseInputEvent) => {
    if (mouse.type === "mouseDown") {
      const left = mouse.button === "left" && on;
      // A channel that dropped without the window asking is taken up again while the switch is on.
      if (left && !reader.ready) void reader.start();
      gesture.press(left ? { x: mouse.x, y: mouse.y, clicks: mouse.clickCount ?? 1 } : null);
      return;
    }
    if (mouse.type !== "mouseUp" || mouse.button !== "left") return;
    const taken = gesture.release();
    if (!taken) return;
    const release = { x: mouse.x, y: mouse.y };
    void (async () => {
      await new Promise((done) => setTimeout(done, SETTLE_MS));
      if (contents.isDestroyed() || win.isDestroyed()) return;
      const target = contents.focusedFrame ?? contents.mainFrame;
      const frame = `${target.processId}:${target.routingId}`;
      if (!on || !gesture.holds(taken, frame)) return;
      const now = await reader.read(taken.wall);
      if (!now || contents.isDestroyed() || win.isDestroyed()) return;
      const still = contents.focusedFrame ?? contents.mainFrame;
      if (!on || `${still.processId}:${still.routingId}` !== frame || !gesture.holds(taken, frame))
        return;
      if (!releaseSelects(taken.press, release, now)) return;
      // The document that answered must still hold this press and focus as the copy is made.
      if (!(await now.confirm()) || !on || contents.isDestroyed() || win.isDestroyed()) return;
      const last = contents.focusedFrame ?? contents.mainFrame;
      if (`${last.processId}:${last.routingId}` !== frame || !gesture.holds(taken, frame)) return;
      contents.copy();
    })();
  });
}
