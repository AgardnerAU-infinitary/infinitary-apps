import type { TaskView } from "@shared/tasks";
import { beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({
  call: vi.fn(async (_over: unknown, _still: () => boolean, open: () => void): Promise<void> => {
    open();
  }),
  task: vi.fn(async () => {}),
}));
vi.mock("../plugins/point/keyDoubleClick", () => ({ openFrameKeyUnlessDoubled: opened.call }));
vi.mock("../plugins/point/openTask", () => ({ openTaskFromKey: opened.task }));
vi.mock("../plugins/reads/appExecutor", () => ({
  appReadExecutor: () => ({ subscribe: vi.fn() }),
}));
vi.stubGlobal("window", { infinitary: { plugins: { read: vi.fn() } } });

const { taskKeyGesture } = await import("./taskLinks");

const task = { id: "t-1", key: "INA-32" } as unknown as TaskView;
const links = { keys: ["INA-32"], lit: null, task: () => task };
const frame = {
  isConnected: true,
  getBoundingClientRect: () => ({ left: 100, top: 50, right: 500, bottom: 400 }),
  getAttribute: () => "<p>INA-32</p>",
  closest: () => null,
} as unknown as HTMLIFrameElement;
const gestureOn = (
  gesture: "rest" | "leave" | "open",
  extra: { current?: () => boolean; focused?: () => boolean } = {},
) =>
  taskKeyGesture(
    gesture,
    "INA-32",
    { left: 10, top: 20, right: 60, bottom: 34 },
    {
      frame,
      links,
      admitted: () => true,
      focused: extra.focused ?? (() => true),
      ...(extra.current ? { current: extra.current } : {}),
    },
  );

// Intent: INA-32 whole-key Copy on a double-click leaves ordinary activation unchanged; the bridge lets a key go at the press and opens at the click.
describe("a linked key in a card's frame", () => {
  beforeEach(() => {
    opened.call.mockClear();
    opened.task.mockClear();
  });

  it("tells the deferral where the key rested, though the press had already let it go", () => {
    gestureOn("rest");
    gestureOn("leave");
    gestureOn("open");
    // A press inside the frame is told in the frame's own coordinates, so the place comes in both.
    expect(opened.call.mock.calls[0]?.[0]).toEqual([
      { left: 110, top: 70, right: 160, bottom: 84 },
      { left: 10, top: 20, right: 60, bottom: 34 },
    ]);
  });

  it("opens only while the document that sent the click is still the frame's and holds focus", async () => {
    let current = true;
    let focused = true;
    gestureOn("rest");
    gestureOn("open", { current: () => current, focused: () => focused });
    const still = opened.call.mock.calls[0]?.[1] as () => boolean;
    expect(still()).toBe(true);
    current = false;
    expect(still(), "the frame's page was replaced").toBe(false);
    current = true;
    focused = false;
    expect(still(), "the window lost the frame's focus").toBe(false);
  });
});
