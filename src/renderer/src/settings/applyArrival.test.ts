import { afterEach, describe, expect, it } from "vitest";
import { useShellStore } from "../app/store";
import { onPlaceWorkRetired } from "./placeWork";
import { applyArrival } from "./settingsArrival";

/**
 * INA-121 review: Settings drawn in place (a Find a setting pick inside the Settings window, a
 * command, a fallback) is a newer arrival like one the host delivers, so row work an earlier
 * pointing left waiting stops.
 */
describe("applyArrival", () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    useShellStore.setState(useShellStore.getInitialState(), true);
  });

  it("stops the row work an earlier arrival left waiting", () => {
    let stopped = 0;
    stops.push(onPlaceWorkRetired(() => (stopped += 1)));
    applyArrival({ settingsSection: "appearance" }, useShellStore.setState);
    expect(stopped).toBe(1);
  });
});
