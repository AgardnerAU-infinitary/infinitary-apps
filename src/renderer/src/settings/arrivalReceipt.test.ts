import type { SettingsArrival } from "@shared/settingsWindow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../app/store";
import {
  acknowledgeArrival,
  beginArrivalWork,
  beginDelivery,
  deliveryRetired,
  liveArrival,
  useArrivalSerial,
  wasMissed,
} from "./arrivalMissed";
import { cancelArrival, drawArrival, resumeArrival } from "./arrivalReceipt";
import { applyArrival } from "./settingsArrival";

// INA-122's review of the Settings window: an arrival's work and result belong to its own
// delivery, a place still coming up survives a language change, and a page too slow to start an
// arrival before the host gave up on it does not carry it out.

let frames: Array<() => void> = [];
const set = useShellStore.setState;

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  // No page draws any section, so a place with a section never comes up on its own.
  vi.stubGlobal("document", { querySelector: () => null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  set({ pendingPrivateSite: null });
});

describe("work a tab started for a delivery", () => {
  it("lets a newer delivery naming the same site take over, and the older completion change nothing", () => {
    drawArrival({ delivery: 101, pendingPrivateSite: "a.example" }, set, vi.fn());
    const older = beginArrivalWork("pendingPrivateSite", "a.example");
    expect(older).not.toBeNull();
    // A remounted tab sees the same delivery's field again and does not start it twice.
    expect(beginArrivalWork("pendingPrivateSite", "a.example")).toBeNull();

    drawArrival({ delivery: 102, pendingPrivateSite: "a.example" }, set, vi.fn());
    const newer = beginArrivalWork("pendingPrivateSite", "a.example");
    expect(newer).not.toBeNull();
    expect(older?.live()).toBe(false);
    expect(older?.owns()).toBe(false);

    // The older one answers last: the newer delivery's field and outcome stand.
    older?.finish(true);
    expect(useShellStore.getState().pendingPrivateSite).toBe("a.example");
    expect(wasMissed("pendingPrivateSite")).toBe(false);
    expect(newer?.owns()).toBe(true);

    newer?.finish(true);
    expect(useShellStore.getState().pendingPrivateSite).toBeNull();
    expect(wasMissed("pendingPrivateSite")).toBe(true);
    cancelArrival(102);
  });
});

describe("a place still coming up", () => {
  it("asks for its section again when the page starts over, without drawing it twice", () => {
    const arrival: SettingsArrival = { delivery: 111, settingsSection: "devices" };
    const spy = vi.fn();
    const answer = vi.fn();
    drawArrival(arrival, spy, answer);
    spy.mockClear();

    // The page remounted: the host's slot is empty, so only the page's own memory knows the place.
    resumeArrival(spy);
    expect(spy).toHaveBeenCalledWith({ settingsSection: "devices" });

    drawArrival(arrival, spy, answer);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(answer).not.toHaveBeenCalledWith(111, expect.anything());
    cancelArrival(111);
  });

  it("is not resumed once the host gave up on it", () => {
    const spy = vi.fn();
    drawArrival({ delivery: 121, settingsSection: "devices" }, vi.fn(), vi.fn());
    cancelArrival(121);
    resumeArrival(spy);
    expect(spy).not.toHaveBeenCalled();
    expect(deliveryRetired(121)).toBe(true);
  });
});

describe("an arrival the host stopped waiting for", () => {
  it("is neither drawn nor answered when read late, and its deferred work is retired", () => {
    const spy = vi.fn();
    const answer = vi.fn();
    drawArrival(
      { delivery: 131, settingsSection: "devices", expiresAt: Date.now() - 1 },
      spy,
      answer,
    );
    expect(spy).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(deliveryRetired(131)).toBe(true);
  });

  it("is taken back at its deadline when it was read in time, so a delayed tab starts nothing", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const answer = vi.fn();
    drawArrival(
      { delivery: 141, pendingPrivateSite: "late.example", expiresAt: 1_000_000 + 5_000 },
      set,
      answer,
    );
    expect(useShellStore.getState().pendingPrivateSite).toBe("late.example");

    vi.setSystemTime(1_000_000 + 5_001);
    vi.advanceTimersByTime(5_001);
    expect(useShellStore.getState().pendingPrivateSite).toBeNull();
    expect(beginArrivalWork("pendingPrivateSite", "late.example")).toBeNull();
    expect(answer).not.toHaveBeenCalled();
  });

  it("retires the deferred work of one a newer place replaced", () => {
    const answer = vi.fn();
    drawArrival({ delivery: 151, settingsSection: "devices" }, vi.fn(), answer);
    drawArrival({ delivery: 152, settingsSection: "projects" }, vi.fn(), answer);
    expect(answer).toHaveBeenCalledWith(151, "replaced");
    expect(deliveryRetired(151)).toBe(true);
    expect(deliveryRetired(152)).toBe(false);
    cancelArrival(152);
  });
});

