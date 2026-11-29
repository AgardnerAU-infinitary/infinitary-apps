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

type Facts = { press: { id: number; clicks: number } | null; key: boolean };
let { DOUBLE_CLICK_MS, openKeyUnlessDoubled, openFrameKeyUnlessDoubled } =
  {} as typeof import("./keyDoubleClick");
let heard: Facts[] = [];
const input = vi.fn(async (): Promise<Facts> => heard.shift() ?? { press: null, key: false });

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

    it("opens a single click after one double-click's wait", () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      expect(open).not.toHaveBeenCalled();
      vi.advanceTimersByTime(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens nothing for the second click of a native double-click on the same link, however late the browser counts it", () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      openKeyUnlessDoubled(link, 1, yes, open);
      vi.advanceTimersByTime(DOUBLE_CLICK_MS - 10);
      openKeyUnlessDoubled(link, 2, yes, open);
      vi.advanceTimersByTime(DOUBLE_CLICK_MS * 2);
      expect(open).not.toHaveBeenCalled();
    });

    it("lets two links to one task each open, since clicks on two links are no double-click", () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      openKeyUnlessDoubled({}, 1, yes, open);
      vi.advanceTimersByTime(DOUBLE_CLICK_MS);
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
      await openFrameKeyUnlessDoubled(yes, open);
      expect(input).not.toHaveBeenCalled();
      store.useShellStore.setState({ copyOnSelect: true });
      heard.push({ press: null, key: false });
      await openFrameKeyUnlessDoubled(yes, open);
      heard.push({ press: { id: 4, clicks: 1 }, key: true });
      await openFrameKeyUnlessDoubled(yes, open);
      expect(open).toHaveBeenCalledTimes(3);
    });

    it("opens a single click after the wait, and opens nothing when a press of two clicks followed it", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      heard.push(
        { press: { id: 4, clicks: 1 }, key: false },
        { press: { id: 4, clicks: 1 }, key: false },
      );
      const single = openFrameKeyUnlessDoubled(yes, open);
      await wait();
      await single;
      expect(open).toHaveBeenCalledTimes(1);
      heard.push(
        { press: { id: 5, clicks: 1 }, key: false },
        { press: { id: 6, clicks: 2 }, key: false },
      );
      const first = openFrameKeyUnlessDoubled(yes, open);
      await wait();
      await first;
      heard.push({ press: { id: 6, clicks: 2 }, key: false });
      await openFrameKeyUnlessDoubled(yes, open);
      expect(open, "neither click of the double-click opens").toHaveBeenCalledTimes(1);
    });

    it("opens nothing when the view changed or the link or frame focus was lost during the wait", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      const same = { press: { id: 9, clicks: 1 }, key: false };
      heard.push(same, same);
      const moved = openFrameKeyUnlessDoubled(yes, open);
      shown.id = "card-b";
      await wait();
      await moved;
      shown.id = "card-a";
      let focused = true;
      heard.push(same, same);
      const lost = openFrameKeyUnlessDoubled(() => focused, open);
      focused = false;
      await wait();
      await lost;
      expect(open).not.toHaveBeenCalled();
    });
  });
});
