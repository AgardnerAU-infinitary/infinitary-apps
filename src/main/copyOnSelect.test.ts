import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  copyInputOf,
  copySelection,
  FrameReader,
  followCopyOnSelect,
  Gesture,
  INSTALL,
  mayBeSelection,
  pauseCopyOnSelect,
  readSelection,
  releaseSelects,
} from "./copyOnSelect";

vi.mock("./doubleClickTime", () => ({ systemDoubleClickMs: async () => 700 }));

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
  /** "method:session" pairs whose command fails. */
  reject = new Set<string>();
  /** Holds every frame-tree answer until `open()` is called. */
  private gated = false;
  private opened: (() => void)[] = [];
  hold() {
    this.gated = true;
  }
  open() {
    this.gated = false;
    for (const go of this.opened.splice(0)) go();
  }
  /** Methods whose answers wait until `free(method)`. */
  private waiting = new Map<string, (() => void)[]>();
  private holding = new Set<string>();
  holdMethod(method: string) {
    this.holding.add(method);
  }
  free(method: string) {
    this.holding.delete(method);
    for (const go of this.waiting.get(method)?.splice(0) ?? []) go();
  }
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
    if (this.holding.has(method)) {
      await new Promise<void>((go) =>
        this.waiting.set(method, [...(this.waiting.get(method) ?? []), go]),
      );
    }
    if (this.reject.has(`${method}:${session ?? ""}`)) throw new Error("refused");
    if (method === "Page.getFrameTree") {
      if (this.gated) await new Promise<void>((go) => this.opened.push(go));
      return { frameTree: { frame: { id: "f" } } };
    }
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

  // Intent (captain's links choice, INA-37): a delayed open waits for the original link, so the window asks the document last clicked in.
  it("marks the link under the press in the newest release's document and later asks that same marked element", async () => {
    const { debug, reader } = fake();
    await reader.start();
    expect(
      await reader.hasLink("INA-32", { x: 5, y: 6 }),
      "no release heard, no document to ask",
    ).toBeNull();
    expect(await reader.hasLink("INA-32"), "nothing marked, nothing to recheck").toBeNull();
    release(debug);
    debug.sent = [];
    debug.value = true;
    expect(await reader.hasLink("INA-32", { x: 5, y: 6 })).toBe(true);
    const marking = debug.sent.find((c) => c.method === "Runtime.evaluate");
    expect(marking?.params?.contextId, "asked in the document's own world").toBe(7);
    expect(String(marking?.params?.expression)).toContain("elementFromPoint(5, 6)");
    expect(String(marking?.params?.expression)).toContain("INA-32");
    debug.sent = [];
    expect(await reader.hasLink("INA-32")).toBe(true);
    const rechecking = debug.sent.find((c) => c.method === "Runtime.evaluate");
    expect(String(rechecking?.params?.expression)).toContain("isConnected");
    expect(
      String(rechecking?.params?.expression),
      "the marked element, not any element with the key",
    ).not.toContain("querySelector");
    debug.value = false;
    expect(await reader.hasLink("INA-32"), "a link the card removed or replaced").toBe(false);
    debug.value = "not a verdict";
    expect(await reader.hasLink("INA-32"), "an answer that is no verdict says nothing").toBeNull();
    debug.value = false;
    expect(await reader.hasLink("INA-32", { x: 1, y: 1 }), "no such link under the press").toBe(
      false,
    );
    expect(
      await reader.hasLink("INA-32"),
      "an unmarked press leaves nothing to recheck",
    ).toBeNull();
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

  // Intent: INA-32 off behaves as before; a copy already sent when the switch goes off finds the document gone, and none is sent after.
  it("takes the script out of the document a copy is on its way to before anything else, and sends no copy after off", async () => {
    const { debug, reader } = fake();
    await reader.start();
    release(debug);
    const taken = await reader.read(1000, 1250, 1);
    expect(taken?.eligible).toBe(true);
    debug.sent = [];
    const stopping = reader.stop();
    expect(debug.sent[0]?.method).toBe("Runtime.evaluate");
    expect(String(debug.sent[0]?.params?.expression)).toContain("dispose()");
    expect(debug.sent[0]?.params?.contextId).toBe(7);
    await stopping;
    debug.sent = [];
    expect(await taken?.copy()).toBe(false);
    expect(debug.sent).toEqual([]);
  });

  it("gives the copy command a deadline of its own, far shorter than the read's", async () => {
    const { debug, reader } = fake();
    await reader.start();
    release(debug);
    const taken = await reader.read(1000, 1250, 1);
    debug.value = true;
    debug.sent = [];
    const before = Date.now();
    await taken?.copy();
    const sent = debug.sent.find((c) => String(c.params?.expression).includes("execCommand"));
    const end = Number(/Date\.now\(\) > (\d+)/.exec(String(sent?.params?.expression))?.[1]);
    expect(end).toBeLessThanOrEqual(before + 150);
    expect(end).toBeGreaterThan(before);
  });

  // Intent: INA-32 off behaves as before; a renewal walk that stalled sends nothing after the switch went off or a newer walk began.
  it("sends no renewal from a walk that went stale, whether the switch went off or a newer walk began", async () => {
    const renewals = (debug: FakeDebugger) =>
      debug.sent.filter(
        (c) => c.method === "Runtime.evaluate" && String(c.params?.expression).includes("renew("),
      ).length;
    const off = fake();
    await off.reader.start();
    off.debug.hold();
    await vi.advanceTimersByTimeAsync(3_100);
    void off.reader.stop();
    off.debug.sent = [];
    off.debug.open();
    await vi.advanceTimersByTimeAsync(50);
    expect(renewals(off.debug), "a walk begun before off renews nothing after it").toBe(0);

    const newer = fake();
    await newer.reader.start();
    newer.debug.hold();
    await vi.advanceTimersByTimeAsync(3_100);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(
      newer.debug.sent.filter((c) => c.method === "Page.getFrameTree").length,
      "a walk that has not settled is not joined by another until half a lease passed",
    ).toBe(1);
    await vi.advanceTimersByTimeAsync(3_100);
    newer.debug.sent = [];
    newer.debug.open();
    await vi.advanceTimersByTimeAsync(50);
    expect(renewals(newer.debug), "only the newest walk renews").toBe(1);
  });

  // Intent: INA-32 requires the enabled reader to work; a frame left without its release binding is tried again.
  it("tries a frame again whose binding failed, and stops once it is in place", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.reject.add("Runtime.addBinding:s1");
    frame(debug, "s1");
    await vi.advanceTimersByTimeAsync(50);
    const bindings = () =>
      debug.sent.filter((c) => c.method === "Runtime.addBinding" && c.session === "s1").length;
    expect(bindings()).toBe(1);
    debug.reject.delete("Runtime.addBinding:s1");
    await vi.advanceTimersByTimeAsync(3_100);
    expect(bindings(), "the next walk binds it").toBe(2);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(bindings(), "a bound frame is not bound again").toBe(2);
  });

  // Intent: INA-32 requires the card and panel frames to keep drawing and copying; a frame is bound only once it resumed.
  it("binds a frame only after it resumed, and never twice while one attempt is in flight", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.holdMethod("Runtime.runIfWaitingForDebugger");
    frame(debug, "s1");
    await vi.advanceTimersByTimeAsync(3_100);
    const bindings = () =>
      debug.sent.filter((c) => c.method === "Runtime.addBinding" && c.session === "s1").length;
    expect(bindings(), "no binding while the resume is held, even after a walk").toBe(0);
    debug.free("Runtime.runIfWaitingForDebugger");
    await vi.advanceTimersByTimeAsync(50);
    expect(bindings()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(bindings(), "a bound frame is left alone").toBe(1);
  });

  it("sends no binding from an attempt that outlived its bound, and binds once by the retry", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.holdMethod("Runtime.enable");
    frame(debug, "s1");
    await vi.advanceTimersByTimeAsync(1_700);
    const bindings = () =>
      debug.sent.filter((c) => c.method === "Runtime.addBinding" && c.session === "s1").length;
    debug.free("Runtime.enable");
    await vi.advanceTimersByTimeAsync(50);
    expect(bindings(), "the retired attempt's late step sends nothing").toBe(0);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(bindings(), "the next walk binds it once").toBe(1);
  });

  it("sends no binding for the root once the stop that followed its stalled step went through", async () => {
    const { debug, reader } = fake();
    debug.holdMethod("Runtime.enable");
    const starting = reader.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await starting).toBe(false);
    const sent = () => debug.sent.filter((c) => c.method === "Runtime.addBinding").length;
    debug.free("Runtime.enable");
    await vi.advanceTimersByTimeAsync(50);
    expect(sent()).toBe(0);
  });

  // Intent: INA-32 "off behaves as before": a copy sent before the switch went off runs before Off is answered, or not at all.
  it("answers a stop only after the document confirmed the removal of its script, or the bound ran out", async () => {
    const { debug, reader } = fake();
    await reader.start();
    release(debug);
    const taken = await reader.read(1000, 1250, 1);
    debug.holdMethod("Runtime.evaluate");
    void taken?.copy();
    await vi.advanceTimersByTimeAsync(10);
    let stopped = false;
    const stopping = reader.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(stopped, "not answered while the removal is unconfirmed").toBe(false);
    debug.free("Runtime.evaluate");
    await vi.advanceTimersByTimeAsync(400);
    await stopping;
    expect(stopped).toBe(true);
    expect(debug.isAttached()).toBe(false);
  });

  it("gives up on a root whose binding step stalls, leaving no channel held", async () => {
    const { debug, reader } = fake();
    debug.stall.add("Runtime.addBinding");
    const starting = reader.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await starting).toBe(false);
    expect(reader.ready).toBe(false);
    expect(debug.isAttached()).toBe(false);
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
// Intent: INA-41 review: Settings shows Off only after the copy on its way is revoked, and the window tells a link what input came last.
describe("followCopyOnSelect", () => {
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    }),
  );
  afterEach(() => vi.useRealTimers());

  const setup = (initial: boolean) => {
    const debug = new FakeDebugger();
    const contents = Object.assign(new EventEmitter(), {
      id: 41,
      debugger: debug,
      isDestroyed: () => false,
      focusedFrame: null,
      mainFrame: { processId: 1, routingId: 1 },
    });
    const win = Object.assign(new EventEmitter(), {
      webContents: contents,
      isDestroyed: () => false,
    });
    let push: (on: boolean) => void = () => {};
    let on = initial;
    const preferences = {
      get: () => ({ appearance: { copyOnSelect: on } }),
      subscribe: (listener: (value: { appearance: { copyOnSelect: boolean } }) => void) => {
        push = (next) => {
          on = next;
          listener({ appearance: { copyOnSelect: next } });
        };
        return () => {};
      },
    };
    followCopyOnSelect(win as never, preferences as never);
    return { debug, contents, win, push: (next: boolean) => push(next) };
  };
  const mouse = (contents: EventEmitter, type: string, extra: object = {}) =>
    contents.emit(
      "before-mouse-event",
      {},
      { type, button: "left", x: 5, y: 5, clickCount: 1, ...extra },
    );

  it("answers a pause only once the document's script is taken out, and ends it with the saved look", async () => {
    const { debug, push } = setup(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached()).toBe(true);
    debug.sent = [];
    let done = false;
    const pausing = pauseCopyOnSelect(true).then(() => {
      done = true;
    });
    expect(String(debug.sent[0]?.params?.expression ?? debug.sent[0]?.method)).toBeTruthy();
    await vi.advanceTimersByTimeAsync(400);
    await pausing;
    expect(done).toBe(true);
    expect(debug.isAttached(), "the channel is let go").toBe(false);
    push(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached(), "a saved look of on does not restart a paused reader").toBe(false);
    push(false);
    await vi.advanceTimersByTimeAsync(50);
    push(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached(), "after the saved Off, a later On starts it again").toBe(true);
  });

  it("starts the reader again when a refused save resumes it", async () => {
    const { debug } = setup(true);
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([pauseCopyOnSelect(true), vi.advanceTimersByTimeAsync(400)]);
    expect(debug.isAttached()).toBe(false);
    await pauseCopyOnSelect(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached()).toBe(true);
  });

  it("keeps copying stopped for a turn-off still waiting when another turn-off is refused and gives its pause back", async () => {
    const { debug } = setup(true);
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([
      pauseCopyOnSelect(true, "settings"),
      pauseCopyOnSelect(true, "command"),
      vi.advanceTimersByTimeAsync(400),
    ]);
    await pauseCopyOnSelect(false, "settings");
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached(), "the command's turn-off still holds copying stopped").toBe(false);
    await pauseCopyOnSelect(false, "command");
    await vi.advanceTimersByTimeAsync(50);
    expect(debug.isAttached(), "the last pause given back restores the saved On").toBe(true);
  });

  it("tells a link every press with its click count and spot, and every key, in order", async () => {
    const { contents } = setup(false);
    expect(await copyInputOf(contents as never, null)).toEqual({
      events: [],
      doubleClickMs: 700,
      linkPresent: null,
    });
    mouse(contents, "mouseDown", { clickCount: 1, x: 7, y: 9 });
    mouse(contents, "mouseDown", { clickCount: 2, x: 7, y: 9 });
    contents.emit("before-input-event", {}, { type: "keyDown" });
    mouse(contents, "mouseDown", { button: "right" });
    expect((await copyInputOf(contents as never, null)).events).toEqual([
      { n: 1, clicks: 1, x: 7, y: 9 },
      { n: 2, clicks: 2, x: 7, y: 9 },
      { n: 3, clicks: null, x: 0, y: 0 },
    ]);
  });
});

