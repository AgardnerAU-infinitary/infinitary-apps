import { describe, expect, it } from "vitest";
import { appearanceLines } from "./appearanceActions";
import * as m from "./i18n/messages.generated";
import { DEFAULT_APPEARANCE } from "./preferences";

// Intent: INA-32's plan has the first mate switch Copy on select as Settings does; INA-41's review wants its Activity line from the translated catalog.
const line = appearanceLines["copy-on-select"];

describe("the first mate's Copy on select line", () => {
  it("turns the switch on or off on top of the look it is given and says so in the catalog's words", () => {
    expect(line.toRequest({ on: true }, DEFAULT_APPEARANCE)).toEqual([
      { ...DEFAULT_APPEARANCE, copyOnSelect: true },
    ]);
    expect(line.toRequest({ on: false }, { ...DEFAULT_APPEARANCE, copyOnSelect: true })).toEqual([
      { ...DEFAULT_APPEARANCE, copyOnSelect: false },
    ]);
    expect(line.done({ on: true })).toBe(m.settingsAppearanceCopyOnSelectOn());
    expect(line.done({ on: false })).toBe(m.settingsAppearanceCopyOnSelectOff());
    expect(m.settingsAppearanceCopyOnSelectOn()).not.toBe(m.settingsAppearanceCopyOnSelectOff());
  });
});
