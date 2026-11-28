import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  copySelection,
  FrameReader,
  Gesture,
  INSTALL,
  mayBeSelection,
  releaseSelects,
} from "./copyOnSelect";

// Intent: the approved plan (INA-32) copies only a selection the person's own gesture made.
const at = { x: 100, y: 100 };
const far = { x: 220, y: 104 };

describe("mayBeSelection", () => {
  it("reads no frame for a plain click, and does for a drag or a second click", () => {
    expect(mayBeSelection({ ...at, clicks: 1 }, { x: 102, y: 101 })).toBe(false);
    expect(mayBeSelection({ ...at, clicks: 1 }, far)).toBe(true);
    expect(mayBeSelection({ ...at, clicks: 2 }, at)).toBe(true);
  });
});

describe("releaseSelects", () => {
  it("copies a drag that made a selection", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, true)).toBe(true);
  });

  it("copies nothing when a drag leaves an old selection the gesture never touched", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, false)).toBe(false);
  });

  it("copies a double-click and a triple-click that selected", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, true)).toBe(true);
    expect(releaseSelects({ ...at, clicks: 3 }, at, true)).toBe(true);
  });

  it("copies nothing for a multi-click on something that selects no new words", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, false)).toBe(false);
    expect(releaseSelects({ ...at, clicks: 3 }, at, false)).toBe(false);
  });

  it("copies nothing for a click the page found no words in", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, at, false)).toBe(false);
  });

  it("copies nothing for a movement shorter than a drag", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, { x: 102, y: 101 }, true)).toBe(false);
  });

  it("copies nothing for a double-click on blank space the page found no words in", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, false)).toBe(false);
  });
});

describe("Gesture", () => {
  const press = { x: 1, y: 1, clicks: 1 };

  it("hands a release its press once", () => {
    const g = new Gesture();
    g.press(press);
    const taken = g.release();
    expect(taken?.press).toEqual(press);
    expect(g.release()).toBeNull();
  });

  it("drops a release once a later press, key, blur or opt-out came", () => {
    const g = new Gesture();
    g.press(press);
    const taken = g.release();
    if (!taken) throw new Error("a press was held");
    expect(g.holds(taken, "1:1")).toBe(true);
    g.press(press);
    expect(g.holds(taken, "1:1")).toBe(false);
    const second = g.release();
    g.end();
    expect(second && g.holds(second, "1:1")).toBe(false);
  });

  it("holds no release for a right or middle press, or one while off", () => {
    const g = new Gesture();
    g.press(press);
    g.press(null);
    expect(g.release()).toBeNull();
  });

  it("drops a release for a frame that navigated after the press, and only for that frame", () => {
    const g = new Gesture();
    g.navigate("1:2");
    g.press(press);
    const taken = g.release();
    if (!taken) throw new Error("a press was held");
    expect(g.holds(taken, "1:2")).toBe(true);
    g.navigate("1:2");
    expect(g.holds(taken, "1:2")).toBe(false);
    expect(g.holds(taken, "1:3")).toBe(true);
  });
});

// Intent: the approved plan (INA-32): the release is read by one waiter, a press answers once, and the reader's enrolment ends with the switch.
class FakeDebugger extends EventEmitter {
  on_ = false;
  sent: { method: string; params?: Record<string, unknown>; session?: string }[] = [];
  stall = new Set<string>();
  value: unknown = { armed: true, focus: true, doc: "d1", at: 1000, up: 1001, eligible: true };
  attach = () => {
    this.on_ = true;
  };
  detach = () => {
    this.on_ = false;
    this.emit("detach");
  };
  isAttached = () => this.on_;
  async sendCommand(method: string, params?: Record<string, unknown>, session?: string) {
    this.sent.push({ method, params, session });
    if (this.stall.has(method)) return new Promise(() => {});
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "Runtime.evaluate") return { result: { value: this.value } };
    return {};
  }
}
const fake = () => {
  const debug = new FakeDebugger();
  const contents = { debugger: debug, isDestroyed: () => false } as unknown as WebContents;
  return { debug, reader: new FrameReader(contents) };
};
const release = (debug: FakeDebugger, at = 1000, clicks = 1) => {
  debug.emit(
    "message",
    {},
    "Runtime.bindingCalled",
    {
      name: "__copyOnSelectReleased",
      executionContextId: 7,
      payload: JSON.stringify({ doc: "d1", at, up: at + 1, clicks }),
    },
    "",
  );
};
const frame = (debug: FakeDebugger, session: string) =>
  debug.emit(
    "message",
    {},
    "Target.attachedToTarget",
    { sessionId: session, targetInfo: { type: "iframe" } },
    "",
  );

