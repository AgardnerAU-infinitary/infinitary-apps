import { describe, expect, it } from "vitest";
import { Gesture, mayBeSelection, releaseSelects } from "./copyOnSelect";

// Intent: the approved plan (INA-32) copies only a selection the person's own gesture made, and INA-41's review of the release rule.
const at = { x: 100, y: 100 };
const far = { x: 220, y: 104 };
const made = (words = "selected words") => ({ changes: 4, words });
const untouched = (words = "selected words") => ({ changes: 0, words });

describe("mayBeSelection", () => {
  it("reads no frame for a plain click, and does for a drag or a second click", () => {
    expect(mayBeSelection({ ...at, clicks: 1 }, { x: 102, y: 101 })).toBe(false);
    expect(mayBeSelection({ ...at, clicks: 1 }, far)).toBe(true);
    expect(mayBeSelection({ ...at, clicks: 2 }, at)).toBe(true);
  });
});

describe("releaseSelects", () => {
  it("copies a drag that made a selection", () => {
    expect(releaseSelects({ ...at, clicks: 1 }, far, made())).toBe(true);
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

describe("Gesture", () => {
  const press = { x: 1, y: 1, clicks: 1 };

  it("hands a release its press once", () => {
    const g = new Gesture();
    g.press(press);
    const taken = g.release();
    expect(taken?.press).toEqual(press);
    expect(g.release()).toBeNull();
  });

  it("drops a release once a later press, key, blur or opt-out came", () => {
    const g = new Gesture();
    g.press(press);
    const taken = g.release();
    if (!taken) throw new Error("a press was held");
    expect(g.holds(taken, "1:1")).toBe(true);
    g.press(press);
    expect(g.holds(taken, "1:1")).toBe(false);
    const second = g.release();
    g.end();
    expect(second && g.holds(second, "1:1")).toBe(false);
  });

  it("holds no release for a right or middle press, or one while off", () => {
    const g = new Gesture();
    g.press(press);
    g.press(null);
    expect(g.release()).toBeNull();
  });

  it("drops a release for a frame that navigated after the press, and only for that frame", () => {
    const g = new Gesture();
    g.navigate("1:2");
    g.press(press);
    const taken = g.release();
    if (!taken) throw new Error("a press was held");
    expect(g.holds(taken, "1:2")).toBe(true);
    g.navigate("1:2");
    expect(g.holds(taken, "1:2")).toBe(false);
    expect(g.holds(taken, "1:3")).toBe(true);
  });
});
