import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadRunWords } from "@shared/load";
import { RESOURCE_REFRESH_MS, type ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runTaskAxiCli } from "../axi/cli";
import { loadAxi, peakLine } from "../axi/loadCommands";
import { JOURNAL_FILE, LoadLine } from "./loadLine";
import { type ProcessReading, processesFromPs } from "./processResources";
import { cgroupPath, linuxCgroups, ownCgroup, type RunCgroups } from "./runCgroups";

// Intent: the ask to fix host scheduling. A cancel killed a run's process group and released
// its memory claim while the engine the run had started in a session of its own still held
// memory in the run's transient systemd scope; with nothing left running, the line then
// admitted the next run against installed memory alone. The rule checked here on the real
// LoadLine and the real control-group reader (docs/heavy-runs.md, "A control group of the
// run's own"): a started run whose group has ended keeps its memory claim, and its count as
// an admitted run, while a control group it moved into holds a process or cannot be read.
// Fixture: a folder tree laid out as Linux lays out /proc/<pid>/cgroup and
// /sys/fs/cgroup/<path>/cgroup.events, with the paths a systemd user manager gives a service
// and a transient scope in a slice; recorded Mac ps rows for the process table, a wrapper
// leading each run's group; a 24 GiB computer reading 16 GiB available. Installed memory
// less the margin is 21.6 GiB and the measured room 13.6 GiB, so an 18 GiB run starts only
// when nothing counts as running.

const gib = 1024 ** 3;
const reading: ResourceObservation = {
  epoch: "9d1e7c52-3a4f-4b8e-8c15-6f2a0d9b4e71",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 9.5 / 14 },
  memory: {
    totalBytes: 24 * gib,
    freeBytes: 16 * gib,
    availableBytes: 16 * gib,
    memoryPressure: "normal",
  },
};
const leader = (pid: number, born = "Tue Nov  3 21:25:10 2026"): ProcessReading[] =>
  processesFromPs(`  ${pid - 1}  4210  4210 0:00.02  2800 ${born}
  ${pid}  ${pid - 1}  ${pid} 0:00.03  3100 ${born}
`) ?? [];
const small = { cpu: 4, memoryBytes: gib };
const big = { cpu: 2, memoryBytes: 18 * gib };

const SERVICE = "/user.slice/user-1000.slice/user@1000.service/app.slice/infinitary.service";
const SCOPE =
  "/user.slice/user-1000.slice/user@1000.service/trials.slice/trials-a.slice/trial-a.scope";

const lines: LoadLine[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const line of lines.splice(0)) line.dispose();
});

/** A line over the given groups, each wrapper asking from the app's service, with a signal ending its group at once. */
async function setup(pids: number[]) {
  const folder = scratchDir("load-cgroups-");
  const sys = join(folder, "sys");
  const proc = join(folder, "proc");
  const stateFile = join(folder, "load", "holds.json");
  let rows = pids.flatMap((pid) => leader(pid));
  const live = new Set(pids);
  const clock = { now: 0 };
  const signals: number[] = [];
  /** Puts the process in the control group, as its `/proc/<pid>/cgroup` then reads. */
  const place = (pid: number, path: string) => {
    mkdirSync(join(proc, String(pid)), { recursive: true });
    writeFileSync(join(proc, String(pid), "cgroup"), `0::${path}\n`);
  };
  /** The control group's `cgroup.events` as the kernel writes it. */
  const events = (path: string, populated: 0 | 1) => {
    mkdirSync(join(sys, path), { recursive: true });
    writeFileSync(join(sys, path, "cgroup.events"), `populated ${populated}\nfrozen 0\n`);
  };
  events(SERVICE, 1);
  for (const pid of pids) place(pid, SERVICE);
  const reader = linuxCgroups(sys, proc);
  // A slow file system: a process's control group is read when asked and answered
  // once `discovery` opens; a control group's state is read once `states` opens.
  const gates: { discovery?: Promise<void>; states?: Promise<void> } = {};
  const cgroups: RunCgroups = {
    of: async (pid) => {
      const path = await reader.of(pid);
      await gates.discovery;
      return path;
    },
    state: async (path) => {
      await gates.states;
      return reader.state(path);
    },
  };
  const gate = (name: keyof typeof gates) => {
    let open = () => {};
    gates[name] = new Promise((resolve) => {
      open = resolve;
    });
    return () => {
      gates[name] = undefined;
      open();
    };
  };
  const open = () => {
    const line = new LoadLine({
      stateFile,
      now: () => clock.now,
      wallClock: () => clock.now,
      processes: async () => rows,
      groupExists: (pid) => live.has(pid),
      stopGroup: (pid) => {
        signals.push(pid);
        end(pid);
      },
      cgroups,
    });
    lines.push(line);
    return line;
  };
  /** The group ends: its processes leave the table, as after a kill. */
  const end = (pid: number) => {
    live.delete(pid);
    rows = rows.filter((row) => row.group !== pid && row.pid !== pid - 1);
    rmSync(join(proc, String(pid)), { recursive: true, force: true });
  };
  const f = {
    line: open(),
    sys,
    signals,
    place,
    events,
    end,
    /** A reading, and the control-group read it starts. */
    pass: async () => {
      f.observe();
      await f.line.cgroupsSettled();
    },
    /** A reading alone, its control-group read left under way. */
    observe: () => {
      clock.now += 2000;
      f.line.observe(reading, rows);
    },
    /** Holds every process's control-group answer until the returned call. */
    holdDiscovery: () => gate("discovery"),
    /** Holds every control group's state read until the returned call. */
    holdStates: () => gate("states"),
    add: (pid: number, born?: string) => {
      rows = [...rows, ...leader(pid, born)];
      live.add(pid);
      place(pid, SERVICE);
    },
    replace: (next: (rows: ProcessReading[]) => ProcessReading[]) => {
      rows = next(rows);
    },
    restart: () => {
      f.line.dispose();
      f.line = open();
    },
    states: () =>
      Object.fromEntries(f.line.snapshot().runs.map((run) => [run.taskId, run.state] as const)),
    /** The holds of the task the line keeps for their control groups after their group ended. */
    kept: (taskId: string) =>
      f.line
        .forTask(taskId)
        .read()
        .kept?.map((run) => run.id) ?? [],
    journal: () =>
      readFileSync(join(dirname(stateFile), JOURNAL_FILE), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string; taskId: string; why?: string }),
  };
  await f.pass();
  return f;
}

