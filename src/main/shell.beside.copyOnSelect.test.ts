import { EventEmitter } from "node:events";
import { join } from "node:path";
import { COPY_ON_SELECT } from "@core/connection/cardCompatibility";
import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import { JoinedHome } from "@core/devices/joinedHome";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { besideShell, commandRun, JOINED } from "../../tests/helpers/besideShell";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { stopEachTest } from "../../tests/helpers/shellStandIns";
import * as copyOnSelect from "./copyOnSelect";

// Intent: INA-32's plan (one local switch, an older first mate never sent the new field) and INA-41's
// reviews of the window beside a command's first mate, driven through the real window and its door.
stopEachTest();
// A pause is process-wide, and a shell stopped at the end of a test leaves its lifecycle holds standing: they would start every later window stopped.
beforeEach(() => copyOnSelect.releaseCopyOnSelect(copyOnSelect.copyOnSelectOwners("")));

const before = CONTRACT_CHANGES.names.filter((name) => name !== COPY_ON_SELECT);

/** A window following the saved switch, whose debugger channel is held only while its reader is armed. */
function followingWindow(preferences: unknown) {
  let held = false;
  const channel = Object.assign(new EventEmitter(), {
    attach: () => {
      held = true;
    },
    detach: () => {
      held = false;
      channel.emit("detach");
    },
    isAttached: () => held,
    sendCommand: async (method: string) =>
      method === "Page.getFrameTree"
        ? { frameTree: { frame: { id: "f" } } }
        : method === "Page.createIsolatedWorld"
          ? { executionContextId: 7 }
          : method === "Runtime.evaluate"
            ? { result: { value: true } }
            : {},
  });
  const contents = Object.assign(new EventEmitter(), {
    id: 91,
    debugger: channel,
    isDestroyed: () => false,
    focusedFrame: null,
    mainFrame: { processId: 1, routingId: 1 },
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
  });
  copyOnSelect.followCopyOnSelect(window as never, preferences as never);
  return { attached: () => held, window };
}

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

  // Intent (the captain's Off decision, copying stops before Off shows): beside a first mate from before the setting, nothing
  // else holds copies while Off saves, so the window's own save holds a stop to its end, whatever becomes of the page.
  it("beside a first mate from before it, holds a stop of its own from before the ask until the save ends, and none for a first mate that keeps it", async () => {
    const actualPause = copyOnSelect.pauseCopyOnSelect;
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
        const answer = command.run.dispatch.getMockImplementation();
        let open: () => void = () => {};
        command.run.dispatch.mockImplementation(((channel: string, args: unknown[]) =>
          channel === "inf:settings:appearance:set"
            ? new Promise<void>((done) => (open = done)).then(() =>
                answer?.(channel as never, args as never),
              )
            : answer?.(channel as never, args as never)) as never);
        const { attached, window } = followingWindow(at.shell.preferences);
        await expect.poll(attached, { message: "the follower arms on the saved On" }).toBe(true);
        // The Settings page's own pause, ended by the page's real cleanup.
        const page = new EventEmitter();
        copyOnSelect.giveBackPauseWithPage(page, "settings:page");
        await copyOnSelect.pauseCopyOnSelect(true, "settings:page");
        expect(attached()).toBe(false);
        pauses.mockClear();
        // What the saved look says at the moment each save stop is given back.
        const savedAtRelease: unknown[] = [];
        pauses.mockImplementation(((paused: boolean, owner?: string) => {
          if (!paused && String(owner).startsWith("save:"))
            savedAtRelease.push(at.shell.preferences.get().appearance.copyOnSelect);
          return actualPause(paused, owner);
        }) as never);
        const saving = at.shell.dispatch("inf:settings:appearance:set", [
          { ...look, copyOnSelect: false },
        ]);
        const own = () =>
          pauses.mock.calls.filter(([, owner]) => String(owner).startsWith("save:"));
        await expect
          .poll(() => command.asked("inf:settings:appearance:set").length)
          .toBeGreaterThan(1);
        // While the first mate has not answered, the stop stands and nothing has resumed.
        expect(
          own().map(([paused]) => paused),
          `stopped for ${held}`,
        ).toEqual(held ? [true] : []);
        // The page is replaced while the answer is held: its own pause goes, and only a stop of the writer's keeps the follower from arming again.
        page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
        expect(copyOnSelect.copyOnSelectOwners("settings:"), `page pause for ${held}`).toEqual([]);
        await new Promise((done) => setTimeout(done, 100));
        expect(attached(), `follower armed for ${held}`).toBe(!held);
        open();
        await saving;
        expect(
          own().map(([paused]) => paused),
          `ended for ${held}`,
        ).toEqual(held ? [true, false] : []);
        if (held) expect(own()[0]?.[1]).toBe(own()[1]?.[1]);
        // The stop is given back after Off was published, never between the reply and its publication.
        expect(savedAtRelease.map(Boolean), `saved Off at release for ${held}`).toEqual(
          held ? [false] : [],
        );
        expect(copyOnSelect.copyOnSelectOwners("save:")).toEqual([]);
        expect(at.shell.preferences.get().appearance.copyOnSelect).toBeFalsy();
        window.emit("closed");
      }
    } finally {
      pauses.mockRestore();
    }
  });

  // Intent (a refused save resumes copying only after settling): beside a first mate from before the setting, a refused Off keeps the follower stopped until the refusal, then arms it again on the saved On.
  it("beside a first mate from before it, arms the follower again only once a refused Off has refused", async () => {
    const command = commandRun();
    await command.open(JOINED, before).settled();
    const at = besideShell(command.doorDir);
    await at.start();
    const look = command.there.look.appearance;
    await at.shell.dispatch("inf:settings:appearance:set", [{ ...look, copyOnSelect: true }]);
    const { attached, window } = followingWindow(at.shell.preferences);
    await expect.poll(attached).toBe(true);
    let refuse: (reason: Error) => void = () => {};
    command.run.dispatch.mockImplementation(((channel: string) =>
      channel === "inf:settings:appearance:set"
        ? new Promise<void>((_done, fail) => (refuse = fail))
        : Promise.resolve({})) as never);
    const saving = at.shell.dispatch("inf:settings:appearance:set", [
      { ...look, copyOnSelect: false },
    ]);
    const outcome = saving.then(
      () => "saved",
      () => "refused",
    );
    await expect.poll(() => command.asked("inf:settings:appearance:set").length).toBeGreaterThan(1);
    expect(attached(), "stopped while the answer is held").toBe(false);
    refuse(new Error("refused"));
    expect(await outcome).toBe("refused");
    await expect.poll(attached, { message: "armed again once refused" }).toBe(true);
    expect(at.shell.preferences.get().appearance.copyOnSelect).toBe(true);
    window.emit("closed");
  });

  // Intent (omission preserves the saved switch): a change that names no switch keeps the switch standing when its answer arrives,
  // so an Off confirmed meanwhile is not turned back on by an older size change's late reply.
  it("beside a first mate from before it, keeps an Off that settled before the late reply of a size change", async () => {
    const command = commandRun();
    await command.open(JOINED, before).settled();
    const at = besideShell(command.doorDir);
    await at.start();
    const look = command.there.look.appearance;
    await at.shell.dispatch("inf:settings:appearance:set", [{ ...look, copyOnSelect: true }]);
    const answer = command.run.dispatch.getMockImplementation();
    const gates = new Map<string, () => void>();
    command.run.dispatch.mockImplementation(((channel: string, args: unknown[]) =>
      channel === "inf:settings:appearance:set"
        ? new Promise<void>((open) =>
            gates.set((args[0] as { size: number }).size === 150 ? "size" : "off", open),
          ).then(() => answer?.(channel as never, args as never))
        : answer?.(channel as never, args as never)) as never);
    const off = at.shell.dispatch("inf:settings:appearance:set", [
      { ...look, copyOnSelect: false },
    ]);
    const size = at.shell.dispatch("inf:settings:appearance:set", [{ ...look, size: 150 }]);
    // Off answers first, then the size change, which names no switch, answers.
    await expect.poll(() => gates.size).toBe(2);
    gates.get("off")?.();
    await off;
    gates.get("size")?.();
    await size;
    expect(at.shell.preferences.get().appearance.copyOnSelect).toBeFalsy();
    expect(at.shell.preferences.get().appearance.size).toBe(150);
  });
});
