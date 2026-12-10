import { describe, expect, it } from "vitest";
import {
  keepReachable,
  placeBeside,
  SettingsWindowSlot,
  settingsMinimum,
} from "./settingsWindowRules";

// The approved plan (INA-120, spec 8): first opens beside the main window on the
// side with more screen room.
describe("where the Settings window first opens", () => {
  const screen = { x: 0, y: 0, width: 2560, height: 1400 };

  it("sits on the right when the main window leaves more room there", () => {
    const main = { x: 100, y: 80, width: 1200, height: 800 };
    expect(placeBeside(main, screen)).toEqual({ x: 1300, y: 80, width: 960, height: 760 });
  });

  it("sits on the left when the main window is pushed to the right", () => {
    const main = { x: 1300, y: 80, width: 1200, height: 800 };
    expect(placeBeside(main, screen)).toEqual({ x: 340, y: 80, width: 960, height: 760 });
  });

  // The window cannot be made narrower than the smallest window the app makes (960).
  it("sits over the main window rather than beside it in less width than the window can have", () => {
    const main = { x: 100, y: 80, width: 1200, height: 800 };
    const narrow = { x: 0, y: 0, width: 1900, height: 1400 };
    expect(placeBeside(main, narrow)).toEqual({ x: 140, y: 80, width: 960, height: 760 });
  });

  it("overlaps the main window's corner where neither side has room", () => {
    const main = { x: 0, y: 0, width: 1440, height: 900 };
    const laptop = { x: 0, y: 0, width: 1440, height: 900 };
    expect(placeBeside(main, laptop)).toEqual({ x: 40, y: 0, width: 960, height: 760 });
  });
});

describe("a window left where a display has since changed", () => {
  it("comes back inside the display's work area", () => {
    const left = { x: 3000, y: 200, width: 960, height: 760 };
    expect(keepReachable(left, { x: 0, y: 0, width: 1440, height: 900 })).toEqual({
      x: 480,
      y: 140,
      width: 960,
      height: 760,
    });
  });

  it("stays where it was while the display still holds it", () => {
    const left = { x: 300, y: 100, width: 960, height: 760 };
    expect(keepReachable(left, { x: 0, y: 0, width: 2560, height: 1400 })).toEqual(left);
  });
});

describe("the one Settings window", () => {
  it("holds the open window, and keeps its first arrival until the page has read it, and drops it when taken", () => {
    const slot = new SettingsWindowSlot<string>();
    expect(slot.window()).toBeNull();
    slot.made("window-1", { settingsSection: "devices" });
    expect(slot.window()).toBe("window-1");
    expect(slot.peek()).toEqual({ settingsSection: "devices" });
    // A page that starts twice reads it twice; a later arrival or a reload drops it.
    expect(slot.peek()).toEqual({ settingsSection: "devices" });
    expect(slot.take()).toEqual({ settingsSection: "devices" });
    expect(slot.peek()).toBeUndefined();
  });

  it("keeps only the newest arrival before the page has taken one", () => {
    const slot = new SettingsWindowSlot<string>();
    slot.made("window-1", { settingsSection: "devices" });
    slot.hold({ settingsSection: "usage" });
    expect(slot.take()).toEqual({ settingsSection: "usage" });
  });

  it("is free again once the window closed, and forgets what it held", () => {
    const slot = new SettingsWindowSlot<string>();
    slot.made("window-1", { settingsSection: "devices" });
    slot.gone("window-1");
    expect(slot.window()).toBeNull();
    expect(slot.take()).toBeUndefined();
  });

  it("ignores another window closing", () => {
    const slot = new SettingsWindowSlot<string>();
    slot.made("window-2", {});
    slot.gone("window-1");
    expect(slot.window()).toBe("window-2");
  });
});

// The review's placement finding: on a work area smaller than the app's smallest window, the
// native minimum must not exceed the display, or the window's controls fall off screen.
describe("the Settings window's smallest size on a display", () => {
  it("is the app's smallest window where it fits", () => {
    expect(settingsMinimum({ x: 0, y: 0, width: 1440, height: 900 })).toEqual({
      width: 960,
      height: 640,
    });
  });

  it("is the whole work area where that is smaller", () => {
    expect(settingsMinimum({ x: 0, y: 25, width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600,
    });
  });
});