describe("FrameReader", () => {
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    }),
  );
  afterEach(() => vi.useRealTimers());

  it("answers one press once, and keeps the words the document holds out of what it hands on", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.value = { ...(debug.value as object), words: "the secret words" };
    release(debug);
    const first = await reader.read(1000, 1250, 1);
    expect(first?.eligible).toBe(true);
    expect(JSON.stringify(first)).not.toContain("secret");
    const again = reader.read(1000, 1250, 1);
    await vi.advanceTimersByTimeAsync(600);
    expect(await again).toBeNull();
  });

  it("ends an older wait when a newer release asks, so only the newest is served", async () => {
    const { debug, reader } = fake();
    await reader.start();
    const older = reader.read(1000, 1250, 1);
    const newer = reader.read(2000, 2250, 1);
    debug.value = { armed: true, focus: true, doc: "d1", at: 2000, up: 2001, eligible: true };
    release(debug, 2000);
    await vi.advanceTimersByTimeAsync(20);
    expect(await older).toBeNull();
    expect((await newer)?.eligible).toBe(true);
  });

  it("ends a wait whose gesture stopped being current", async () => {
    const { debug, reader } = fake();
    await reader.start();
    let live = true;
    const waiting = reader.read(1000, 1250, 1, () => live);
    live = false;
    release(debug);
    await vi.advanceTimersByTimeAsync(20);
    expect(await waiting).toBeNull();
    expect(debug.sent.some((c) => c.method === "Runtime.evaluate")).toBe(false);
  });

  it("lets a frame run after the bound when its enrolment stalls", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.stall.add("Page.addScriptToEvaluateOnNewDocument");
    frame(debug, "s1");
    await vi.advanceTimersByTimeAsync(1600);
    expect(
      debug.sent.some((c) => c.method === "Runtime.runIfWaitingForDebugger" && c.session === "s1"),
    ).toBe(true);
  });

  it("takes the script out of a frame whose enrolment failed half way", async () => {
    const { debug, reader } = fake();
    await reader.start();
    const send = debug.sendCommand.bind(debug);
    debug.sendCommand = async (method, params, session) => {
      if (session === "s1" && method === "Target.setAutoAttach") throw new Error("gone");
      return send(method, params, session);
    };
    frame(debug, "s1");
    await vi.advanceTimersByTimeAsync(10);
    debug.sent = [];
    await reader.stop();
    expect(debug.sent.some((c) => c.method === "Runtime.evaluate" && c.session === "s1")).toBe(
      true,
    );
  });

  it("only lets a frame that appears while off run, never enrolling it", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.sent = [];
    const closing = reader.stop();
    frame(debug, "late");
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    const late = debug.sent.filter((c) => c.session === "late").map((c) => c.method);
    expect(late).not.toContain("Page.enable");
    expect(late).toContain("Runtime.runIfWaitingForDebugger");
  });

  it("never attaches for a start that waited behind a close once a later stop came", async () => {
    const { debug, reader } = fake();
    await reader.start();
    const closing = reader.stop();
    const again = reader.start();
    void reader.stop();
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    expect(await again).toBe(false);
    expect(debug.isAttached()).toBe(false);
  });

  it("issues no installation step once the switch went off while a frame's enrolment stalled", async () => {
    const { debug, reader } = fake();
    await reader.start();
    let release: () => void = () => {};
    const send = debug.sendCommand.bind(debug);
    debug.sendCommand = async (method, params, session) => {
      if (session === "s9" && method === "Page.enable")
        await new Promise<void>((done) => {
          release = done;
        });
      return send(method, params, session);
    };
    frame(debug, "s9");
    await vi.advanceTimersByTimeAsync(10);
    const closing = reader.stop();
    release();
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    const installed = debug.sent.filter(
      (c) => c.session === "s9" && c.method === "Page.addScriptToEvaluateOnNewDocument",
    );
    expect(installed).toEqual([]);
  });

  it("sends no binding step once the switch went off while the Runtime domain was being enabled", async () => {
    const { debug, reader } = fake();
    let open: () => void = () => {};
    const send = debug.sendCommand.bind(debug);
    debug.sendCommand = async (method, params, session) => {
      if (method === "Runtime.enable")
        await new Promise<void>((done) => {
          open = done;
        });
      return send(method, params, session);
    };
    const starting = reader.start();
    await vi.advanceTimersByTimeAsync(10);
    const closing = reader.stop();
    open();
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    expect(await starting).toBe(false);
    expect(debug.sent.some((c) => c.method === "Runtime.addBinding")).toBe(false);
  });

  it("sends no binding step for a frame once the switch went off after it resumed", async () => {
    const { debug, reader } = fake();
    await reader.start();
    let open: () => void = () => {};
    const send = debug.sendCommand.bind(debug);
    debug.sendCommand = async (method, params, session) => {
      if (session === "s5" && method === "Runtime.enable")
        await new Promise<void>((done) => {
          open = done;
        });
      return send(method, params, session);
    };
    frame(debug, "s5");
    await vi.advanceTimersByTimeAsync(10);
    const closing = reader.stop();
    open();
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    expect(debug.sent.some((c) => c.method === "Runtime.addBinding" && c.session === "s5")).toBe(
      false,
    );
  });

  it("sends no late step after the channel detached unasked, and starts again with a fresh reader", async () => {
    const { debug, reader } = fake();
    let open: () => void = () => {};
    const send = debug.sendCommand.bind(debug);
    await reader.start();
    debug.sendCommand = async (method, params, session) => {
      if (session === "s7" && method === "Page.enable")
        await new Promise<void>((done) => {
          open = done;
        });
      return send(method, params, session);
    };
    frame(debug, "s7");
    await vi.advanceTimersByTimeAsync(10);
    debug.detach();
    open();
    await vi.advanceTimersByTimeAsync(10);
    expect(
      debug.sent.some(
        (c) => c.session === "s7" && c.method === "Page.addScriptToEvaluateOnNewDocument",
      ),
    ).toBe(false);
    release(debug);
    const waiting = reader.read(1000, 1250, 1);
    await vi.advanceTimersByTimeAsync(600);
    expect(await waiting).toBeNull();
    expect(await reader.start()).toBe(true);
    release(debug);
    expect((await reader.read(1000, 1250, 1))?.eligible).toBe(true);
  });

  // Intent: INA-32 off behaves as before; a script the window can no longer reach must go inert.
  it("renews each document's lease while the channel stands and stops when it drops", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.sent = [];
    await vi.advanceTimersByTimeAsync(3_100);
    const renewals = () =>
      debug.sent.filter(
        (c) => c.method === "Runtime.evaluate" && String(c.params?.expression).includes("renew("),
      );
    expect(renewals().length).toBeGreaterThan(0);
    debug.detach();
    debug.sent = [];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(renewals(), "a lost channel renews nothing").toEqual([]);
  });

  // Intent: INA-32 off behaves as before; a channel lost unasked never enrols a new reader to clean up.
  it("enrols nothing and stays detached when the switch goes off after the channel dropped unasked", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.detach();
    debug.sent = [];
    await reader.stop();
    expect(debug.sent, "no step is sent on a channel that is gone").toEqual([]);
    expect(debug.isAttached()).toBe(false);
  });
});

