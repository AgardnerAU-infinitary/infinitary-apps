import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  copySelection,
  FrameReader,
  Gesture,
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
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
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

  it("takes the script out of the documents after the channel detached unasked and the switch went off", async () => {
    const { debug, reader } = fake();
    await reader.start();
    debug.detach();
    debug.sent = [];
    const closing = reader.stop();
    await vi.advanceTimersByTimeAsync(400);
    await closing;
    const removed = debug.sent.filter(
      (c) => c.method === "Runtime.evaluate" && String(c.params?.expression).includes("dispose()"),
    );
    expect(removed.length).toBeGreaterThan(0);
    expect(debug.isAttached(), "the channel is let go again").toBe(false);
  });
});

// Intent: the approved plan (INA-32): Copy acts in the document that holds the press, the focus and the selection, in the turn that finds them standing.
describe("the document's own copy step", () => {
  const run = (
    change: { focus?: boolean; differs?: boolean; words?: string; press?: number } = {},
  ) => {
    const copies: string[] = [];
    class Frame {}
    const context: Record<string, unknown> = {
      HTMLIFrameElement: Frame,
      document: {
        hasFocus: () => change.focus ?? true,
        activeElement: {},
        execCommand: (name: string) => {
          copies.push(name);
          return true;
        },
      },
    };
    context.globalThis = context;
    context.__copyOnSelect = {
      id: "d1",
      at: change.press ?? 1000,
      upAt: 1001,
      read: { words: "kept words" },
      snap: () => ({}),
      differs: () => change.differs ?? false,
      words: () => change.words ?? "kept words",
    };
    const copied = runInNewContext(copySelection("d1", 1000, 1001), context);
    return { copied, copies };
  };

  it("copies once when the press, focus and selection all stand", () => {
    expect(run()).toEqual({ copied: true, copies: ["copy"] });
  });

  it("copies nothing when the document no longer holds focus itself", () => {
    expect(run({ focus: false })).toEqual({ copied: false, copies: [] });
  });

  it("copies nothing when the selection moved or its words changed since the read", () => {
    expect(run({ differs: true }).copies).toEqual([]);
    expect(run({ words: "other words" }).copies).toEqual([]);
  });

  it("copies nothing for a different press than the one that was read", () => {
    expect(run({ press: 2000 }).copies).toEqual([]);
  });
});
