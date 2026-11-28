import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../app/store";
import { DOUBLE_CLICK_MS, linkNumber, openKeyUnlessDoubled } from "./keyDoubleClick";

// Intent (INA-32 clicks-too): a double-click on a linked task key copies it, so it opens nothing; one click and the keyboard still open.
describe("openKeyUnlessDoubled", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    useShellStore.setState({ copyOnSelect: false });
    vi.useRealTimers();
  });

  it("opens at once with Copy on select off", () => {
    const open = vi.fn();
    openKeyUnlessDoubled("t1", true, open);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens a single click after one double-click's wait, and a key press at once, with it on", () => {
    useShellStore.setState({ copyOnSelect: true });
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
    useShellStore.setState({ copyOnSelect: true });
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
    useShellStore.setState({ copyOnSelect: true });
    const a = {};
    const b = {};
    const open = vi.fn();
    openKeyUnlessDoubled(`${linkNumber(a)}:t1`, true, open);
    openKeyUnlessDoubled(`${linkNumber(b)}:t1`, true, open);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(open, "each link's single click opens").toHaveBeenCalledTimes(2);
    expect(linkNumber(a)).toBe(linkNumber(a));
    expect(linkNumber(a)).not.toBe(linkNumber(b));
  });
});
