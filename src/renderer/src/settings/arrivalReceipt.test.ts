import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The captain chose that the window opens the section and not the row, and that a language change
// (which starts the window's page tree over) must not lose a section still coming up.
let shown: Set<string>;
let frames: Array<() => void>;

async function load() {
  vi.resetModules();
  return import("./arrivalReceipt");
}

function runFrames() {
  const due = frames;
  frames = [];
  for (const frame of due) frame();
}

beforeEach(() => {
  shown = new Set();
  frames = [];
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (shown.has(selector) ? {} : null),
  });
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a section still coming up when the page starts over", () => {
  it("is asked for again by the remounted page, and answered drawn once it is up", async () => {
    const { drawArrival, resumeArrival } = await load();
    const set = vi.fn();
    const answers: Array<[number, string]> = [];
    const answer = (delivery: number, how: string) => answers.push([delivery, how]);
    expect(drawArrival({ delivery: 7, settingsSection: "devices" }, set, answer)).toBe(true);
    expect(set).toHaveBeenLastCalledWith({
      view: "settings",
      settingsSection: "devices",
      settingsItem: null,
      settingsLanding: null,
    });
    runFrames();
    expect(answers).toEqual([]);

    const again = vi.fn();
    resumeArrival(again);
    expect(again).toHaveBeenCalledWith({ settingsSection: "devices" });

    shown.add('[data-settings-section="devices"]');
    runFrames();
    expect(answers).toEqual([[7, "drawn"]]);
  });

  it("clears the row an earlier arrival named when a card names no section", async () => {
    const { drawArrival } = await load();
    const set = vi.fn();
    expect(drawArrival({ delivery: 9 }, set, vi.fn())).toBe(true);
    expect(set).toHaveBeenLastCalledWith({
      view: "settings",
      settingsItem: null,
      settingsLanding: null,
    });
  });

  it("asks for nothing once the section was drawn, so a later remount keeps the person's tab", async () => {
    const { drawArrival, resumeArrival } = await load();
    shown.add('[data-settings-section="devices"]');
    const answers: Array<[number, string]> = [];
    drawArrival({ delivery: 3, settingsSection: "devices" }, vi.fn(), (d, how) =>
      answers.push([d, how]),
    );
    runFrames();
    expect(answers).toEqual([[3, "drawn"]]);
    const again = vi.fn();
    resumeArrival(again);
    expect(again).not.toHaveBeenCalled();
  });

  it("does not show an arrival the page already drew when it reads it again after the remount", async () => {
    const { drawArrival } = await load();
    const set = vi.fn();
    drawArrival({ delivery: 5, settingsSection: "devices" }, set, vi.fn());
    expect(drawArrival({ delivery: 5, settingsSection: "devices" }, set, vi.fn())).toBe(false);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing after the host cancelled that delivery", async () => {
    const { cancelArrival, drawArrival, resumeArrival } = await load();
    drawArrival({ delivery: 9, settingsSection: "devices" }, vi.fn(), vi.fn());
    cancelArrival(9);
    const again = vi.fn();
    resumeArrival(again);
    expect(again).not.toHaveBeenCalled();
  });

  it("shows nothing of a delivery the host cancelled and the page reads afterwards", async () => {
    const { cancelArrival, drawArrival } = await load();
    const set = vi.fn();
    cancelArrival(11);
    expect(drawArrival({ delivery: 11, settingsSection: "devices" }, set, vi.fn())).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });

  it("shows nothing of an arrival read after the time the host stopped waiting for it", async () => {
    const { drawArrival, resumeArrival } = await load();
    const set = vi.fn();
    const answers: Array<[number, string]> = [];
    const late = { delivery: 13, expiresAt: Date.now() - 1, settingsSection: "devices" };
    expect(drawArrival(late, set, (d, how) => answers.push([d, how]))).toBe(false);
    runFrames();
    expect(set).not.toHaveBeenCalled();
    expect(answers).toEqual([]);
    const again = vi.fn();
    resumeArrival(again);
    expect(again).not.toHaveBeenCalled();
  });
});