function page(clock: { now: number }) {
  class Field {}
  class Frame {}
  class Piece {
    parentElement: Piece | null = null;
  }
  const handlers = new Map<string, (event: unknown) => void>();
  const log = {
    sampled: 0,
    copies: [] as string[],
    removed: 0,
    bound: 0,
    sweep: (() => {}) as () => void,
  };
  const context: Record<string, unknown> = {
    HTMLInputElement: Field,
    HTMLTextAreaElement: class {},
    HTMLIFrameElement: Frame,
    Element: Piece,
    Intl,
    setTimeout,
    clearTimeout,
    setInterval: (sweep: () => void) => {
      log.sweep = sweep;
      return 1;
    },
    clearInterval: () => {},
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

  it("refuses a drag in a text field the page made unselectable, and accepts the same drag in one it did not", () => {
    const eligible = (userSelect: string) => {
      const p = page(clock);
      const Field = p.context.HTMLInputElement as new () => Record<string, unknown>;
      p.context.Element = Field;
      p.context.getComputedStyle = () => ({ userSelect });
      const field = Object.assign(new Field(), {
        parentElement: null,
        value: "typed words",
        type: "text",
        selectionStart: 0,
        selectionEnd: 5,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 20 }),
      });
      // The mirror the script lays out to find offsets: here it finds none, and the offsets are put in below.
      Object.assign(p.context.document as object, {
        elementFromPoint: () => field,
        createElement: () => ({ style: {}, append() {}, contains: () => false, remove() {} }),
        createTextNode: () => ({}),
        documentElement: { append() {} },
        caretRangeFromPoint: () => null,
        activeElement: field,
      });
      p.press();
      p.hear("mouseup", { button: 0, clientX: 50, clientY: 5 });
      // The rest of what a field drag needs is in place, so only the page's style can decide it.
      Object.assign(p.state, {
        down: { x: 5, y: 5 },
        up: { x: 50, y: 5 },
        from: {},
        to: {},
        downEl: field,
        fromOff: 0,
        toOff: 5,
        downValue: "typed words",
        clicks: 1,
      });
      return (p.state.attributed as () => boolean)();
    };
    expect(eligible("auto"), "a field the page left selectable").toBe(true);
    expect(eligible("none"), "a field the page marked user-select: none").toBe(false);
  });

  // Intent: INA-32 off behaves as before; a script the window's channel lost takes itself out and leaves nothing.
  it("takes itself out a lease after going inert", () => {
    const p = page(clock);
    p.stand();
    clock.now += 10_001;
    p.log.sweep();
    expect(p.context.__copyOnSelect, "inert, not yet retired").toBeDefined();
    clock.now += 10_001;
    p.log.sweep();
    expect(p.context.__copyOnSelect).toBeUndefined();
    expect(p.log.removed, "listeners are taken off").toBeGreaterThan(0);
  });

  // Intent: INA-32 limits automatic Copy to the person's selection: the page's copy handler runs only for a range the browser started at the press.
  it("copies a page range only when the browser started a selection at the press, observed at the copy command", async () => {
    const node = { contains: () => false };
    const range = {
      startContainer: node,
      startOffset: 0,
      endContainer: node,
      endOffset: 5,
      cloneRange() {
        return this;
      },
      compareBoundaryPoints: () => 0,
    };
    const drag = async (start?: { defaultPrevented: boolean; target: object }) => {
      const p = page(clock);
      Object.assign(p.context, {
        Range: { START_TO_START: 0, END_TO_END: 2 },
        getSelection: () => ({
          rangeCount: 1,
          isCollapsed: false,
          getRangeAt: () => range,
          toString: () => "words",
        }),
      });
      Object.assign(p.context.document as object, {
        caretRangeFromPoint: () => range,
        createRange: () => ({
          setStart() {},
          setEnd() {},
          collapse() {},
          selectNodeContents() {},
          comparePoint: () => 0,
          toString: () => "",
        }),
      });
      p.press();
      p.state.base = { field: null, range: { compareBoundaryPoints: () => 1 } };
      if (start) p.hear("selectstart", start);
      p.hear("mouseup", { button: 0, clientX: 80, clientY: 5 });
      const id = String(p.state.id);
      const answer = (await runInNewContext(
        readSelection(id, Number(p.state.at), Number(p.state.upAt)),
        p.context,
      )) as { eligible: boolean };
      // As the window does: it asks for the copy only of a release the document called eligible.
      if (answer.eligible) {
        runInNewContext(
          copySelection(id, Number(p.state.at), Number(p.state.upAt), clock.now + 500),
          p.context,
        );
      }
      return { answer, copies: p.log.copies };
    };
    const none = await drag();
    expect(none.answer.eligible, "a range no start announced").toBe(false);
    expect(none.copies).toEqual([]);
    const cancelled = await drag({ defaultPrevented: true, target: node });
    expect(cancelled.copies, "a start the page cancelled").toEqual([]);
    const elsewhere = await drag({ defaultPrevented: false, target: { contains: () => false } });
    expect(elsewhere.copies, "a start somewhere other than the press").toEqual([]);
    const made = await drag({ defaultPrevented: false, target: node });
    expect(made.copies, "a start at the press").toEqual(["copy"]);
    expect(Object.keys(made.answer).sort(), "only facts leave the document, never words").toEqual([
      "armed",
      "at",
      "doc",
      "eligible",
      "focus",
      "up",
    ]);
  });

  it("copies nothing from a document whose script was taken out while a copy was on its way", () => {
    const p = page(clock);
    p.stand();
    (p.state.dispose as () => void)();
    expect(p.copy()).toBe(false);
    expect(p.log.copies).toEqual([]);
  });

  // Intent: INA-32 (no copy when the person selected nothing) and the captain's choice to verify the selection: a start the browser announced for an earlier click never authorises a later one.
  it("drops the starts of an earlier click when the next press of the sequence lands", () => {
    const p = page(clock);
    p.press({ detail: 1 });
    (p.state.starts as unknown[]).push({ defaultPrevented: false, target: {} });
    p.press({ detail: 2 });
    expect(p.state.starts).toEqual([]);
  });

  // Intent: INA-32 clicks-too names a task key; every other word keeps the browser's own selection and the clipboard text it gives.
  it("widens a lone double-click only to a whole task key, and only while the key still stands", () => {
    const click = (value: string, selects: [number, number], at: number) => {
      const p = page(clock);
      const field = Object.assign(new (p.context.HTMLInputElement as new () => object)(), {
        value,
        type: "text",
        selectionStart: selects[0],
        selectionEnd: selects[1],
        setSelectionRange: (a: number, b: number) => {
          field.selectionStart = a;
          field.selectionEnd = b;
        },
      });
      (p.context.document as { activeElement: unknown }).activeElement = field;
      const words = value.slice(selects[0], selects[1]);
      Object.assign(p.state, {
        down: { x: 5, y: 5 },
        up: { x: 5, y: 5 },
        from: {},
        to: {},
        suppressed: false,
        downEl: field,
        fromOff: at,
        toOff: at,
        downValue: value,
        clicks: 2,
        atUp: { field, start: selects[0], end: selects[1], words },
      });
      const attributed = (p.state.attributed as () => boolean)();
      return { attributed, widenTo: p.state.widenTo, field, p };
    };
    expect(click("see INA-32 now", [4, 7], 5)).toMatchObject({
      attributed: true,
      widenTo: [4, 10, "INA-32"],
    });
    expect(click("see hello-world now", [4, 9], 5)).toMatchObject({
      attributed: true,
      widenTo: null,
    });
    expect(click("see INA-32-draft now", [4, 7], 5)).toMatchObject({
      attributed: true,
      widenTo: null,
    });
    const stale = click("see INA-32 now", [4, 7], 5);
    stale.field.value = "see INA-x now";
    (stale.p.state.widenNow as () => void)();
    expect(stale.field.selectionStart, "no longer a key: untouched").toBe(4);
    expect(stale.field.selectionEnd).toBe(7);
    const swapped = click("see INA-32 now", [4, 7], 5);
    swapped.field.value = "see INA-33 now";
    (swapped.p.state.widenNow as () => void)();
    expect(swapped.field.selectionEnd, "a different key at the same range").toBe(7);
    const ok = click("see INA-32 now", [4, 7], 5);
    (ok.p.state.widenNow as () => void)();
    expect([ok.field.selectionStart, ok.field.selectionEnd]).toEqual([4, 10]);
  });
});
