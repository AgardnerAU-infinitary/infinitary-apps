import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ id: "card-a" as string | null }));
// A plain stand-in for the shell store. The unit project shares one module registry across files (isolate: false), so the module under test is imported afresh in each test to take these stand-ins.
const store = vi.hoisted(() => {
  const state = { copyOnSelect: false };
  return {
    state,
    useShellStore: {
      getState: () => state,
      setState: (next: { copyOnSelect: boolean }) => Object.assign(state, next),
    },
  };
});
vi.mock("../../app/store", () => ({ useShellStore: store.useShellStore }));
vi.mock("../../app/stack", () => ({ shownEntry: () => (shown.id ? { id: shown.id } : undefined) }));

let { DOUBLE_CLICK_MS, linkNumber, openKeyUnlessDoubled } = {} as typeof import("./keyDoubleClick");

// Intent (INA-32 clicks-too): a double-click on a linked task key copies it, so it opens nothing; one click and the keyboard still open.
describe("openKeyUnlessDoubled", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ DOUBLE_CLICK_MS, linkNumber, openKeyUnlessDoubled } = await import("./keyDoubleClick"));
    shown.id = "card-a";
    vi.useFakeTimers();
  });
  afterEach(() => {
    store.useShellStore.setState({ copyOnSelect: false });
    vi.useRealTimers();
  });

  it("opens at once with Copy on select off", () => {
    const open = vi.fn();
    openKeyUnlessDoubled("t1", true, open);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens a single click after one double-click's wait, and a key press at once, with it on", () => {
    store.useShellStore.setState({ copyOnSelect: true });
    const click = vi.fn();
    openKeyUnlessDoubled("t1", true, click);
    expect(click).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(click).toHaveBeenCalledTimes(1);
    const enter = vi.fn();
    openKeyUnlessDoubled("t1", false, enter);
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it("opens nothing for a double-click, and opens again for the next single click", () => {
    store.useShellStore.setState({ copyOnSelect: true });
    const open = vi.fn();
    openKeyUnlessDoubled("t1", true, open);
    vi.advanceTimersByTime(100);
    openKeyUnlessDoubled("t1", true, open);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS * 2);
    expect(open).not.toHaveBeenCalled();
    openKeyUnlessDoubled("t1", true, open);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(open).toHaveBeenCalledTimes(1);
  });

  // Intent (INA-32 clicks-too): only two clicks on the same link make a double-click; clicks on two links to one task open it.
  it("counts two clicks as a double-click only on the same link", () => {
    store.useShellStore.setState({ copyOnSelect: true });
    const a = {};
    const b = {};
    const open = vi.fn();
    openKeyUnlessDoubled(`${linkNumber(a)}:t1`, true, open);
    openKeyUnlessDoubled(`${linkNumber(b)}:t1`, true, open);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(open, "each link's single click opens").toHaveBeenCalledTimes(2);
  });

  // Intent (INA-32): the plan changes double-click copying, not where an ordinary click opens.
  it("opens nothing when another card came to the front before the wait ended, and opens when none did", () => {
    store.useShellStore.setState({ copyOnSelect: true });
    const open = vi.fn();
    openKeyUnlessDoubled("a:t1", true, open);
    shown.id = "card-b";
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(open).not.toHaveBeenCalled();
    openKeyUnlessDoubled("a:t1", true, open);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
