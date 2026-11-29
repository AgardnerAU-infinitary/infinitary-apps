import { join } from "node:path";
import { COPY_ON_SELECT } from "@core/connection/cardCompatibility";
import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import { JoinedHome } from "@core/devices/joinedHome";
import { describe, expect, it, vi } from "vitest";
import { besideShell, commandRun, JOINED } from "../../tests/helpers/besideShell";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { stopEachTest } from "../../tests/helpers/shellStandIns";
import * as copyOnSelect from "./copyOnSelect";

// Intent: INA-32's plan (one local switch, an older first mate never sent the new field) and INA-41's
// reviews of the window beside a command's first mate, driven through the real window and its door.
stopEachTest();

const before = CONTRACT_CHANGES.names.filter((name) => name !== COPY_ON_SELECT);

describe("Copy on select in the window beside a command's first mate", () => {
  it("beside a first mate from before it, sends no field and keeps the choice until an update lets the first mate take it", async () => {
    const command = commandRun();
    await command.open(JOINED, before).settled();
    const lookDir = join(scratchDir("infinitary-beside-copy-"), "look");
    const first = besideShell(command.doorDir, { lookDir });
    await first.start();
    const look = { ...command.there.look.appearance, copyOnSelect: true };
    const answered = await first.shell.dispatch("inf:settings:appearance:set", [look]);
    expect(command.asked("inf:settings:appearance:set").at(-1)).toEqual([
      command.there.look.appearance,
    ]);
    expect("copyOnSelect" in command.there.look.appearance).toBe(false);
    expect((answered as { copyOnSelect?: boolean }).copyOnSelect).toBe(true);
    expect(first.shell.preferences.get().appearance.copyOnSelect).toBe(true);
    await first.shell.dispose();
    expect(new JoinedHome(lookDir).copyOnSelectUnsent()).toBe(true);
  });

  it("a window started again hands the choice kept for an older first mate to the updated one, changing nothing else", async () => {
    const command = commandRun();
    await command.open(JOINED).settled();
    const lookDir = join(scratchDir("infinitary-beside-copy-"), "look");
    new JoinedHome(lookDir).setCopyOnSelect(true, true);
    // The first mate changed another setting while the window was closed.
    command.there.look = {
      ...command.there.look,
      appearance: { ...command.there.look.appearance, size: 150 },
    };
    const second = besideShell(command.doorDir, { lookDir });
    await second.start();
    expect(second.shell.preferences.get().appearance.copyOnSelect).toBe(true);
    await expect
      .poll(() => command.there.look.appearance.copyOnSelect, { timeout: 8_000 })
      .toBe(true);
    expect(command.there.look.appearance.size).toBe(150);
    expect(second.shell.preferences.get().appearance.size).toBe(150);
    // Only the switch is sent: no look is read or written back whole.
    expect(command.asked("inf:settings:copy-on-select:set")).toEqual([[{ on: true }]]);
    expect(command.asked("inf:settings:appearance:set")).toEqual([]);
  }, 30_000);

  it("a pending off is handed over too, and another setting saved beside the older first mate never marks one", async () => {
    const lookDir = join(scratchDir("infinitary-beside-copy-"), "look");
    const older = commandRun();
    await older.open(JOINED, before).settled();
    const first = besideShell(older.doorDir, { lookDir });
    await first.start();
    const base = older.there.look.appearance;
    await first.shell.dispatch("inf:settings:appearance:set", [{ ...base, size: 150 }]);
    expect(new JoinedHome(lookDir).copyOnSelectUnsent()).toBe(false);
    await first.shell.dispatch("inf:settings:appearance:set", [{ ...base, copyOnSelect: true }]);
    await first.shell.dispatch("inf:settings:appearance:set", [{ ...base, copyOnSelect: false }]);
    await first.shell.dispose();
    expect(new JoinedHome(lookDir).copyOnSelectUnsent()).toBe(true);
    const newer = commandRun();
    await newer.open(JOINED).settled();
    newer.there.look = {
      ...newer.there.look,
      appearance: { ...newer.there.look.appearance, copyOnSelect: true },
    };
    const second = besideShell(newer.doorDir, { lookDir });
    await second.start();
    await expect
      .poll(() => newer.there.look.appearance.copyOnSelect === true, { timeout: 8_000 })
      .toBe(false);
    await expect.poll(() => new JoinedHome(lookDir).copyOnSelectUnsent()).toBe(false);
    expect(second.shell.preferences.get().appearance.copyOnSelect).toBeUndefined();
  }, 30_000);

  it("answers the panel read of the setting itself beside a first mate from before it", async () => {
    const command = commandRun();
    await command.open(JOINED, before).settled();
    const at = besideShell(command.doorDir);
    await at.start();
    const got = await at.shell.dispatch("inf:settings:current", [["copy-on-select"]]);
    expect(got).toEqual({ "copy-on-select": { on: false } });
    expect(command.asked("inf:settings:current")).toEqual([]);
  });

  it("beside a first mate that keeps it, passes the change whole and follows its answer", async () => {
    const command = commandRun();
    await command.open(JOINED).settled();
    const at = besideShell(command.doorDir);
    await at.start();
    const look = { ...command.there.look.appearance, copyOnSelect: true };
    await at.shell.dispatch("inf:settings:appearance:set", [look]);
    expect(command.there.look.appearance.copyOnSelect).toBe(true);
    expect(at.shell.preferences.get().appearance.copyOnSelect).toBe(true);
  });

  // Intent (INA-41 review, the captain's Off decision): beside a first mate from before the setting, nothing
  // else holds copies while Off saves, so the window's own save holds a stop to its end, whatever becomes of the page.
  it("beside a first mate from before it, holds a stop of its own through a save of Off, and none for a first mate that keeps it", async () => {
    const pauses = vi.spyOn(copyOnSelect, "pauseCopyOnSelect");
    try {
      for (const [versions, held] of [
        [before, true],
        [undefined, false],
      ] as const) {
        pauses.mockClear();
        const command = commandRun();
        await command.open(JOINED, versions).settled();
        const at = besideShell(command.doorDir);
        await at.start();
        const look = command.there.look.appearance;
        await at.shell.dispatch("inf:settings:appearance:set", [{ ...look, copyOnSelect: true }]);
        pauses.mockClear();
        await at.shell.dispatch("inf:settings:appearance:set", [{ ...look, copyOnSelect: false }]);
        const own = pauses.mock.calls.filter(([, owner]) => String(owner).startsWith("save:"));
        expect(
          own.map(([paused]) => paused),
          `held for ${held}`,
        ).toEqual(held ? [true, false] : []);
        if (held) expect(own[0]?.[1]).toBe(own[1]?.[1]);
        expect(at.shell.preferences.get().appearance.copyOnSelect).toBeFalsy();
      }
    } finally {
      pauses.mockRestore();
    }
  });
});
