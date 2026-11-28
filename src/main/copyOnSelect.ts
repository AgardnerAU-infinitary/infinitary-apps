import type { BrowserWindow, MouseInputEvent, WebContents } from "electron";
import type { PreferenceSource } from "./windowSize";

/** A pointer drag shorter than this many pixels is a click, not a selection. */
const DRAG_PIXELS = 4;

/** The isolated world the window's own script runs in, in every frame; no page script shares it. */
const READING_WORLD = "copy-on-select";

/** The function the window's script calls, in its own world only, when a trusted release lands. */
const BINDING = "__copyOnSelectReleased";

/**
 * How long after the window's own pointer release a document may still report the press that began
 * it: the renderer takes input after the window has seen it. A newer press ends the gesture first,
 * so a report this far out can never belong to a later one.
 */
const INPUT_LAG_MS = 250;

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
  return mayBeSelection(press, release);
}

/** Whether the pointer's own travel and clicks could have made a selection; a plain click never reads a frame. */
export function mayBeSelection(press: Press, release: { x: number; y: number }): boolean {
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
  globalThis.__copyOnSelect?.dispose();
  const state = (globalThis.__copyOnSelect = (() => {
    const s = { id: Math.random().toString(36).slice(2) + Date.now().toString(36), changes: 0, armed: false, clicks: 1, base: null, at: 0, upAt: 0, down: null, up: null, from: null, to: null, downEl: null, atUp: null, read: null, timer: 0 };
    const snap = () => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        return { field, start: field.selectionStart, end: field.selectionEnd };
      }
      const selection = getSelection();
      return { field: null, range: selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
    };
    const differs = (a, b) => {
      if (!a || !b || a.field !== b.field) return true;
      if (a.field) return a.start !== b.start || a.end !== b.end;
      if (!a.range || !b.range) return a.range !== b.range;
      return a.range.compareBoundaryPoints(Range.START_TO_START, b.range) !== 0 ||
        a.range.compareBoundaryPoints(Range.END_TO_END, b.range) !== 0;
    };
    s.snap = snap;
    s.differs = differs;
    s.moved = () => differs(s.base, snap());
    s.words = () => {
      try {
        const field = document.activeElement;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          const { selectionStart: a, selectionEnd: b } = field;
          return field.type !== "password" && a !== null && b !== null && a !== b ? field.value.slice(a, b) : "";
        }
        const selection = getSelection();
        return selection && !selection.isCollapsed ? String(selection) : "";
      } catch { return ""; }
    };
    const blockOf = (node) => {
      let el = node.nodeType === 1 ? node : node.parentElement;
      while (el && getComputedStyle(el).display.startsWith("inline")) el = el.parentElement;
      return el;
    };
    // Two positions are the same spot when nothing but blank space lies between them.
    const sameSpot = (an, ao, bn, bo) => {
      const at = document.createRange();
      at.setStart(an, ao);
      at.collapse(true);
      const side = at.comparePoint(bn, bo);
      if (side === 0) return true;
      const gap = document.createRange();
      if (side < 0) { gap.setStart(bn, bo); gap.setEnd(an, ao); } else { gap.setStart(an, ao); gap.setEnd(bn, bo); }
      return gap.toString().trim() === "";
    };
    // Whether the person's own pointer made the selection: the one that stood as the release began
    // (before any page handler of that event ran) is still the one standing, and it is what the
    // press and release points, kept as they happened, and the click count would select.
    s.attributed = () => {
      if (!s.down || !s.up || !s.from || !s.to || !s.atUp) return false;
      if (differs(s.atUp, snap())) return false;
      const dragged = Math.hypot(s.up.x - s.down.x, s.up.y - s.down.y) >= ${DRAG_PIXELS};
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        if (s.downEl !== field || field.selectionStart === field.selectionEnd) return false;
        if (s.clicks <= 1 || dragged) return true;
        const text = field.value.slice(field.selectionStart, field.selectionEnd);
        if (s.clicks === 2) return text.trim() !== "" && !/\\s/.test(text.trim());
        return field instanceof HTMLInputElement ? text === field.value : !text.trim().includes("\\n");
      }
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
      const range = selection.getRangeAt(0);
      if (s.clicks <= 1) {
        const forward = s.from.compareBoundaryPoints(Range.START_TO_START, s.to) <= 0;
        const first = forward ? s.from : s.to;
        const last = forward ? s.to : s.from;
        return sameSpot(range.startContainer, range.startOffset, first.startContainer, first.startOffset) &&
          sameSpot(range.endContainer, range.endOffset, last.startContainer, last.startOffset);
      }
      const block = blockOf(s.from.startContainer);
      if (!block || !range.isPointInRange(s.from.startContainer, s.from.startOffset)) return false;
      if (!block.contains(range.startContainer) || !(block.contains(range.endContainer) || range.endOffset === 0)) return false;
      if (dragged) return range.isPointInRange(s.to.startContainer, s.to.startOffset);
      const text = String(selection).trim();
      if (s.clicks === 2) return text !== "" && !/\\s/.test(text);
      const whole = document.createRange();
      whole.selectNodeContents(block);
      return text === String(whole).trim();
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
        s.from = document.caretRangeFromPoint(event.clientX, event.clientY);
        s.downEl = document.elementFromPoint(event.clientX, event.clientY);
        s.up = null;
        s.to = null;
        s.atUp = null;
        s.upAt = 0;
        s.armed = true;
        s.at = Date.now();
      }],
      ["mouseup", (event) => {
        if (!event.isTrusted || event.button !== 0 || !s.armed) return;
        s.up = { x: event.clientX, y: event.clientY };
        s.to = document.caretRangeFromPoint(event.clientX, event.clientY);
        s.atUp = snap();
        s.upAt = Date.now();
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { s.armed = false; }, 400);
        try { globalThis.${BINDING}?.(JSON.stringify({ doc: s.id, at: s.at, clicks: s.clicks })); } catch {}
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
const readSelection = (wall: number, until: number) => `(async () => {
  const state = globalThis.__copyOnSelect;
  const none = { armed: false, focus: false, doc: "", at: 0, up: 0, changes: 0, words: "" };
  if (!state || !state.armed || state.at < ${wall} - 5 || state.at > ${until} || state.upAt === 0) return none;
  await new Promise((done) => setTimeout(done, 30));
  if (globalThis.__copyOnSelect !== state || !state.armed) return none;
  const words = state.words();
  const multi = state.clicks >= 2;
  const made = state.attributed() && (state.moved() || (multi && state.changes > 0));
  state.armed = false;
  state.read = state.snap();
  return {
    armed: true,
    focus: document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement),
    doc: state.id,
    at: state.at,
    up: state.upAt,
    changes: made ? Math.max(state.changes, 1) : 0,
    words,
  };
})()`;
// i18n-exempt: a script run in the page, read by no person
const confirmSelection = (doc: string, at: number, up: number, words: string) =>
  `(() => { const s = globalThis.__copyOnSelect; return !!s && s.id === ${JSON.stringify(doc)} && s.at === ${at} && s.upAt === ${up} && document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement) && !s.differs(s.read, s.snap()) && s.words() === ${JSON.stringify(words)}; })()`;
// i18n-exempt: scripts run in the page, read by no person
const INSTALL = `(() => {${SETUP} })()`;
// i18n-exempt: a script run in the page, read by no person
const DISABLE = `(() => { globalThis.__copyOnSelect?.dispose(); })()`;

type Answer = Reading & { armed: boolean; focus: boolean; doc: string; at: number; up: number };

function isAnswer(value: unknown): value is Answer {
  const v = value as Answer | null;
  return (
    typeof v?.changes === "number" &&
    typeof v.words === "string" &&
    typeof v.armed === "boolean" &&
    typeof v.focus === "boolean" &&
    typeof v.doc === "string" &&
    typeof v.at === "number" &&
    typeof v.up === "number"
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

/** A trusted release, as the window's own script in one document reported it. */
type Arm = {
  session: string | undefined;
  context: number;
  doc: string;
  at: number;
  clicks: number;
};
type BindingEvent = { name?: string; payload?: string; executionContextId?: number };

const ARMS_KEPT = 8;

/** The outcome of `work`, or undefined once `ms` pass or it fails: a stalled renderer never holds a copy. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), Math.max(0, ms));
  });
  try {
    return await Promise.race([work.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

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
  private listen:
    | ((event: unknown, method: string, params: object, session?: string) => void)
    | null = null;
  private arms: Arm[] = [];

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

  /**
   * Opens the way for a document's report of a release. Done once a paused
   * frame has resumed, because asking for the Runtime domain while it waits
   * can leave its first draw undone.
   */
  private async hear(session?: string): Promise<void> {
    await this.send("Runtime.enable", undefined, session);
    await this.send(
      "Runtime.addBinding",
      { name: BINDING, executionContextName: READING_WORLD },
      session,
    );
  }

  /** A document's own report that a trusted release landed in it: the only document a read then asks. */
  private onBinding(params: BindingEvent, session: string | undefined): void {
    if (params.name !== BINDING || typeof params.executionContextId !== "number") return;
    try {
      const said = JSON.parse(params.payload ?? "") as {
        doc?: unknown;
        at?: unknown;
        clicks?: unknown;
      };
      if (
        typeof said.doc !== "string" ||
        typeof said.at !== "number" ||
        typeof said.clicks !== "number"
      )
        return;
      this.arms = [
        ...this.arms,
        // The main frame's messages carry an empty session, which a command refuses.
        {
          session: session || undefined,
          context: params.executionContextId,
          doc: said.doc,
          at: said.at,
          clicks: said.clicks,
        },
      ].slice(-ARMS_KEPT);
    } catch {
      // A report that does not parse is no release.
    }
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
      .then(() => this.hear(session))
      .catch(() => {});
  }

  /** Arms every frame now and every frame loaded later; false when the channel is taken. */
  async start(): Promise<boolean> {
    await this.closing;
    if (this.attached) return true;
    const channel = this.contents.debugger;
    if (this.contents.isDestroyed() || channel.isAttached()) return false;
    const listen = (_event: unknown, method: string, params: object, session?: string) => {
      if (method === "Runtime.bindingCalled") this.onBinding(params as BindingEvent, session);
      else this.onTarget(method, params as TargetEvent);
    };
    try {
      channel.attach("1.3");
      this.attached = true;
      this.listen = listen;
      channel.on("message", listen);
      channel.once("detach", () => this.release());
      await this.arm();
      await this.hear();
      return true;
    } catch {
      await this.stop();
      return false;
    }
  }

  private release(): void {
    this.attached = false;
    this.sessions.clear();
    this.arms = [];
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
    this.arms = [];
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

  /** Runs a script in the reading world of every frame of a target; used to take the script out. */
  private async everyFrame(session: string | undefined, expression: string): Promise<void> {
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
          await this.send(
            "Runtime.evaluate",
            { expression, contextId: world.executionContextId, awaitPromise: true },
            session,
          );
        } catch {
          // A frame that went away or answers slowly never holds the others back.
        }
      }),
    );
  }

  /**
   * What the one document that reported the release of the gesture begun at
   * `wall` and let go at `until` says, once the page has run the selection
   * events the gesture queued: it must hold focus itself (where native Copy
   * acts) and be armed by that very press. No other document is asked, and one
   * deadline bounds the wait, the read and `confirm`, which asks the same
   * document again just before the copy whether the selection still stands.
   */
  async read(wall: number, until: number, clicks: number): Promise<Taken | null> {
    const end = Date.now() + READ_MS;
    const left = () => end - Date.now();
    let arm: Arm | undefined;
    while (this.attached && left() > 0) {
      // The press nearest this gesture's own, never a later one still in flight.
      arm = this.arms
        .filter((a) => a.clicks === clicks && a.at >= wall - 5 && a.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (arm) break;
      await new Promise((done) => setTimeout(done, 10));
    }
    if (!arm || !this.attached) return null;
    const chosen = arm;
    const run = async (expression: string): Promise<unknown> => {
      if (!this.attached) return undefined;
      const answered = await within(
        this.send(
          "Runtime.evaluate",
          { expression, contextId: chosen.context, awaitPromise: true, returnByValue: true },
          chosen.session,
        ) as Promise<{ result?: { value?: unknown } }>,
        left(),
      );
      return answered?.result?.value;
    };
    const value = await run(readSelection(wall, until));
    if (!isAnswer(value) || !value.armed || !value.focus) return null;
    if (value.doc !== chosen.doc || value.at !== chosen.at) return null;
    return {
      changes: value.changes,
      words: value.words,
      confirm: async () =>
        this.attached &&
        (await run(confirmSelection(value.doc, value.at, value.up, value.words))) === true,
    };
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
    // A plain click never selects words, so it never reads a frame.
    if (!mayBeSelection(taken.press, release)) return;
    const until = Date.now() + INPUT_LAG_MS;
    void (async () => {
      await new Promise((done) => setTimeout(done, SETTLE_MS));
      if (contents.isDestroyed() || win.isDestroyed()) return;
      const target = contents.focusedFrame ?? contents.mainFrame;
      const frame = `${target.processId}:${target.routingId}`;
      if (!on || !gesture.holds(taken, frame)) return;
      const now = await reader.read(taken.wall, until, taken.press.clicks);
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