describe("two arrivals naming the same value", () => {
  it("gives each one a serial a mounted effect can see, in-place arrivals included", () => {
    const seen: number[] = [];
    const stop = useArrivalSerial.subscribe((state) => seen.push(state.serial));
    beginDelivery(201, undefined);
    beginDelivery(201 + 1, undefined);
    beginDelivery(undefined, undefined);
    beginDelivery(undefined, undefined);
    stop();
    expect(new Set(seen).size).toBe(4);
    expect(liveArrival()).toBe(true);
  });
});

describe("a deadline reached before its timer ran", () => {
  it("starts nothing, whichever queued callback gets there first", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    beginDelivery(211, 2_000_000 + 5_000);
    drawArrival(
      { delivery: 211, pendingPrivateSite: "queued.example", expiresAt: 2_000_000 + 5_000 },
      set,
      vi.fn(),
    );
    expect(liveArrival()).toBe(true);
    // The clock passes the cutoff but no timer has fired: a callback queued earlier runs now.
    vi.setSystemTime(2_000_000 + 5_000);
    expect(liveArrival()).toBe(false);
    expect(beginArrivalWork("pendingPrivateSite", "queued.example")).toBeNull();
  });
});

describe("an arrival that names less than the one before it", () => {
  it("drops the one-shot sign-in the earlier arrival left unfinished instead of adopting it", () => {
    applyArrival({ settingsSection: "integrations", pendingForgeSignIn: "github.com" }, set);
    expect(useShellStore.getState().pendingForgeSignIn).toBe("github.com");

    applyArrival({ settingsSection: "integrations" }, set);
    expect(useShellStore.getState().pendingForgeSignIn).toBeNull();
    expect(useShellStore.getState().settingsSection).toBe("integrations");
  });
});

describe("a place another request took over locally", () => {
  it("answers the waiting open as replaced and no longer restores its section", () => {
    const spy = vi.fn();
    const answer = vi.fn();
    drawArrival(
      { delivery: 301, settingsSection: "integrations", pendingForgeSignIn: "github.com" },
      spy,
      answer,
    );
    spy.mockClear();

    // Open Integrations inside the window: a delivery of its own, which names no sign-in.
    applyArrival({ settingsSection: "integrations" }, set);
    resumeArrival(spy);
    expect(spy).not.toHaveBeenCalled();

    for (const frame of frames.splice(0)) frame();
    expect(answer).toHaveBeenCalledWith(301, "replaced");
    expect(answer).not.toHaveBeenCalledWith(301, "drawn");
  });
});

describe("a request kept as a visible wait", () => {
  it("counts as the arrival's result and stays in the store past the deadline", () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const answer = vi.fn();
    const request = { group: "mini", providerId: "openai-codex" };
    drawArrival(
      { delivery: 311, accountArrival: request, expiresAt: 3_000_000 + 5_000 },
      set,
      answer,
    );
    acknowledgeArrival("accountArrival", useShellStore.getState().accountArrival);

    // Fake timers drive the page's frames here.
    vi.advanceTimersByTime(50);
    expect(answer).toHaveBeenCalledWith(311, "drawn");
    expect(answer).not.toHaveBeenCalledWith(311, "stalled");

    vi.setSystemTime(3_000_000 + 5_001);
    vi.advanceTimersByTime(5_001);
    expect(useShellStore.getState().accountArrival).toEqual(request);
    set({ accountArrival: null });
  });
});

describe("work taken for one request", () => {
  it("clears its field when it finishes and marks a miss when the launch failed", () => {
    beginDelivery(321, Date.now() + 60_000);
    set({ pendingUseSavedReset: "acct-1" });
    const work = beginArrivalWork("pendingUseSavedReset", "acct-1");
    expect(work).not.toBeNull();
    work?.finish(true);
    expect(useShellStore.getState().pendingUseSavedReset).toBeNull();
    expect(wasMissed("pendingUseSavedReset")).toBe(true);
  });

  it("leaves a different request in the field alone when an earlier one finishes", () => {
    beginDelivery(322, Date.now() + 60_000);
    set({ pendingUseSavedReset: "acct-1" });
    const work = beginArrivalWork("pendingUseSavedReset", "acct-1");
    set({ pendingUseSavedReset: "acct-2" });
    work?.finish(false);
    expect(useShellStore.getState().pendingUseSavedReset).toBe("acct-2");
    set({ pendingUseSavedReset: null });
  });
});
