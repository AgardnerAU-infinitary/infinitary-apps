import { describe, expect, it } from "vitest";
import { releaseSelects } from "./copyOnSelect";

// Intent: the approved plan (INA-32) copies only a selection the person's own gesture made, and INA-41's review of the release rule.
const at = { x: 100, y: 100 };
const far = { x: 220, y: 104 };
const made = (words = "selected words") => ({ changes: 4, words });
const untouched = (words = "selected words") => ({ changes: 0, words });

describe("releaseSelects", () => {
  it("copies a drag that made a selection", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, made())).toBe(true);
  });

  it("copies the same words selected again, since the gesture made them", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, made("same"))).toBe(true);
  });

  it("copies nothing when a drag leaves an old selection the gesture never touched", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, untouched())).toBe(false);
  });

  it("copies a double-click and a triple-click that selected", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, made("INA-32"))).toBe(true);
    expect(releaseSelects({ ...at, clicks: 3 }, at, made())).toBe(true);
  });

  it("copies nothing for a multi-click on something that selects no new words", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, untouched())).toBe(false);
    expect(releaseSelects({ ...at, clicks: 3 }, at, untouched())).toBe(false);
  });

  it("copies nothing for a click that left no words", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, at, made(""))).toBe(false);
  });

  it("copies nothing for a movement shorter than a drag", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, { x: 102, y: 101 }, made())).toBe(false);
  });

  it("copies nothing for blank space", () => {
    expect(releaseSelects({ ...at, clicks: 2 }, at, made("\n"))).toBe(false);
  });
});
