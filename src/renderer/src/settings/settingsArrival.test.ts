import { shellEffectSchema } from "@shared/cards";
import { settingsArrivalSchema } from "@shared/settingsWindow";
import { describe, expect, it } from "vitest";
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
    });
  });

  it("starts a forge sign-in in Integrations, never in Projects", () => {
    expect(arrivalForOpenEffect(effect({ target: "projects", signIn: "github" }))).toEqual({
      settingsSection: "integrations",
      pendingForgeSignIn: "github.com",
    });
  });

  it("names the exact section and row a host card points at, over the target's own tab", () => {
    expect(
      arrivalForOpenEffect(effect({ target: "settings", section: "automation", item: "rule-7" })),
    ).toEqual({
      settingsSection: "automation",
      settingsItem: { section: "automation", item: "rule-7" },
    });
  });

  it("makes the device's link on arrival at Devices", () => {
    expect(arrivalForOpenEffect(effect({ target: "devices", make: "link" }))).toEqual({
      settingsSection: "devices",
      pendingDeviceArrival: { make: "link" },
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
    expect(places.map((place) => windowArrival(place))).toEqual([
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
