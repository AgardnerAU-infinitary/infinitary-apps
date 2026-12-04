import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeHost, quotaFixture } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { type Core, startCore } from "./index";
import { actionRequest, createAppTools } from "./pi/appTools";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

// Copy on select through the real core (INA-32), split from core.settings.test.ts to keep that file under its size line.
vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

describe("Copy on select through the core, driven with no Electron in the process", () => {
  let userDataDir: string;
  let core: Core;

  beforeAll(async () => {
    userDataDir = scratchDir("infinitary-core-copy-");
    process.env.PI_OFFLINE = "1";
    quotaFixture("infinitary-core-copy-quota-", [
      {
        provider: "codex",
        label: "Codex",
        status: "ok",
        stale: false,
        windows: [{ id: "weekly", label: "weekly", percentRemaining: 62 }],
      },
    ]);
    core = await startCore(fakeHost(userDataDir).host);
  }, 60_000);

  afterAll(async () => {
    await core?.dispose();
    await core?.services.workspace.poolSettled();
    await core?.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    rmSync(userDataDir, { recursive: true, force: true });
    delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
  });

  // Intent (INA-32): the switch alone changes, whatever else the look holds when it is written.
  // Omitting the field keeps a saved opt-in, so each test below puts back its own prior boolean, even when an assertion fails.
  const restore = (was: { copyOnSelect?: boolean }) =>
    core.dispatch("inf:settings:appearance:set", [
      { ...was, copyOnSelect: was.copyOnSelect === true },
    ]);

  it("changes only Copy on select through its own channel, keeping every other setting as it stands", async () => {
    const was = await core.dispatch("inf:settings:appearance:get", []);
    try {
      await core.dispatch("inf:settings:appearance:set", [{ ...was, size: 125 }]);
      const on = await core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]);
      expect(on).toEqual({ ...was, size: 125, copyOnSelect: true });
      const off = await core.dispatch("inf:settings:copy-on-select:set", [{ on: false }]);
      expect(off.copyOnSelect).toBeUndefined();
      expect(off.size).toBe(125);
    } finally {
      await restore(was);
    }
  });

  // Intent: INA-32 off behaves as before, so Off is confirmed only after automatic copying has stopped.
  it("confirms Off only once the windows beside it settled their copies, and keeps On when they refuse", async () => {
    const was = await core.dispatch("inf:settings:appearance:get", []);
    const log: string[] = [];
    let settle: () => void = () => {};
    try {
      await core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]);
      core.services.copying = {
        stop: () => new Promise<void>((done) => (settle = () => (log.push("stopped"), done()))),
        resume: () => void log.push("resumed"),
      };
      let answered = false;
      const off = core.dispatch("inf:settings:copy-on-select:set", [{ on: false }]).then((look) => {
        answered = true;
        return look;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(answered, "no answer while a copy can still land").toBe(false);
      expect((await core.dispatch("inf:settings:appearance:get", [])).copyOnSelect).toBe(true);
      settle();
      expect((await off).copyOnSelect).toBeUndefined();
      expect(log, "the save ends the pause, saved or refused").toEqual(["stopped", "resumed"]);

      await core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]);
      core.services.copying = {
        stop: () => Promise.reject(new Error("a window did not answer")),
        resume: () => void log.push("resumed"),
      };
      await expect(
        core.dispatch("inf:settings:copy-on-select:set", [{ on: false }]),
      ).rejects.toThrow("a window did not answer");
      expect((await core.dispatch("inf:settings:appearance:get", [])).copyOnSelect).toBe(true);
      expect(log, "a refusal resumes").toEqual(["stopped", "resumed", "resumed"]);
    } finally {
      delete core.services.copying;
      await restore(was);
    }
  });

  it("applies the switch after a look write already waiting, never over it", async () => {
    const was = await core.dispatch("inf:settings:appearance:get", []);
    try {
      const [, handed] = await Promise.all([
        core.dispatch("inf:settings:appearance:set", [{ ...was, size: 150 }]),
        core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]),
      ]);
      expect(handed.size, "the write queued first is in the look the switch is added to").toBe(150);
      const now = await core.dispatch("inf:settings:appearance:get", []);
      expect(now).toEqual({ ...was, size: 150, copyOnSelect: true });
    } finally {
      await restore(was);
    }
  });

  // Intent (INA-32): the person can turn the switch off, and no unrelated write read before that restores it.
  it("keeps the switch off when a crew grouping write read the look before the off waiting ahead of it", async () => {
    const was = await core.dispatch("inf:settings:appearance:get", []);
    try {
      await core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]);
      await Promise.all([
        core.dispatch("inf:settings:copy-on-select:set", [{ on: false }]),
        core.dispatch("inf:settings:crew-grouping:set", [{ grouping: "project" }]),
      ]);
      const now = await core.dispatch("inf:settings:appearance:get", []);
      expect(now.crewGrouping).toBe("project");
      expect(now.copyOnSelect, "the stale read of the switch is not written back").toBeUndefined();
    } finally {
      await restore(was);
    }
  });

  // Intent (INA-32): a first mate's change of another setting sends the look without the switch it read earlier.
  it("builds the first mate's change of another look setting without the switch, and its own change with it", async () => {
    const read = async () => ({
      ...(await core.dispatch("inf:settings:appearance:get", [])),
      copyOnSelect: true,
    });
    const dispatch = (async (channel: string, args: unknown[]) =>
      channel === "inf:settings:appearance:get"
        ? read()
        : core.dispatch(channel as never, args as never)) as typeof core.dispatch;
    const [size] = (await actionRequest(dispatch, "window-size", { size: 125 })) as [
      Record<string, unknown>,
    ];
    expect(size.size).toBe(125);
    expect("copyOnSelect" in size).toBe(false);
    const [own] = (await actionRequest(dispatch, "copy-on-select", { on: false })) as [
      Record<string, unknown>,
    ];
    expect(own.copyOnSelect).toBe(false);
  });

  // Intent (INA-32): the first mate's other Appearance actions work unchanged while the switch is on.
  it("runs the first mate's size and language actions through app_change while Copy on select is on", async () => {
    const was = await core.dispatch("inf:settings:appearance:get", []);
    const tools = createAppTools({
      dispatch: core.dispatch,
      actor: () => ({ kind: "firstmate", wake: "captain" }),
    });
    const change = tools.find((t) => t.name === "app_change");
    if (!change) throw new Error("Missing app_change");
    try {
      await core.dispatch("inf:settings:copy-on-select:set", [{ on: true }]);
      await change.run({ action: "window-size", value: { size: 125 }, evidence: "captain asked" });
      const now = await core.dispatch("inf:settings:appearance:get", []);
      expect(now.size).toBe(125);
      expect(now.copyOnSelect, "an unrelated action keeps the switch").toBe(true);
      await change.run({
        action: "copy-on-select",
        value: { on: false },
        evidence: "captain asked",
      });
      expect((await core.dispatch("inf:settings:appearance:get", [])).copyOnSelect).toBeUndefined();
    } finally {
      await restore(was);
    }
  });
});
