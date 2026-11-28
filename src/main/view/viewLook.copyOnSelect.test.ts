import type { JoinedHome, OwnLook } from "@core/devices/joinedHome";
import { DEFAULT_APPEARANCE, DEFAULT_LAYOUT } from "@shared/preferences";
import { describe, expect, it } from "vitest";
import { ViewLook } from "./viewLook";

// Intent: INA-41's review of 29aaf2c: a paired window must not inherit Copy on select, and the look kept must stay readable by an older build.
function homeKeeping() {
  const saved: OwnLook[] = [];
  const home = {
    look: () => saved.at(-1) ?? null,
    setLook: (l: OwnLook) => void saved.push(l),
  } as unknown as JoinedHome;
  return { home, saved };
}
const theirs = {
  appearance: { ...DEFAULT_APPEARANCE, copyOnSelect: true },
  layout: DEFAULT_LAYOUT,
};

describe("ViewLook and Copy on select", () => {
  it("does not take the other computer's choice when it seeds or follows", () => {
    const { home, saved } = homeKeeping();
    const look = new ViewLook(home, () => {});
    look.seed(theirs);
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    look.follow({ ...theirs, panels: { enabled: false, offReason: null } });
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    expect(saved.every((l) => !("copyOnSelect" in l.appearance))).toBe(true);
  });

  it("holds the window's own choice for the run and never saves it in the look", () => {
    const { home, saved } = homeKeeping();
    const look = new ViewLook(home, () => {});
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(look.get().appearance.copyOnSelect).toBe(true);
    look.setLayout(DEFAULT_LAYOUT);
    expect(look.get().appearance.copyOnSelect).toBe(true);
    expect(saved.every((l) => !("copyOnSelect" in l.appearance))).toBe(true);
  });
});
