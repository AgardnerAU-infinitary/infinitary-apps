import { describe, expect, it } from "vitest";
import { placeBeside, SettingsWindowSlot } from "./settingsWindowRules";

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

  it("takes the room there is, never off the display", () => {
    const main = { x: 100, y: 80, width: 1200, height: 800 };
    const narrow = { x: 0, y: 0, width: 1900, height: 1400 };
    expect(placeBeside(main, narrow)).toEqual({ x: 1300, y: 80, width: 600, height: 760 });
  });

  it("overlaps the main window's corner where neither side has room", () => {
    const main = { x: 0, y: 0, width: 1440, height: 900 };
    const laptop = { x: 0, y: 0, width: 1440, height: 900 };
    expect(placeBeside(main, laptop)).toEqual({ x: 40, y: 0, width: 960, height: 760 });
  });
});

describe("the one Settings window", () => {
  it("holds the open window, and hands its first arrival over once", () => {
    const slot = new SettingsWindowSlot<string>();
    expect(slot.window()).toBeNull();
    slot.made("window-1", { settingsSection: "devices" });
    expect(slot.window()).toBe("window-1");
    expect(slot.take()).toEqual({ settingsSection: "devices" });
    expect(slot.take()).toBeUndefined();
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
