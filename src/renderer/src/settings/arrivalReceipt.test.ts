import type { SettingsArrival } from "@shared/settingsWindow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  arrivalGeneration,
  arrivalMissed,
  claimArrival,
  deliveryRetired,
  releaseArrival,
  wasMissed,
} from "./arrivalMissed";
import { cancelArrival, drawArrival, resumeArrival } from "./arrivalReceipt";

// INA-122's review of the Settings window: an arrival's work and result belong to its own
// delivery, a place still coming up survives a language change, and a page too slow to read an
// arrival before the host gave up on it does not carry it out.

let frames: Array<() => void> = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  // No page draws any section, so a place with a section never comes up on its own.
  vi.stubGlobal("document", { querySelector: () => null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const tick = () => {
  const run = frames;
  frames = [];
  for (const frame of run) frame();
};

describe("work an arrival's tab started", () => {
  it("lets the delivery that began it, and only that one, mark a miss", () => {
    drawArrival({ delivery: 101, settingsSection: "devices" }, vi.fn(), vi.fn());
    const began = arrivalGeneration();
    drawArrival({ delivery: 102, settingsSection: "devices" }, vi.fn(), vi.fn());

    arrivalMissed("pendingPrivateSite", began);
    expect(wasMissed("pendingPrivateSite")).toBe(false);

    arrivalMissed("pendingPrivateSite", arrivalGeneration());
    expect(wasMissed("pendingPrivateSite")).toBe(true);
    cancelArrival(102);
  });

  it("is taken once per value, and only its owner gives it back", () => {
    expect(claimArrival("pendingForgeSignIn", "github.com")).toBe(true);
    expect(claimArrival("pendingForgeSignIn", "github.com")).toBe(false);
    expect(claimArrival("pendingForgeSignIn", "google")).toBe(true);
    releaseArrival("pendingForgeSignIn", "github.com");
    expect(claimArrival("pendingForgeSignIn", "google")).toBe(false);
    releaseArrival("pendingForgeSignIn", "google");
    expect(claimArrival("pendingForgeSignIn", "google")).toBe(true);
    releaseArrival("pendingForgeSignIn", "google");
  });
});

describe("a place still coming up", () => {
  it("asks for its section again when the page starts over, without drawing it twice", () => {
    const arrival: SettingsArrival = { delivery: 111, settingsSection: "devices" };
    const set = vi.fn();
    const answer = vi.fn();
    drawArrival(arrival, set, answer);
    set.mockClear();

    // The page remounted: the host's slot is empty, so only the page's own memory knows the place.
    resumeArrival(set);
    expect(set).toHaveBeenCalledWith({ settingsSection: "devices" });

    drawArrival(arrival, set, answer);
    expect(set).toHaveBeenCalledTimes(1);
    expect(answer).not.toHaveBeenCalledWith(111, expect.anything());
    cancelArrival(111);
  });

  it("is not resumed once the host gave up on it", () => {
    const set = vi.fn();
    drawArrival({ delivery: 121, settingsSection: "devices" }, vi.fn(), vi.fn());
    cancelArrival(121);
    resumeArrival(set);
    expect(set).not.toHaveBeenCalled();
    expect(deliveryRetired(121)).toBe(true);
  });
});

describe("an arrival the host stopped waiting for", () => {
  it("is neither drawn nor answered, and its deferred work is retired", () => {
    const set = vi.fn();
    const answer = vi.fn();
    drawArrival(
      { delivery: 131, settingsSection: "devices", expiresAt: Date.now() - 1 },
      set,
      answer,
    );
    tick();
    expect(set).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(deliveryRetired(131)).toBe(true);
  });

  it("retires the deferred work of one a newer place replaced", () => {
    const answer = vi.fn();
    drawArrival({ delivery: 141, settingsSection: "devices" }, vi.fn(), answer);
    drawArrival({ delivery: 142, settingsSection: "projects" }, vi.fn(), answer);
    expect(answer).toHaveBeenCalledWith(141, "replaced");
    expect(deliveryRetired(141)).toBe(true);
    expect(deliveryRetired(142)).toBe(false);
    cancelArrival(142);
  });
});