// Intent: the approved plan (INA-32): Copy acts in the document that holds the press, the focus and the selection, in the turn that finds them standing, and only for the current release.
/** The window's own script, run for real in a stand-in document: what it does with the events it hears. */
function page(clock: { now: number }) {
  class Field {}
  class Frame {}
  class Piece {
    parentElement: Piece | null = null;
  }
  const handlers = new Map<string, (event: unknown) => void>();
  const log = { sampled: 0, copies: [] as string[], removed: 0, bound: 0 };
  const context: Record<string, unknown> = {
    HTMLInputElement: Field,
    HTMLTextAreaElement: class {},
    HTMLIFrameElement: Frame,
    Element: Piece,
    Intl,
    setTimeout,
    clearTimeout,
    Date: { now: () => clock.now },
    getSelection: () => null,
    getComputedStyle: () => ({ userSelect: "auto" }),
    __copyOnSelectReleased: () => {
      log.bound += 1;
    },
  };
  const pressed = new Piece();
  context.document = {
    activeElement: null,
    hasFocus: () => true,
    caretRangeFromPoint: () => {
      log.sampled += 1;
      return null;
    },
    elementFromPoint: () => pressed,
    removeEventListener: () => {},
    execCommand: (name: string) => {
      log.copies.push(name);
      return true;
    },
  };
  context.window = {
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    removeEventListener: () => {
      log.removed += 1;
    },
  };
  context.globalThis = context;
  runInNewContext(INSTALL, context);
  const state = context.__copyOnSelect as Record<string, unknown> & {
    renew: (until: number) => void;
  };
  const hear = (type: string, event: object) => handlers.get(type)?.({ isTrusted: true, ...event });
  const press = (extra: object = {}) =>
    hear("mousedown", {
      button: 0,
      detail: 1,
      clientX: 5,
      clientY: 5,
      defaultPrevented: false,
      ...extra,
    });
  const copy = (end = clock.now + 500) =>
    runInNewContext(copySelection("d1", 1000, 1001, end), context);
  const stand = () => {
    Object.assign(state, { id: "d1", at: 1000, upAt: 1001, read: { words: "kept words" } });
    state.snap = () => ({});
    state.differs = () => false;
    state.words = () => "kept words";
    state.widenNow = () => {};
  };
  return { log, state, hear, press, copy, stand, context };
}