/** Task A's 1 GiB run started in group 4302; task B's 18 GiB run waits behind it. */
async function started() {
  const f = await setup([4302, 4403]);
  const a = await f.line.forTask("A").claim({ pid: 4302, demand: small });
  const b = await f.line.forTask("B").claim({ pid: 4403, demand: big });
  if (!a.id || !b.id) throw new Error("each run holds a place");
  expect(f.states()).toEqual({ A: "running", B: "waiting" });
  // Not a copy: a restart replaces the line the fixture holds.
  return Object.assign(f, { a: a.id, b: b.id });
}

/** The run's program moves into its transient scope, and a reading sees it there. */
async function moveToScope(f: Awaited<ReturnType<typeof started>>) {
  f.events(SCOPE, 1);
  f.place(4302, SCOPE);
  await f.pass();
}

describe("a cancelled run whose own control group still holds a process", () => {
  it("keeps its memory claim, so the next run is judged against measured room, until the control group reads empty", async () => {
    const f = await started();
    await moveToScope(f);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(f.signals).toEqual([4302]);
    expect(answer).toEqual({ id: f.a, state: "running", signal: "TERM", kept: [SCOPE] });
    await f.pass();
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
    expect(f.line.snapshot().runs.find((run) => run.id === f.b)).toMatchObject({
      reason: "capacity",
      // 16 GiB available, less the margin of a tenth of 24 GiB, less the kept 1 GiB claim.
      free: { memoryBytes: Math.floor(16 * gib - 2.4 * gib - gib) },
    });
    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: true },
    ]);
    expect(f.line.forTask("A").groups()).toEqual([]);

    f.events(SCOPE, 0);
    await f.pass();

    expect(f.states()).toEqual({ B: "running" });
    expect(f.line.endedRuns().map((run) => [run.id, run.how])).toEqual([[f.a, "cancelled"]]);
    expect(
      f
        .journal()
        .filter((entry) => entry.taskId === "A" && ["kept", "release"].includes(entry.event))
        .map((entry) => entry.event),
    ).toEqual(["kept", "release"]);
    expect(f.journal().find((entry) => entry.event === "release")?.why).toBe(
      "its task cancelled it",
    );
  });

  // The captain's choice on this change's review: a kept claim shows as held memory, never
  // as one of its task's commands, so the task's close, move and idle steps do not wait for it.
  it("shows as held memory, and is no command of its task", async () => {
    const f = await started();
    await moveToScope(f);

    await f.line.forTask("A").cancel(f.a);
    await f.pass();

    const row = f.line.snapshot().runs.find((run) => run.id === f.a);
    expect(row).toMatchObject({ state: "running", memoryKept: true });
    expect(row && loadRunWords(row, "Linux box")).toBe(
      "Run ended on Linux box · memory held for work it left · 4 processors · 1.00 GB declared",
    );
    expect(f.line.taskIds()).toEqual(["B"]);
  });

  it("tells the crewmate, in the cancel's answer and the bare listing, which control group keeps the claim", async () => {
    const f = await started();
    await moveToScope(f);
    const load = f.line.forTask("A");
    const tool = loadAxi("1.0.0", async () => ({
      call: async (_command, op, input) => ({
        kind: "answer" as const,
        answer: {
          data:
            op === "load.cancel"
              ? await load.cancel((input as { hold: string }).hold)
              : load.read(),
        },
      }),
    }));
    const say = async (argv: string[]) => {
      let text = "";
      await runTaskAxiCli(tool, argv, {
        write: (chunk) => {
          text += chunk;
        },
      });
      return text;
    };

    const answer = await say(["cancel", f.a]);
    const listing = await say([]);

    for (const text of [answer, listing]) {
      expect(text).toContain(SCOPE);
      expect(text).toContain(`run ${f.a} stays in this computer's line and keeps its memory claim`);
    }
    expect(answer).not.toContain("It left this computer's line");
  });

  it("leaves the line at once when its processes stayed in the control group its wrapper asked from", async () => {
    const f = await started();
    await f.pass();

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toEqual({ id: f.a, state: "running", signal: "TERM" });
    await f.pass();
    expect(f.states()).toEqual({ B: "running" });
  });

  it("keeps its claim while the control group cannot be read", async () => {
    const f = await started();
    await moveToScope(f);
    // A folder where the file belongs fails the read for every account, root included,
    // which a permission bit would not.
    rmSync(join(f.sys, SCOPE, "cgroup.events"));
    mkdirSync(join(f.sys, SCOPE, "cgroup.events"));

    await f.line.forTask("A").cancel(f.a);
    await f.pass();

    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    rmSync(join(f.sys, SCOPE, "cgroup.events"), { recursive: true });
    f.events(SCOPE, 0);
    await f.pass();
    expect(f.kept("A")).toEqual([]);
    expect(f.states()).toEqual({ B: "running" });
  });

  it("leaves once systemd has removed the emptied control group", async () => {
    const f = await started();
    await moveToScope(f);
    await f.line.forTask("A").cancel(f.a);
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    rmSync(join(f.sys, SCOPE), { recursive: true });
    await f.pass();

    expect(f.kept("A")).toEqual([]);
    expect(f.states()).toEqual({ B: "running" });
  });

  it("answers a second cancel without a signal, since its group's number may be another group's", async () => {
    const f = await started();
    await moveToScope(f);
    await f.line.forTask("A").cancel(f.a);
    f.add(4302, "Tue Nov  3 22:40:00 2026");

    const again = await f.line.forTask("A").cancel(f.a);

    expect(again).toEqual({ id: f.a, state: "running", signal: "none", kept: [SCOPE] });
    expect(f.signals).toEqual([4302]);
  });
});

