import { OWN_WINDOW_WORDS, type OwnWindowAsked } from "@shared/ownWindow";
import { describe, expect, it, vi } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { OwnWindow } from "./ownWindow";

// INF-3660's plan, the rule the captain approved: a first mate a command started keeps the
// settings, and only this computer's window touches the desktop (docs/run.md, "The window
// opened beside it").
describe("this computer's window, as a first mate a command started asks it", () => {
  function connection() {
    const gone: (() => void)[] = [];
    const viewer: BrowserViewer = { show: () => {}, onGone: (listener) => gone.push(listener) };
    return {
      viewer,
      drop: () => {
        for (const listener of gone.splice(0)) listener();
      },
    };
  }

  function firstMate() {
    const sent: OwnWindowAsked[] = [];
    return { sent, own: new OwnWindow((asked) => sent.push(asked)) };
  }

  it("says plainly that no window is open to ask", async () => {
    const { own, sent } = firstMate();
    expect(own.open()).toBe(false);
    await expect(own.ask({ kind: "start-at-login" })).rejects.toThrow(OWN_WINDOW_WORDS.noWindow);
    expect(sent).toEqual([]);
  });

  // Intent (INA-41 round 20, the captain's Off choice): a command just started cannot yet say a window that outlived the last one is absent.
  it("treats a fresh command's missing window as unknown until it could have reconnected, then as absent", () => {
    vi.useFakeTimers();
    try {
      const { own } = firstMate();
      expect(own.lostContact()).toBe(true);
      vi.advanceTimersByTime(10_001);
      expect(own.lostContact()).toBe(false);
      const later = firstMate().own;
      later.here(connection().viewer);
      expect(later.lostContact()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks the window that said it is open, and hears its answer", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    expect(own.open()).toBe(true);
    const asked = own.ask({ kind: "start-at-login", set: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ask).toEqual({ kind: "start-at-login", set: true });
    // An answer to nothing asked, or of another kind, changes nothing.
    own.answer("nobody", { kind: "start-at-login", enabled: false });
    own.answer(sent[0]?.id ?? "", { kind: "choose-files", paths: [] });
    own.answer(sent[0]?.id ?? "", { kind: "start-at-login", enabled: true });
    await expect(asked).resolves.toEqual({ kind: "start-at-login", enabled: true });
  });

  it("forgets an ask the window did not answer in time, so a late answer changes nothing", async () => {
    vi.useFakeTimers();
    try {
      const { own, sent } = firstMate();
      own.here(connection().viewer);
      const asked = own.ask(
        { kind: "copy-on-select", step: "stop", transaction: "t1" },
        { ms: 3000, error: new Error("silent") },
      );
      const refused = expect(asked).rejects.toThrow("silent");
      await vi.advanceTimersByTimeAsync(3000);
      await refused;
      const late = own.ask({ kind: "copy-on-select", step: "resume", transaction: "t1" });
      own.answer(sent[0]?.id ?? "", { kind: "copy-on-select" });
      own.answer(sent[1]?.id ?? "", { kind: "copy-on-select" });
      await expect(late, "only the second ask was still waiting").resolves.toEqual({
        kind: "copy-on-select",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes on what the window could not do, in the window's words", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    const asked = own.ask({ kind: "choose-files", multiple: false });
    own.answer(sent[0]?.id ?? "", { kind: "failed", message: "The picker could not open." });
    await expect(asked).rejects.toThrow("The picker could not open.");
  });

  it("forgets a window whose connection dropped, and ends what it was asked", async () => {
    const { own } = firstMate();
    const window = connection();
    own.here(window.viewer);
    const asked = own.ask({ kind: "choose-files", multiple: true });
    window.drop();
    await expect(asked).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
    expect(own.open()).toBe(false);
    // The window opened again is asked on its new connection; the old one's drop is old news.
    const again = connection();
    own.here(again.viewer);
    window.drop();
    expect(own.open()).toBe(true);
  });
});
