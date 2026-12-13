import { shellEffectSchema } from "@shared/cards";
import { settingsArrivalSchema } from "@shared/settingsWindow";
import { describe, expect, it, vi } from "vitest";
import { arrivalForOpenEffect, arrivalForWrapped, windowArrival } from "./settingsArrival";

// The captain asked for a card's Settings button to open Settings beside the card
// (INA-118) and, on review, for the window to open the section and not the row.
const effect = (value: Record<string, unknown>) =>
  shellEffectSchema.parse({ kind: "open", ...value });

describe("the arrival a card's open effect names", () => {
  it("lands on a model account's row to sign in again, with its group", () => {
    expect(
      arrivalForOpenEffect(
        effect({ target: "subscriptions", restoreAccountId: "claude-1@mac-mini" }),
      ),
    ).toEqual({
      settingsSection: "subscriptions",
      accountArrival: { group: "mac-mini", accountId: "claude-1" },
      settingsLanding: null,
    });
  });

  it("starts a forge sign-in in Integrations, never in Projects", () => {
    expect(arrivalForOpenEffect(effect({ target: "projects", signIn: "github" }))).toEqual({
      settingsSection: "integrations",
      pendingForgeSignIn: "github.com",
      settingsLanding: null,
    });
  });

  it("names the exact section and row a host card points at, over the target's own tab", () => {
    expect(
      arrivalForOpenEffect(effect({ target: "settings", section: "automation", item: "rule-7" })),
    ).toEqual({
      settingsSection: "automation",
      settingsItem: { section: "automation", item: "rule-7" },
      settingsLanding: null,
    });
  });

  it("makes the device's link on arrival at Devices", () => {
    expect(arrivalForOpenEffect(effect({ target: "devices", make: "link" }))).toEqual({
      settingsSection: "devices",
      pendingDeviceArrival: { make: "link" },
      settingsLanding: null,
    });
  });

  it("opens Usage's Wrapped view for the Wrapped door", () => {
    expect(arrivalForWrapped()).toEqual({ settingsSection: "usage", wrapped: "elsewhere" });
  });

  it("hands the Settings window the section alone, never the row or its work", () => {
    const places = [
      arrivalForOpenEffect(
        effect({ target: "subscriptions", restoreAccountId: "claude-1@mac-mini" }),
      ),
      arrivalForOpenEffect(effect({ target: "projects", signIn: "github" })),
      arrivalForOpenEffect(effect({ target: "settings", section: "automation", item: "rule-7" })),
      arrivalForOpenEffect(effect({ target: "devices", make: "link" })),
      arrivalForWrapped(),
    ];
    expect(places.map((place) => windowArrival(place, true))).toEqual([
      { settingsSection: "subscriptions" },
      { settingsSection: "integrations" },
      { settingsSection: "automation" },
      { settingsSection: "devices" },
      // Wrapped only reads, so a card's Wrapped button still opens that view in the window.
      { settingsSection: "usage", wrapped: "elsewhere" },
    ]);
    for (const place of places)
      expect(settingsArrivalSchema.safeParse(windowArrival(place)).success).toBe(true);
  });

  it("hands the window what a command or the Wrapped door names, which a card's press does not", () => {
    const runbooks = {
      settingsSection: "runbooks",
      focus: { place: "[data-runbooks-open-folder]", mode: "click" as const },
    };
    expect(windowArrival(runbooks)).toEqual(runbooks);
    expect(windowArrival({ settingsSection: "usage", wrapped: "door" })).toEqual({
      settingsSection: "usage",
      wrapped: "door",
    });
    const sheet = { settingsSection: "subscriptions", readerSheet: { account: "codex-1" } };
    expect(windowArrival(sheet)).toEqual(sheet);
    expect(windowArrival(sheet, true)).toEqual({ settingsSection: "subscriptions" });
    expect(settingsArrivalSchema.safeParse(windowArrival(runbooks)).success).toBe(true);
  });

  it("refuses a row or a one-shot action in the window's arrival", () => {
    expect(
      settingsArrivalSchema.safeParse({
        settingsSection: "integrations",
        pendingForgeSignIn: "github.com",
      }).success,
    ).toBe(false);
  });
});

describe("work a window arrival queues", () => {
  it("is not done for an arrival a newer one replaced", async () => {
    // A click queued for the Runbooks folder must not run once another arrival replaced it.
    const { applyWindowWork, retireWindowWork } = await import("./settingsArrival");
    const clicks: string[] = [];
    const frames: Array<() => void> = [];
    let drawn = false;
    const frame = () => {
      drawn = true;
      while (frames.length > 0) frames.shift()?.();
      drawn = false;
    };
    const target = { click: () => clicks.push("clicked"), focus: () => {} };
    vi.stubGlobal("CSS", { escape: (v: string) => v });
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("document", {
      activeElement: null,
      querySelector: () => (drawn ? target : null),
    });
    const click = { place: "[data-runbooks]", mode: "click" as const };
    const runbooks = (delivery: number, expiresAt?: number) =>
      applyWindowWork({ delivery, expiresAt, settingsSection: "runbooks", focus: click });
    // A replaced arrival never clicks.
    runbooks(1);
    applyWindowWork({ delivery: 2, settingsSection: "usage" });
    frame();
    expect(clicks).toEqual([]);
    // A cancel for the arrival that was cancelled drops its click.
    runbooks(3);
    retireWindowWork(3);
    frame();
    expect(clicks).toEqual([]);
    // A late cancel for an older arrival leaves the newer one's single click intact.
    runbooks(4);
    retireWindowWork(3);
    frame();
    expect(clicks).toEqual(["clicked"]);
    // Work queued before its deadline and run after it does nothing.
    runbooks(5, Date.now() - 1);
    frame();
    expect(clicks).toEqual(["clicked"]);
    vi.unstubAllGlobals();
  });
});
