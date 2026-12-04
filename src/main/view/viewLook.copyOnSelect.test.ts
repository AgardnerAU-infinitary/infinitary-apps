import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JoinedHome } from "@core/devices/joinedHome";
import { appearanceSchema, DEFAULT_APPEARANCE, DEFAULT_LAYOUT } from "@shared/preferences";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appearanceForHome, ViewLook, withOwnChoice } from "./viewLook";

// Intent: INA-32 sets Copy on select off on every computer until enabled there; INA-41's review of 29aaf2c wants an older build to still read the look.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "view-look-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const theirs = {
  appearance: { ...DEFAULT_APPEARANCE, copyOnSelect: true },
  layout: DEFAULT_LAYOUT,
  panels: { enabled: false, offReason: null },
};

/** An older build's strict reading of the saved look: the appearance without the new field. */
const olderBuildReads = () => {
  const saved = JSON.parse(readFileSync(join(dir, "appearance.json"), "utf8"));
  return appearanceSchema.omit({ copyOnSelect: true }).safeParse(saved.appearance).success;
};

describe("ViewLook and Copy on select", () => {
  it("a paired window does not take the other computer's choice when it seeds or follows", () => {
    const look = new ViewLook(new JoinedHome(dir), () => {});
    look.seed({ appearance: theirs.appearance, layout: theirs.layout });
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    look.follow(theirs);
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    expect(olderBuildReads()).toBe(true);
  });

  it("a paired window's own choice leaves the saved look readable by an older build", () => {
    const look = new ViewLook(new JoinedHome(dir), () => {});
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(look.get().appearance.copyOnSelect).toBe(true);
    look.setLayout(DEFAULT_LAYOUT);
    expect(look.get().appearance.copyOnSelect).toBe(true);
    expect(olderBuildReads()).toBe(true);
  });

  it("the window opened beside a first mate on this computer follows that computer's saved choice", () => {
    const look = new ViewLook(
      new JoinedHome(dir),
      () => {},
      () => true,
    );
    look.follow(theirs);
    expect(look.get().appearance.copyOnSelect).toBe(true);
    look.follow({ ...theirs, appearance: DEFAULT_APPEARANCE });
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    look.follow(theirs);
    expect(olderBuildReads()).toBe(true);
  });

  it("beside a first mate from before the setting, the window keeps its own choice through that first mate's pushes", () => {
    const look = new ViewLook(
      new JoinedHome(dir),
      () => {},
      () => false,
    );
    look.follow(theirs);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    look.follow({ ...theirs, appearance: DEFAULT_APPEARANCE });
    expect(look.get().appearance.copyOnSelect).toBe(true);
    expect(olderBuildReads()).toBe(true);
  });

  // Intent: INA-32 saves the switch on the computer using it, so a turn-off that cannot be saved is refused, never shown.
  it("refuses a turn-off whose record cannot be changed, and an earlier On returns after a restart", () => {
    const store = new JoinedHome(dir);
    const look = new ViewLook(store, () => {});
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    vi.spyOn(store, "setCopyOnSelect").mockImplementation(() => {
      throw new Error("The record cannot be changed.");
    });
    expect(() => look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: false })).toThrow(
      "The record cannot be changed.",
    );
    expect(look.get().appearance.copyOnSelect, "the window still says On").toBe(true);
    expect(new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect).toBe(true);
  });

  it("a paired window remembers its own choice across a restart, and turning it off forgets it", () => {
    const first = new ViewLook(new JoinedHome(dir), () => {});
    first.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect).toBe(true);
    first.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: false });
    expect(
      new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect,
    ).toBeUndefined();
    expect(olderBuildReads()).toBe(true);
  });

  it("beside a first mate that keeps it, a later older reading never revives a choice it turned off", () => {
    let keeps = true;
    const look = new ViewLook(
      new JoinedHome(dir),
      () => {},
      () => keeps,
    );
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    look.follow({ ...theirs, appearance: DEFAULT_APPEARANCE });
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    expect(
      new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect,
    ).toBeUndefined();
    keeps = false;
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
  });

  it("a choice made beside a first mate that could not keep it waits, then goes to it once it can", () => {
    let keeps = false;
    const look = new ViewLook(
      new JoinedHome(dir),
      () => {},
      () => keeps,
    );
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(look.handOver()).toBeNull();
    keeps = true;
    look.follow({ ...theirs, appearance: DEFAULT_APPEARANCE });
    expect(look.get().appearance.copyOnSelect).toBe(true);
    expect(look.handOver()).toBe(true);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(look.handOver()).toBeNull();
  });
});

