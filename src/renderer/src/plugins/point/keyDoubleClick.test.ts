import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ id: "card-a" as string | null }));
// A plain stand-in for the shell store. The unit project shares one module registry across files (isolate: false), so the module under test is imported afresh in each test to take these stand-ins.
const store = vi.hoisted(() => {
  const state = { copyOnSelect: false, view: "home" };
  return {
    state,
    useShellStore: {
      getState: () => state,
      setState: (next: Partial<typeof state>) => Object.assign(state, next),
    },
  };
});
vi.mock("../../app/store", () => ({ useShellStore: store.useShellStore }));
vi.mock("../../app/stack", () => ({
  shownEntry: () => (shown.id ? { id: shown.id } : undefined),
}));

type Facts = {
  events: { n: number; clicks: number | null; x: number; y: number }[];
  doubleClickMs?: number;
  linkPresent?: boolean | null;
};
const press = (n: number, clicks: number, x = 10, y = 10) => ({ n, clicks, x, y });
const key = (n: number) => ({ n, clicks: null, x: 0, y: 0 });
let { DOUBLE_CLICK_MS, openKeyUnlessDoubled, openFrameKeyUnlessDoubled } =
  {} as typeof import("./keyDoubleClick");
let heard: Facts[] = [];
const input = vi.fn(async (): Promise<Facts> => heard.shift() ?? { events: [] });