describe("a run whose group ended without a cancel", () => {
  it("keeps its claim for its populated control group through a restart, beside a new run that took its group's number", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.restart();
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.add(4302, "Tue Nov  3 22:40:00 2026");
    const c = await f.line.forTask("C").claim({ pid: 4302, demand: small });
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting", C: c.state });

    f.events(SCOPE, 0);
    await f.pass();
    expect(f.kept("A")).toEqual([]);
    expect(f.line.snapshot().runs.map((run) => run.taskId)).toEqual(["B", "C"]);
    expect(f.line.endedRuns().map((run) => [run.id, run.how])).toEqual([[f.a, "released"]]);
  });

  it("reserves its whole declaration while its program has exited but its control group is populated", async () => {
    const f = await started();
    await moveToScope(f);
    // The supervisor, the group's leader, exits; a process it started lives on in its
    // group, placed in the scope, so the group has not ended.
    f.replace((rows) => [
      ...rows.filter((row) => row.pid !== 4302),
      ...(processesFromPs("  4305     1  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n") ?? []),
    ]);
    f.place(4305, SCOPE);
    await f.pass();

    expect(f.kept("A")).toEqual([]);
    expect(f.line.snapshot().runs.find((run) => run.id === f.a)).not.toHaveProperty(
      "processesLeft",
    );
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });
});

describe("a run whose group ended between readings", () => {
  it("tells its wrapper, in the end line, which control group keeps the claim", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);

    // 4301 is the wrapper that asked for the run and reads its end line.
    const peak = await f.line.forTask("A").peak(4301);

    expect(peak).toMatchObject({ id: f.a, ended: false, kept: [SCOPE] });
    expect(peakLine(peak)).toContain(`the control group ${SCOPE}, which it moved into,`);
    expect(peakLine(peak)).toContain(
      `run ${f.a} stays in this computer's line and keeps its memory claim`,
    );
    expect(f.kept("A")).toEqual([f.a]);
  });

  it("keeps the claim at the two-second pass that finds its group gone, and releases it at the pass after its control group empties", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await moveToScope(f);
    f.end(4302);

    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.events(SCOPE, 0);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([]);
    expect(f.states()).toEqual({ B: "running" });
  });
});

