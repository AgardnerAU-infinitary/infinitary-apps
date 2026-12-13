import { afterEach, describe, expect, it } from "vitest";
import { useShellStore } from "./store";

describe("claimSettingsItem", () => {
  afterEach(() => useShellStore.setState(useShellStore.getInitialState(), true));

  it("takes the request an effect read and clears it", () => {
    const request = { section: "devices", item: "phone" };
    useShellStore.setState({ settingsItem: request });
    expect(useShellStore.getState().claimSettingsItem(request)).toBe(true);
    expect(useShellStore.getState().settingsItem).toBeNull();
  });

  it("leaves a newer request for the same row to the effect that read it", () => {
    const earlier = { section: "devices", item: "phone" };
    const newer = { section: "devices", item: "phone" };
    useShellStore.setState({ settingsItem: earlier });
    useShellStore.setState({ settingsItem: newer });
    expect(useShellStore.getState().claimSettingsItem(earlier)).toBe(false);
    expect(useShellStore.getState().settingsItem).toBe(newer);
    expect(useShellStore.getState().claimSettingsItem(newer)).toBe(true);
  });
});