// Intent (INA-32 clicks-too, INA-41 review): a double-click on a linked task key copies it, so it opens nothing; one click and the keyboard still open.
describe("a linked task key's open", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ DOUBLE_CLICK_MS, openKeyUnlessDoubled, openFrameKeyUnlessDoubled } = await import(
      "./keyDoubleClick"
    ));
    shown.id = "card-a";
    store.useShellStore.setState({ copyOnSelect: false, view: "home" });
    heard = [];
    input.mockClear();
    vi.stubGlobal("window", { infinitary: { app: { copyInput: input } } });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("drawn by the window", () => {
    const yes = () => true;

    it("opens at once with Copy on select off, and a key press opens at once with it on", () => {
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      expect(open).toHaveBeenCalledTimes(1);
      store.useShellStore.setState({ copyOnSelect: true });
      openKeyUnlessDoubled({}, null, yes, open);
      expect(open).toHaveBeenCalledTimes(2);
    });

    it("opens a single click after one double-click's wait", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      expect(open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens nothing for the second click of a native double-click on the same link, however late the browser counts it", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      openKeyUnlessDoubled(link, 1, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS - 10);
      openKeyUnlessDoubled(link, 2, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS * 2);
      expect(open).not.toHaveBeenCalled();
    });

    it("lets two links to one task each open, since clicks on two links are no double-click", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      openKeyUnlessDoubled({}, 1, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(2);
    });

    it("opens nothing when another card or another application view came forward, or the link went", () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      shown.id = "card-b";
      vi.advanceTimersByTime(DOUBLE_CLICK_MS);
      shown.id = "card-a";
      openKeyUnlessDoubled({}, 1, yes, open);
      store.useShellStore.setState({ view: "settings" });
      vi.advanceTimersByTime(DOUBLE_CLICK_MS);
      store.useShellStore.setState({ view: "home" });
      let here = true;
      openKeyUnlessDoubled({}, 1, () => here, open);
      here = false;
      vi.advanceTimersByTime(DOUBLE_CLICK_MS);
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe("drawn in a card's or record's frame", () => {
    const yes = () => true;
    const wait = async () => {
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
    };

    it("opens at once with the setting off, with no press heard and after a key that followed the press", async () => {
      const open = vi.fn();
      await openFrameKeyUnlessDoubled(undefined, yes, open);
      expect(input).not.toHaveBeenCalled();
      store.useShellStore.setState({ copyOnSelect: true });
      heard.push({ events: [] });
      await openFrameKeyUnlessDoubled(undefined, yes, open);
      heard.push({ events: [press(4, 1), key(5)] });
      await openFrameKeyUnlessDoubled(undefined, yes, open);
      expect(open).toHaveBeenCalledTimes(3);
    });

    it("opens a single click after the wait, even when an unrelated press came in the meantime", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      heard.push(
        { events: [press(4, 1)] },
        { events: [press(4, 1), press(5, 1, 300, 200), press(6, 2, 300, 200)] },
      );
      const single = openFrameKeyUnlessDoubled(undefined, yes, open);
      await wait();
      await single;
      expect(open, "a double-click elsewhere cancels nothing").toHaveBeenCalledTimes(1);
    });

    it("opens nothing for either click of a double-click on the same spot, whatever press came after", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      heard.push(
        { events: [press(5, 1)] },
        { events: [press(5, 1), press(6, 2, 12, 11), press(7, 1, 300, 200)] },
      );
      const first = openFrameKeyUnlessDoubled(undefined, yes, open);
      await wait();
      await first;
      heard.push({ events: [press(5, 1), press(6, 2, 12, 11)] });
      await openFrameKeyUnlessDoubled(undefined, yes, open);
      expect(open).not.toHaveBeenCalled();
    });

    it("tells this link's presses from another link's by where the key rested", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      const key = { left: 0, top: 0, right: 40, bottom: 20 };
      heard.push(
        { events: [press(4, 1, 38, 10)] },
        { events: [press(4, 1, 38, 10), press(5, 1, 42, 10), press(6, 2, 42, 10)] },
      );
      const single = openFrameKeyUnlessDoubled(key, yes, open);
      await wait();
      await single;
      expect(open, "a double-click on another link cancels nothing").toHaveBeenCalledTimes(1);
      heard.push({ events: [press(7, 1, 42, 10)] });
      await openFrameKeyUnlessDoubled(key, yes, open);
      expect(
        open,
        "a press elsewhere is not this key's click, so nothing waits",
      ).toHaveBeenCalledTimes(2);
    });

    it("counts a press told in the frame's own coordinates as the link's when the key's place is given in both", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      const inWindow = { left: 401, top: 282, right: 440, bottom: 300 };
      const inFrame = { left: 0, top: 0, right: 40, bottom: 20 };
      heard.push(
        { events: [press(1, 1, 10, 10)] },
        { events: [press(1, 1, 10, 10), press(2, 2, 10, 10)] },
      );
      const first = openFrameKeyUnlessDoubled([inWindow, inFrame], yes, open);
      await wait();
      await first;
      expect(
        open,
        "the double-click in the frame's coordinates cancelled the open",
      ).not.toHaveBeenCalled();
    });

    it("waits as long as this computer's own double-click setting allows, then opens", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      heard.push(
        { events: [press(1, 1)], doubleClickMs: 900 },
        { events: [], linkPresent: true },
        { events: [press(1, 1)], doubleClickMs: 900, linkPresent: true },
      );
      const single = openFrameKeyUnlessDoubled(undefined, yes, open, "INA-32");
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS + 50);
      expect(open, "a slower setting than the default has not run out").not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      await single;
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens nothing unless the very link marked at the press is still there when the wait ends", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      const asked = async (marked: boolean | null, after: boolean | null, n: number) => {
        heard.length = 0;
        heard.push(
          { events: [press(n, 1)] },
          { events: [], linkPresent: marked },
          { events: [press(n, 1)], linkPresent: after },
        );
        const click = openFrameKeyUnlessDoubled(undefined, yes, open, "INA-32");
        await wait();
        await click;
      };
      await asked(true, false, 1);
      expect(open, "the link was removed or replaced during the wait").not.toHaveBeenCalled();
      await asked(true, null, 2);
      expect(
        open,
        "a document that cannot say the link remains opens nothing",
      ).not.toHaveBeenCalled();
      await asked(false, true, 3);
      expect(open, "no such link under the press").not.toHaveBeenCalled();
      await asked(true, true, 4);
      expect(open, "the same link still there opens").toHaveBeenCalledTimes(1);
      expect(input).toHaveBeenCalledWith({ key: "INA-32", at: { x: 10, y: 10 } });
      expect(input).toHaveBeenLastCalledWith({ key: "INA-32" });
    });

    it("opens nothing when the view changed or the link or window focus was lost during the wait", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      const same = { events: [press(9, 1)] };
      heard.push(same, same);
      const moved = openFrameKeyUnlessDoubled(undefined, yes, open);
      shown.id = "card-b";
      await wait();
      await moved;
      shown.id = "card-a";
      let focused = true;
      heard.push(same, same);
      const lost = openFrameKeyUnlessDoubled(undefined, () => focused, open);
      focused = false;
      await wait();
      await lost;
      expect(open).not.toHaveBeenCalled();
    });
  });
});