describe("a control-group read that ends after the run's group", () => {
  it("keeps the claim of a run whose group ends while the read that finds its control group is under way", async () => {
    const f = await started();
    f.events(SCOPE, 1);
    // The engine the run started in the scope, which leaves the group in a session of
    // its own as the group ends, and lives on.
    f.replace((rows) => [
      ...rows,
      ...(processesFromPs("  4305  4302  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n") ?? []),
    ]);
    f.place(4305, SCOPE);
    const open = f.holdDiscovery();
    f.observe();
    f.end(4302);
    f.observe();

    // Before the read has found the scope.
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    open();
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.line.forTask("A").read().kept?.[0]?.cgroups).toEqual([SCOPE]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.events(SCOPE, 0);
    await f.pass();
    expect(f.states()).toEqual({ B: "running" });
  });

  it("keeps the claim when a control group read empty while the run lived holds a process again at its cancel", async () => {
    const f = await started();
    await moveToScope(f);
    f.events(SCOPE, 0);
    await f.pass();
    f.events(SCOPE, 1);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toMatchObject({ id: f.a, kept: [SCOPE] });
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("reserves the whole declaration of a run whose program ended in the table that first shows its control group", async () => {
    const f = await started();
    f.events(SCOPE, 1);
    // The supervisor, the group's leader, exits; a process it started lives on in its
    // group, placed in the scope, and this one table shows both.
    f.replace((rows) => [
      ...rows.filter((row) => row.pid !== 4302),
      ...(processesFromPs("  4305     1  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n") ?? []),
    ]);
    f.place(4305, SCOPE);
    const open = f.holdDiscovery();
    f.observe();

    // Before the read has found the scope.
    expect(f.line.snapshot().runs.find((run) => run.id === f.a)).not.toHaveProperty(
      "processesLeft",
    );
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    open();
    await f.line.cgroupsSettled();
    await f.pass();
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("gives a control group a table found to the run that table verified, never a later run on the same group number", async () => {
    const f = await started();
    f.events(SCOPE, 1);
    f.replace((rows) => [
      ...rows,
      ...(processesFromPs("  4305  4302  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n") ?? []),
    ]);
    f.place(4305, SCOPE);
    const open = f.holdStates();
    // The first table's read waits on the state reads; the second table's waits behind it.
    f.observe();
    await new Promise((resolve) => setImmediate(resolve));
    f.observe();
    f.end(4302);
    f.observe();
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    const c = await f.line.forTask("C").claim({ pid: 4302, demand: small });

    open();
    await f.line.cgroupsSettled();

    expect(c.state).toBe("running");
    expect(f.line.forTask("A").read().kept?.[0]?.cgroups).toEqual([SCOPE]);
    if (!c.id) throw new Error("C holds a place");
    expect(await f.line.forTask("C").cancel(c.id)).not.toHaveProperty("kept");
    expect(f.kept("C")).toEqual([]);
  });
});

describe("a run its cancel stopped while its program ran", () => {
  it("tells its wrapper it was cancelled while its claim is kept and after it leaves", async () => {
    const f = await started();
    await moveToScope(f);
    await f.line.forTask("A").cancel(f.a);

    expect(await f.line.forTask("A").peak(4301)).toMatchObject({
      id: f.a,
      ended: false,
      cancelled: true,
      kept: [SCOPE],
    });

    f.events(SCOPE, 0);
    await f.pass();
    expect(await f.line.forTask("A").peak(4301)).toMatchObject({
      id: f.a,
      ended: true,
      cancelled: true,
    });
  });
});

describe("which control groups are a run's own", () => {
  const cases: [string, boolean][] = [
    [SCOPE, true],
    [`${SERVICE}/worker`, true],
    [SERVICE, false],
    ["/user.slice/user-1000.slice/user@1000.service/app.slice", false],
    ["/user.slice", false],
    ["/", false],
    ["/user.slice/user-1000.slice/user@1000.service/app.slice/infinitary.service-2", true],
  ];
  for (const [path, own] of cases)
    it(`${path} is ${own ? "the run's own" : "shared with its caller"}`, () => {
      expect(ownCgroup(path, SERVICE)).toBe(own);
    });

  it("reads the unified hierarchy's path from a process's cgroup file and none from a version 1 file", () => {
    expect(cgroupPath(`0::${SCOPE}\n`)).toBe(SCOPE);
    expect(cgroupPath(`0::${SCOPE} (deleted)\n`)).toBe(SCOPE);
    expect(
      cgroupPath("12:memory:/user.slice\n1:name=systemd:/user.slice/session-3.scope\n"),
    ).toBeUndefined();
  });
});
