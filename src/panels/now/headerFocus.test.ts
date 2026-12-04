import { describe, expect, it } from "vitest";
import { HeaderFocus } from "./headerFocus";

// INA-101's review: focus on a group header that unmounts falls back to the
// list's stop, and a header the person already left never takes it back.
const header = (isConnected: boolean) => ({ isConnected, matches: () => true });
const BODY = {};

describe("focus on a group header that leaves the page", () => {
  it("is recovered once, only when focus fell to the page", () => {
    const held = new HeaderFocus();
    const open = header(true);
    held.focused(open);
    expect(held.gone(BODY, BODY)).toBe(false);
    const removed = header(false);
    held.focused(removed);
    expect(held.gone({}, BODY)).toBe(false);
    expect(held.gone(BODY, BODY)).toBe(true);
    expect(held.gone(BODY, BODY)).toBe(false);
  });

  it("is not recovered after the person moved off the header by an ordinary blur", () => {
    const held = new HeaderFocus();
    const target = { isConnected: true, matches: () => true };
    held.focused(target);
    held.blurred(target);
    target.isConnected = false;
    expect(held.gone(BODY, BODY)).toBe(false);
  });

  it("is still recovered when the blur came from the removal itself", () => {
    const held = new HeaderFocus();
    const target = { isConnected: true, matches: () => true };
    held.focused(target);
    target.isConnected = false;
    held.blurred(target);
    expect(held.gone(BODY, BODY)).toBe(true);
  });
});
