import { shellEffectSchema } from "@shared/cards";
import { settingsArrivalSchema } from "@shared/settingsWindow";
import { describe, expect, it } from "vitest";
import { arrivalForOpenEffect, arrivalForWrapped } from "./settingsArrival";

// The captain asked for a card's Settings button to open Settings beside the card
// (INA-118): the arrival is what that window needs to land where the card says.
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

  it("is always something the host's channel accepts", () => {
    const arrivals = [
      arrivalForOpenEffect(effect({ target: "subscriptions", addAccount: "openai" })),
      arrivalForOpenEffect(effect({ target: "devices", addressForm: true })),
      arrivalForWrapped(),
    ];
    for (const arrival of arrivals)
      expect(settingsArrivalSchema.safeParse(arrival).success).toBe(true);
  });
});
