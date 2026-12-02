import { deviceViewSchema } from "@shared/devices";
import { deviceUpdateCardId } from "@shared/deviceUpdateNudge";
import { describe, expect, it } from "vitest";
import { DeviceUpdateNudge } from "./deviceUpdateNudge";

const COMMIT = "ad8054fc58b8f82c4c324c0c6ff509e06429c5e3";
const NEXT_COMMIT = "175778bcd9beddb30eac79c87ee7a2db1b53ae2e";
const linux = deviceViewSchema.parse({
  id: "ubuntu-worker",
  kind: "work",
  name: "Ubuntu worker",
  pairedAt: 1,
  system: "linux",
  chip: "x64",
  inReach: true,
  otherVersion: {
    app: "0.8.10",
    takesWork: true,
    updateBy: "connection",
    source: { commit: COMMIT },
  },
});

describe("the approved capability-gated Linux source Match", () => {
  it("asks before first Match only when the Linux worker reports the capability", () => {
    let capable = false;
    const cards = new Map<string, string>();
    const updates: string[] = [];
    const nudge = new DeviceUpdateNudge({
      devices: () => [linux],
      homeApp: () => undefined,
      sourceCapable: () => capable,
      sourceAllowed: () => false,
      update: async (id) => {
        updates.push(id);
        return linux;
      },
      broadcastEvent: () => {},
      cards: {
        raise: (card) => cards.set(card.id, card.title),
        withdraw: (id) => {
          cards.delete(id);
        },
        has: (id) => cards.has(id),
        chosenAction: () => undefined,
      },
    });

    nudge.refresh(linux.id);
    expect(cards.size).toBe(0);
    expect(updates).toEqual([]);
    capable = true;
    nudge.refresh(linux.id);
    expect(cards.get(deviceUpdateCardId(linux.id))).toBe(
      "Run this computer's code on Ubuntu worker?",
    );
    expect(updates).toEqual([]);
  });

  it("schedules an allowed Linux worker again for the next source commit", async () => {
    let listed = linux;
    const matched: string[] = [];
    const nudge = new DeviceUpdateNudge({
      devices: () => [listed],
      homeApp: () => undefined,
      sourceCapable: () => true,
      sourceAllowed: () => true,
      update: async () => {
        matched.push(listed.otherVersion?.source?.commit ?? "");
        listed = { ...listed, otherVersion: undefined };
        return listed;
      },
      broadcastEvent: () => {},
      cards: {
        raise: () => {},
        withdraw: () => {},
        has: () => false,
        chosenAction: () => undefined,
      },
    });

    nudge.refresh(linux.id);
    await Promise.resolve();
    const other = linux.otherVersion;
    if (!other) throw new Error("The worker must have a source version");
    listed = { ...linux, otherVersion: { ...other, source: { commit: NEXT_COMMIT } } };
    nudge.refresh(linux.id);
    expect(matched).toEqual([COMMIT, NEXT_COMMIT]);
  });
});
