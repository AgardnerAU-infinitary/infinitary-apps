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

let { DOUBLE_CLICK_MS, openKeyUnlessDoubled } = {} as typeof import("./keyDoubleClick");
const input = vi.fn(async () => ({ doubleClickMs: 0 }));

// Intent (INA-32 clicks-too, INA-41 review): a double-click on a linked task key copies it, so it opens nothing; one click and the keyboard still open.
describe("a linked task key's open", () => {
  beforeEach(async () => {
    vi.resetModules();
    input.mockClear();
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      infinitary: { app: { copyInput: input } },
    });
    ({ DOUBLE_CLICK_MS, openKeyUnlessDoubled } = await import("./keyDoubleClick"));
    shown.id = "card-a";
    store.useShellStore.setState({ copyOnSelect: false, view: "home" });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not read the system double-click time when a window opens", () => {
    expect(input).not.toHaveBeenCalled();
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

    it("opens once for two clicks on one link the browser each counted as a first", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      openKeyUnlessDoubled(link, 1, yes, open);
      openKeyUnlessDoubled(link, 1, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens nothing for the third click of a native sequence that began on the same link", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      openKeyUnlessDoubled(link, 1, yes, open);
      openKeyUnlessDoubled(link, 2, yes, open);
      openKeyUnlessDoubled(link, 3, yes, open);
      await vi.advanceTimersByTimeAsync(5000);
      expect(open).not.toHaveBeenCalled();
      // A later single click on it opens again.
      openKeyUnlessDoubled(link, 1, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens a link whose first click a count carried across another link would otherwise cancel, and one whose own wait began on a carried count", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const [a, b] = [{}, {}];
      const open = vi.fn();
      openKeyUnlessDoubled(a, 1, yes, () => open("a"));
      openKeyUnlessDoubled(b, 2, yes, () => open("b"));
      openKeyUnlessDoubled(a, 3, yes, () => open("a-third"));
      openKeyUnlessDoubled(b, 3, yes, () => open("b-third"));
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open.mock.calls.map(([name]) => name).sort()).toEqual(["a", "b"]);
    });

    it("opens a link a count carried from another link reaches, whether its own first click or an earlier double-click stands", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const [a, b, c] = [{}, {}, {}];
      const open = vi.fn();
      // A double-click on A, then a new sequence on B that carries its count onto A.
      openKeyUnlessDoubled(a, 1, yes, () => open("a-first"));
      openKeyUnlessDoubled(a, 2, yes, () => open("a-second"));
      openKeyUnlessDoubled(b, 1, yes, () => open("b"));
      openKeyUnlessDoubled(a, 2, yes, () => open("a-carried"));
      // C waits, a first click on B starts its own sequence, and C then carries a 2.
      openKeyUnlessDoubled(c, 1, yes, () => open("c"));
      openKeyUnlessDoubled(b, 1, yes, () => open("b-again"));
      openKeyUnlessDoubled(c, 2, yes, () => open("c-carried"));
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open.mock.calls.map(([name]) => name).sort()).toEqual([
        "a-carried",
        "b",
        "b-again",
        "c",
      ]);
    });

    it("keeps an older click on a link when an ordinary click came between it and a later pair on the same link", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      const heard: Array<() => void> = [];
      vi.resetModules();
      vi.stubGlobal("window", {
        infinitary: { app: { copyInput: input } },
        addEventListener: (_type: string, listener: () => void) => heard.push(listener),
      });
      const fresh = await import("./keyDoubleClick");
      const click = (take?: () => void) => {
        for (const listener of heard) listener();
        take?.();
      };
      click(() => fresh.openKeyUnlessDoubled(link, 1, yes, () => open("older")));
      click();
      click(() => fresh.openKeyUnlessDoubled(link, 1, yes, () => open("later")));
      click(() => fresh.openKeyUnlessDoubled(link, 2, yes, () => open("second")));
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open.mock.calls.map(([name]) => name)).toEqual(["older"]);
    });

    it("keeps an older single click on a link when a later double-click on it begins within its wait", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const link = {};
      const open = vi.fn();
      openKeyUnlessDoubled(link, 1, yes, () => open("older"));
      openKeyUnlessDoubled(link, 1, yes, () => open("later-first"));
      openKeyUnlessDoubled(link, 2, yes, () => open("later-second"));
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open.mock.calls.map(([name]) => name)).toEqual(["older"]);
    });

    it("keeps an older click on a link when a later pair on it follows another link's click", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const [a, b] = [{}, {}];
      const open = vi.fn();
      openKeyUnlessDoubled(a, 1, yes, () => open("a-older"));
      openKeyUnlessDoubled(b, 1, yes, () => open("b"));
      openKeyUnlessDoubled(a, 1, yes, () => open("a-pair-first"));
      openKeyUnlessDoubled(a, 2, yes, () => open("a-pair-second"));
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open.mock.calls.map(([name]) => name).sort()).toEqual(["a-older", "b"]);
    });

    it("waits for a slow system timing reply rather than opening on the default", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      input.mockImplementationOnce(
        () => new Promise((done) => setTimeout(() => done({ doubleClickMs: 1500 }), 1200)),
      );
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      await vi.advanceTimersByTimeAsync(1200 + 1500);
      expect(open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens a click that carries a native count of two when no first click of this link waits", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 2, yes, open);
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens a click whose double-click time never comes back", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      input.mockImplementationOnce(() => new Promise(() => {}));
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      await vi.advanceTimersByTimeAsync(5000);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("opens nothing when another card or another application view came forward, or the link went", async () => {
      store.useShellStore.setState({ copyOnSelect: true });
      const open = vi.fn();
      openKeyUnlessDoubled({}, 1, yes, open);
      shown.id = "card-b";
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      shown.id = "card-a";
      openKeyUnlessDoubled({}, 1, yes, open);
      store.useShellStore.setState({ view: "settings" });
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      store.useShellStore.setState({ view: "home" });
      let here = true;
      openKeyUnlessDoubled({}, 1, () => here, open);
      here = false;
      await vi.advanceTimersByTimeAsync(DOUBLE_CLICK_MS);
      expect(open).not.toHaveBeenCalled();
    });
  });
});