describe("the choice waiting for a first mate that could not keep it", () => {
  const beside = (keeps: () => boolean) => new ViewLook(new JoinedHome(dir), () => {}, keeps);

  it("is marked by a change of the switch only, never by another setting saved beside that first mate", () => {
    const look = beside(() => false);
    look.setAppearance({ ...DEFAULT_APPEARANCE, size: 110 });
    expect(new JoinedHome(dir).copyOnSelectUnsent()).toBe(false);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(new JoinedHome(dir).copyOnSelectUnsent()).toBe(true);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true, size: 125 });
    expect(new JoinedHome(dir).copyOnSelectUnsent()).toBe(true);
  });

  it("survives another setting saved once the first mate can keep it, whose answer holds its own value", () => {
    let keeps = false;
    const look = beside(() => keeps);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    keeps = true;
    const answered = look.followAppearance({ ...DEFAULT_APPEARANCE, size: 125 }, false);
    expect(answered.copyOnSelect).toBe(true);
    expect(look.get().appearance.copyOnSelect).toBe(true);
    expect(look.handOver()).toBe(true);
    // Naming the switch is the person's own new choice, which that first mate keeps and settles.
    look.followAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: false }, true);
    expect(look.get().appearance.copyOnSelect).toBeUndefined();
    expect(look.handOver()).toBeNull();
  });

  // Intent (INA-32): an unrelated Appearance change never turns the switch on or off.
  it("keeps the switch through a save that leaves it out, and clears it only on an explicit off", () => {
    const look = new ViewLook(new JoinedHome(dir), () => {});
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    const answered = look.setAppearance({ ...DEFAULT_APPEARANCE, size: 125 });
    expect(answered.copyOnSelect).toBe(true);
    expect(new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect).toBe(true);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: false });
    expect(
      new ViewLook(new JoinedHome(dir), () => {}).get().appearance.copyOnSelect,
    ).toBeUndefined();
  });

  it("is settled only by an answer holding exactly the choice handed over", () => {
    let keeps = false;
    const look = beside(() => keeps);
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: true });
    keeps = true;
    look.acknowledge(true, DEFAULT_APPEARANCE);
    expect(look.handOver()).toBe(true);
    look.acknowledge(false, { ...DEFAULT_APPEARANCE, copyOnSelect: false });
    expect(look.handOver()).toBe(true);
    keeps = false;
    look.setAppearance({ ...DEFAULT_APPEARANCE, copyOnSelect: false });
    keeps = true;
    look.acknowledge(true, { ...DEFAULT_APPEARANCE, copyOnSelect: true });
    expect(look.handOver()).toBe(false);
    look.acknowledge(false, DEFAULT_APPEARANCE);
    expect(look.handOver()).toBeNull();
    expect(new JoinedHome(dir).copyOnSelectUnsent()).toBe(false);
  });
});

describe("a change beside a first mate from before Copy on select", () => {
  const asked = { ...DEFAULT_APPEARANCE, copyOnSelect: true };

  it("is sent without the field, and a first mate that keeps it is sent the change whole", () => {
    expect("copyOnSelect" in appearanceForHome(asked, false)).toBe(false);
    expect(appearanceForHome(asked, true)).toEqual(asked);
  });

  it("keeps the window's own choice on the answer, and takes the first mate's when it keeps it", () => {
    expect(withOwnChoice(DEFAULT_APPEARANCE, asked, false, false).copyOnSelect).toBe(true);
    expect(
      withOwnChoice(DEFAULT_APPEARANCE, { ...asked, copyOnSelect: false }, false, true)
        .copyOnSelect,
    ).toBeUndefined();
    expect(withOwnChoice(DEFAULT_APPEARANCE, { size: 110 }, false, true).copyOnSelect).toBe(true);
    expect(withOwnChoice(DEFAULT_APPEARANCE, asked, true, false).copyOnSelect).toBeUndefined();
  });
});