describe("the document's own script", () => {
  const clock = { now: 1000 };
  beforeEach(() => {
    clock.now = 1000;
  });

  it("copies once when the press, focus and selection all stand", () => {
    const p = page(clock);
    p.stand();
    expect(p.copy()).toBe(true);
    expect(p.log.copies).toEqual(["copy"]);
  });

  it("copies nothing when the document no longer holds focus itself", () => {
    const p = page(clock);
    p.stand();
    (p.context.document as { hasFocus: () => boolean }).hasFocus = () => false;
    expect(p.copy()).toBe(false);
    expect(p.log.copies).toEqual([]);
  });

  it("copies nothing when the selection moved, its words changed or another press than the one read stands", () => {
    for (const change of [
      (p: ReturnType<typeof page>) => (p.state.differs = () => true),
      (p: ReturnType<typeof page>) => (p.state.words = () => "other words"),
      (p: ReturnType<typeof page>) => (p.state.at = 2000),
    ]) {
      const p = page(clock);
      p.stand();
      change(p);
      expect(p.copy()).toBe(false);
      expect(p.log.copies).toEqual([]);
    }
  });

  it("copies nothing when the command reaches the document after the gesture's own deadline", () => {
    const p = page(clock);
    p.stand();
    const end = clock.now + 500;
    clock.now += 501;
    p.state.renew(clock.now + 10_000);
    expect(p.copy(end)).toBe(false);
    expect(p.log.copies).toEqual([]);
  });

  it("copies nothing once a key, another button or the window's blur ended the gesture", () => {
    for (const end of [
      (p: ReturnType<typeof page>) => p.hear("keydown", { key: "a" }),
      (p: ReturnType<typeof page>) => p.press({ button: 2 }),
      (p: ReturnType<typeof page>) => p.hear("blur", { target: p.context.window }),
    ]) {
      const p = page(clock);
      p.stand();
      end(p);
      expect(p.copy()).toBe(false);
      expect(p.log.copies).toEqual([]);
    }
  });

  it("goes inert once its lease runs out, and hears again when the window renews it", () => {
    const p = page(clock);
    clock.now += 10_001;
    p.press();
    expect(p.log.sampled, "an expired script samples nothing").toBe(0);
    expect(p.state.armed).toBe(false);
    p.state.renew(clock.now + 10_000);
    p.press();
    expect(p.log.sampled).toBe(1);
    expect(p.state.armed).toBe(true);
  });

  it("refuses a selection of a press the page cancelled, since the browser then made none", () => {
    const p = page(clock);
    p.press({ defaultPrevented: true });
    p.hear("mouseup", { button: 0, clientX: 50, clientY: 5 });
    expect(p.state.suppressed).toBe(true);
    const plain = page(clock);
    plain.press();
    plain.hear("mouseup", { button: 0, clientX: 50, clientY: 5 });
    expect(plain.state.suppressed).toBe(false);
  });

  it("refuses a selection of a press on words the page made unselectable", () => {
    const p = page(clock);
    p.context.getComputedStyle = () => ({ userSelect: "none" });
    p.press();
    p.hear("mouseup", { button: 0, clientX: 50, clientY: 5 });
    expect(p.state.suppressed).toBe(true);
  });
});
