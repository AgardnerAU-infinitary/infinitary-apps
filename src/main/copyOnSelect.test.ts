import { describe, expect, it } from "vitest";
import { releaseSelects } from "./copyOnSelect";

// Intent: INA-41's review of the Copy on select hook (selection made anew, identical words, stale selection).
const at = { x: 100, y: 100 };
const far = { x: 220, y: 104 };
const words = (changes: number, text = "selected words") => ({ changes, words: text });

describe("releaseSelects", () => {
  it("copies a drag that made a selection", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, words(3), words(4))).toBe(true);
  });

  it("copies when the new selection has the same words as the one before the press", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, words(3, "same"), words(4, "same"))).toBe(
      true,
    );
  });

  it("copies nothing when a focus move left an old selection and no new one was made", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, words(3), words(3))).toBe(false);
  });

  it("copies a double-click and a triple-click that selected", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, words(3, "Copy"), words(4, "Copy"))).toBe(true);
    expect(releaseSelects({ ...at, clicks: 3 }, at, words(4), words(5))).toBe(true);
  });

  it("copies nothing for a double-click that selected nothing new", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, words(3), words(3))).toBe(false);
  });

  it("copies nothing for a click that selected no words", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, at, words(3), words(4, ""))).toBe(false);
  });

  it("copies nothing for a movement shorter than a drag", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, { x: 102, y: 101 }, words(3), words(4))).toBe(
      false,
    );
  });

  it("copies nothing for blank space", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, words(3), words(4, "\n"))).toBe(false);
  });

  it("copies nothing from a frame that was not read at the press", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, undefined, words(1))).toBe(false);
  });
});
