import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { CpuInfo } from "node:os";
import { dirname, join } from "node:path";
import { HERE } from "@shared/deviceNames";
import { loadRunWords } from "@shared/load";
import {
  RESOURCE_MAX_AGE_MS,
  RESOURCE_REFRESH_MS,
  type ResourceObservation,
} from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runTaskAxiCli } from "../axi/cli";
import { loadAxi, peakLine } from "../axi/loadCommands";
import { LoadLine } from "./loadLine";
import { RESTART_PLACES_FILE } from "./loadRestartPlaces";
import { CANCEL_GRACE_MS, PEAK_WAIT_MS } from "./loadRunCalls";
import { type ProcessPass, type ProcessReading, processesFromPs } from "./processResources";
import { ResourceSampler } from "./resourceSampler";
import {
  type CgroupState,
  cgroupPath,
  linuxCgroups,
  ownCgroup,
  RUN_CGROUP_READS,
  RUN_CGROUPS_TRIM,
  type RunCgroups,
} from "./runCgroups";

// Intent: the ask to fix host scheduling. A cancel killed a run's process group and released
// its memory claim while the engine the run had started in a session of its own still held
// memory in the run's transient systemd scope; with nothing left running, the line then
// admitted the next run against installed memory alone. The rule checked here on the real
// LoadLine and the real control-group reader (docs/heavy-runs.md, "A control group of the
// run's own"): a started run whose group has ended keeps its memory claim, and its count as
// an admitted run, while a control group it moved into holds a process or cannot be read.
// Fixture: a folder tree laid out as Linux lays out /sys/fs/cgroup/<path>/cgroup.events, with
// the paths a systemd user manager gives a service and a transient scope in a slice; recorded
// Mac ps rows for the process table, a wrapper leading each run's group, each row carrying the
// control group its process is in, as the Linux table's pass reads it from /proc/<pid>/cgroup;
// a 24 GiB computer reading 16 GiB available. Installed memory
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
const restores: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const restore of restores.splice(0)) restore();
  for (const line of lines.splice(0)) line.dispose();
});

/**
 * The line's load folder, once the journal has its file: `refuse` makes it refuse every save,
 * as a folder the app cannot write does, and `allow` makes it writable again.
 */
async function store(f: { line: LoadLine; stateFile: string }) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await f.line.journalLog.written();
  const folder = dirname(f.stateFile);
  const allow = () => chmodSync(folder, 0o700);
  restores.push(allow);
  return { refuse: () => chmodSync(folder, 0o500), allow };
}

/** The tasks the line keeps a restart place for. */
function restartPlaces(f: { stateFile: string }): string[] {
  const file = join(dirname(f.stateFile), RESTART_PLACES_FILE);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { taskId: string }[]).map((place) => place.taskId)
    : [];
}

/** A line over the given groups, each wrapper asking from the app's service, with a signal ending its group at once. */
async function setup(pids: number[]) {
  const folder = scratchDir("load-cgroups-");
  const sys = join(folder, "sys");
  const stateFile = join(folder, "load", "holds.json");
  let processes = pids.flatMap((pid) => leader(pid));
  const placed = new Map<number, string>();
  /** The process table as a pass reads it: each row with its process's control group. */
  const rows = (): ProcessReading[] =>
    processes.map((row) => {
      const cgroup = placed.get(row.pid);
      return cgroup ? { ...row, cgroup } : row;
    });
  const live = new Set(pids);
  const clock = { now: 0 };
  const signals: number[] = [];
  /** Puts the process in the control group, as its `/proc/<pid>/cgroup` then reads. */
  const place = (pid: number, path: string) => {
    placed.set(pid, path);
  };
  /** The control group's `cgroup.events` as the kernel writes it. */
  const events = (path: string, populated: 0 | 1) => {
    mkdirSync(join(sys, path), { recursive: true });
    writeFileSync(join(sys, path, "cgroup.events"), `populated ${populated}\nfrozen 0\n`);
  };
  events(SERVICE, 1);
  for (const pid of pids) place(pid, SERVICE);
  const reader = linuxCgroups(sys);
  // A slow file system: a control group's state is read once `states` opens, and a
  // cancel's process table, as it stood when asked, is answered once `table` opens.
  const gates: { states?: Promise<void>; table?: Promise<void> } = {};
  const asked = { state: 0, table: 0, reading: 0, mostReading: 0 };
  const waiters: { kind: "state" | "table"; count: number; resolve: () => void }[] = [];
  const ask = (kind: "state" | "table") => {
    asked[kind]++;
    for (const waiter of waiters.filter((one) => one.kind === kind && asked[kind] >= one.count)) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  /** Resolves once `more` such reads beyond those asked for so far have been asked for. */
  const whenAsked = (kind: "state" | "table", more = 1) =>
    new Promise<void>((resolve) => {
      waiters.push({ kind, count: asked[kind] + more, resolve });
    });
  /**
   * `survives`: the group takes each signal and lives on, as one ignoring its termination does;
   * `takesKill`: a kill still ends it.
   * `unreadTable`: the process table cannot be read, as when `/proc` is not answering.
   * `queued`: a cancel's table waits for the shared reader's next pass, which reads
   * the processes as they stand when `table` opens, and tells when it began.
   */
  const hooks: {
    afterState?: (path: string, state: CgroupState) => void;
    survives?: boolean;
    takesKill?: boolean;
    unreadTable?: boolean;
    queued?: boolean;
  } = {};
  const cgroups: RunCgroups = {
    state: async (path) => {
      asked.reading++;
      asked.mostReading = Math.max(asked.mostReading, asked.reading);
      ask("state");
      try {
        await gates.states;
        const state = await reader.state(path);
        hooks.afterState?.(path, state);
        return state;
      } finally {
        asked.reading--;
      }
    },
  };
  const gate = (name: keyof typeof gates) => {
    let open = () => {};
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    gates[name] = held;
    return () => {
      if (gates[name] === held) gates[name] = undefined;
      open();
    };
  };
  const open = () => {
    const line = new LoadLine({
      stateFile,
      now: () => clock.now,
      wallClock: () => clock.now,
      processes: async () => {
        if (hooks.unreadTable) return null;
        if (hooks.queued) {
          ask("table");
          await gates.table;
          return { rows: rows(), began: clock.now };
        }
        const table = rows();
        ask("table");
        await gates.table;
        return table;
      },
      groupExists: (pid) => live.has(pid),
      stopGroup: (pid, signal) => {
        signals.push(pid);
        if (!hooks.survives || (signal === "SIGKILL" && hooks.takesKill)) end(pid);
      },
      cgroups,
    });
    lines.push(line);
    return line;
  };
  /** The group ends: its processes leave the table, as after a kill. */
  const end = (pid: number) => {
    live.delete(pid);
    for (const row of processes) if (row.group === pid) placed.delete(row.pid);
    processes = processes.filter((row) => row.group !== pid && row.pid !== pid - 1);
  };
  const f = {
    line: open(),
    sys,
    stateFile,
    rows,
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
    observe: () => f.observeWith(rows()),
    /** A reading of a table, by default begun as it arrives; a pass under way returns one begun at `began`. */
    observeWith: (table: ProcessReading[] | null, began?: number) => {
      clock.now += 2000;
      f.line.observe(reading, table, began ?? clock.now);
    },
    /** The line's clock now. */
    time: () => clock.now,
    /** Holds every control group's state read until the returned call. */
    holdStates: () => gate("states"),
    /** Holds a cancel's process table until the returned call. */
    holdTable: () => gate("table"),
    whenAsked,
    /** Time passes with no reading. */
    wait: (ms: number) => {
      clock.now += ms;
    },
    /** The most control-group state reads that were under way at once. */
    mostReading: () => asked.mostReading,
    hooks,
    add: (pid: number, born?: string) => {
      processes = [...processes, ...leader(pid, born)];
      live.add(pid);
      place(pid, SERVICE);
    },
    replace: (next: (rows: ProcessReading[]) => ProcessReading[]) => {
      processes = next(processes);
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
    journal: () => readLoadJournal(dirname(stateFile)),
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
    const journal = await f.journal();
    expect(
      journal
        .filter((entry) => entry.taskId === "A" && ["kept", "release"].includes(entry.event))
        .map((entry) => entry.event),
    ).toEqual(["kept", "release"]);
    expect(journal.find((entry) => entry.event === "release")?.why).toBe("its task cancelled it");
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
      "Run ended on \u2068Linux box\u2069 · memory held for work it left · 4 processors · 1.00 GB declared",
    );
    expect(row && loadRunWords(row, HERE.this)).toBe(
      "Run ended on this computer · memory held for work it left · 4 processors · 1.00 GB declared",
    );
    expect(f.line.taskIds()).toEqual(["B"]);
  });

  it("takes its termination signal when the line cannot save the control group its cancel's table shows", async () => {
    const f = await started();
    engineInScope(f);
    (await store(f)).refuse();

    await f.line
      .forTask("A")
      .cancel(f.a)
      .catch(() => undefined);

    expect(f.signals).toEqual([4302]);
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

  // docs/heavy-runs.md, "A whole group's lifetime": a run that ended while the app ran keeps no
  // place, even when a restart's line releases it, at a two-second pass before any reading.
  it("keeps no restart place when its control group empties after a restart, before any reading", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await moveToScope(f);
    f.end(4302);
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);

    f.restart();
    f.events(SCOPE, 0);
    for (let pass = 0; pass < 2; pass++) {
      vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
      await f.line.cgroupsSettled();
    }

    expect(f.line.snapshot().runs.map((run) => run.taskId)).toEqual(["B"]);
    expect(restartPlaces(f)).toEqual([]);
  });

  // docs/heavy-runs.md, "A whole group's lifetime": a run whose group ended while the app was
  // away keeps a restart place, also when a reading shows that before its control group empties.
  it("keeps its restart place when its group ended while the app was away, through a reading before its control group empties", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);
    f.restart();
    await f.pass();
    expect(f.kept("A")).toEqual([f.a]);

    f.events(SCOPE, 0);
    await f.pass();

    expect(f.line.snapshot().runs.map((run) => run.taskId)).toEqual(["B"]);
    expect(restartPlaces(f)).toEqual(["A"]);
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

describe("a run whose program exited while its control group holds its work", () => {
  it("counts its quiet stretch from its processes, as a run whose program runs", async () => {
    const f = await started();
    f.events(SCOPE, 1);
    // The supervisor exits; a process it started, having worked six seconds, lives on in its group, in the scope.
    f.replace((rows) => [
      ...rows.filter((row) => row.pid !== 4302),
      ...(processesFromPs("  4305     1  4302 0:06.00  1200 Tue Nov  3 21:25:11 2026\n") ?? []),
    ]);
    f.place(4305, SCOPE);
    await f.pass();
    await f.pass();

    expect(f.line.snapshot().runs.find((run) => run.id === f.a)?.quietMs).toBe(2000);
  });
});

describe("a run whose group ended between readings", () => {
  it("tells its wrapper, in the end line, which control group keeps the claim", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);

    // 4301 is the wrapper that asked for the run and reads its end line; it waits for the next table.
    const answer = f.line.forTask("A").peak(4301);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    f.observe();
    const peak = await answer;

    expect(peak).toMatchObject({ id: f.a, ended: false, kept: [SCOPE] });
    expect(peakLine(peak)).toContain(`the control group ${SCOPE}, which it moved into,`);
    expect(peakLine(peak)).toContain(
      `run ${f.a} stays in this computer's line and keeps its memory claim`,
    );
    expect(f.kept("A")).toEqual([f.a]);
  });

  it("keeps the claim when no table comes in the wait for one after a two-second pass finds its group gone, and releases it at the pass after its control group empties", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await moveToScope(f);
    f.end(4302);

    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.wait(RESOURCE_MAX_AGE_MS);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    f.events(SCOPE, 0);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    expect(f.kept("A")).toEqual([]);
    // The next run starts at the next reading, as a stale one judges no room.
    await f.pass();
    expect(f.states()).toEqual({ B: "running" });
  });
});

/** A process of run A's group 4302 that `parent` started. */
const engine = (pid: number, parent = 4302) =>
  processesFromPs(`  ${pid}  ${parent}  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n`) ?? [];

/** A transient scope of its own for the process, in the same slice as `SCOPE`. */
const scopeOf = (pid: number) => SCOPE.replace("trial-a.scope", `trial-${pid}.scope`);

/** The engine the run started, 4305 in its group, placed in the populated scope. */
function engineInScope(f: Awaited<ReturnType<typeof started>>) {
  f.events(SCOPE, 1);
  f.replace((rows) => [...rows, ...engine(4305)]);
  f.place(4305, SCOPE);
}

describe("a control-group read that ends after the run's group", () => {
  it("keeps the claim of a run whose group ends while the read of its control group's state is under way", async () => {
    const f = await started();
    // The engine the run started in the scope leaves the group in a session of its own
    // as the group ends, and lives on there.
    engineInScope(f);
    const open = f.holdStates();
    const reading = f.whenAsked("state");
    f.observe();
    await reading;
    f.end(4302);
    f.observe();
    // The read begun before the group ended reads the scope's file while it says empty,
    // before the engine's move reaches it.
    f.events(SCOPE, 0);
    let first = true;
    f.hooks.afterState = (path) => {
      if (path !== SCOPE || !first) return;
      first = false;
      f.events(SCOPE, 1);
    };

    // Before the read has told whether the scope holds a process.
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
    const open = f.holdStates();
    f.observe();

    // Before the read has told whether the scope holds a process.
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

describe("a process table under way when the run's group ends", () => {
  it("keeps the claim when the two-second pass finds the group gone before the table that first shows its work in a scope", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    engineInScope(f);
    const seen = f.rows();
    const began = f.time();
    // The engine leaves the group in a session of its own as the group ends, and lives on in the scope.
    f.end(4302);

    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.observeWith(seen, began);
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim when its wrapper's end line finds the group gone before the table that first shows its work in a scope", async () => {
    const f = await started();
    engineInScope(f);
    const seen = f.rows();
    const began = f.time();
    f.end(4302);

    const peak = f.line.forTask("A").peak(4301);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    f.observeWith(seen, began);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    f.observe();

    expect(await peak).toMatchObject({ id: f.a, ended: false, kept: [SCOPE] });
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim when the two-second pass finds the group gone after the newest table went stale, before the table under way arrives", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    f.wait(RESOURCE_MAX_AGE_MS + 1);
    engineInScope(f);
    const seen = f.rows();
    const began = f.time();
    f.end(4302);

    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.observeWith(seen, began);
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("follows the control group its wrapper's end line reads its work in, when the group ends before a reading shows it", async () => {
    const f = await started();
    // The newest reading is stale, so the end line reads a table of its own.
    f.wait(RESOURCE_MAX_AGE_MS + 1);
    engineInScope(f);
    const open = f.holdTable();
    const asking = f.whenAsked("table");
    const peak = f.line.forTask("A").peak(4301);
    await asking;
    f.end(4302);
    open();
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    f.observe();

    expect(await peak).toMatchObject({ id: f.a, ended: false, kept: [SCOPE] });
  });
});

/**
 * The app's sampler over the fixture's table and clock, handing the line each process pass
 * as it returns and its reading once the memory read answers. `between` runs in the
 * reading's processor window, between its two passes; `memory` holds the memory read;
 * `pass` holds the first pass's return, its table read as the pass began.
 */
function samplerOver(
  f: Awaited<ReturnType<typeof started>>,
  hold: { between?: () => void; memory?: Promise<void>; pass?: Promise<void> } = {},
) {
  let idle = 0;
  let asked = () => {};
  const memoryAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  let passBegun = () => {};
  const passAsked = new Promise<void>((resolve) => {
    passBegun = resolve;
  });
  const sampler = new ResourceSampler({
    now: f.time,
    wait: async (ms) => {
      hold.between?.();
      hold.between = undefined;
      f.wait(ms);
    },
    cpus: (): CpuInfo[] => [
      { model: "test", speed: 1, times: { user: 1, nice: 0, sys: 1, idle: idle++, irq: 0 } },
    ],
    processes: async (): Promise<ProcessPass> => {
      const rows = f.rows();
      const began = f.time();
      passBegun();
      const held = hold.pass;
      hold.pass = undefined;
      await held;
      return { rows, began, ended: f.time(), beganWall: Date.parse("Tue Nov  3 21:30:00 2026") };
    },
    memory: async () => {
      asked();
      await hold.memory;
      return reading.status === "sampled" ? reading.memory : null;
    },
    passed: (pass) => f.line.passed(pass),
    passing: () => f.line.passing(),
    observed: (observation, processes, began, window, cpuWindow) =>
      f.line.observe(observation, processes, began, window, cpuWindow),
  });
  return { read: () => sampler.read(), memoryAsked, passAsked };
}

describe("a reading whose process pass shows the run's work in a scope before its group ends", () => {
  it("keeps the claim when the two-second pass gives up waiting while the reading still waits on its memory read", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    engineInScope(f);
    let open = () => {};
    const memory = new Promise<void>((resolve) => {
      open = resolve;
    });
    const sampler = samplerOver(f, { memory });
    const reading = sampler.read();
    await sampler.memoryAsked;
    // Both passes showed the engine in the scope; it leaves the group as the group ends.
    f.end(4302);

    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.wait(RESOURCE_MAX_AGE_MS);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
    open();
    await reading;
    await f.line.cgroupsSettled();
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim when the line could not save the scope its last pass showed, and saved again before the reading ended", async () => {
    const f = await started();
    const saves = await store(f);
    let open = () => {};
    const memory = new Promise<void>((resolve) => {
      open = resolve;
    });
    // The engine enters the scope between the reading's passes, as saves start to fail.
    const between = () => {
      engineInScope(f);
      saves.refuse();
    };
    const sampler = samplerOver(f, { memory, between });
    const reading = sampler.read();
    await sampler.memoryAsked;
    saves.allow();
    open();
    await reading;
    await f.line.cgroupsSettled();

    f.end(4302);
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim when only the reading's first pass shows the scope", async () => {
    const f = await started();
    engineInScope(f);
    // The engine leaves the group as the group ends, between the reading's two passes.
    const sampler = samplerOver(f, { between: () => f.end(4302) });

    await sampler.read();
    await f.line.cgroupsSettled();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });
});

/** Another group takes run A's ended number 4302: its leader has exited, and its process 4310 lives in a scope of its own. */
function takeNumber(f: Awaited<ReturnType<typeof started>>) {
  f.add(4302, "Tue Nov  3 22:40:00 2026");
  f.replace((rows) => [
    ...rows.filter((row) => row.pid !== 4302),
    ...(processesFromPs("  4310     1  4302 0:00.01  1200 Tue Nov  3 22:40:01 2026\n") ?? []),
  ]);
  f.events(scopeOf(4310), 1);
  f.place(4310, scopeOf(4310));
}

describe("a group that takes an ended run's number before a table tells the run's end", () => {
  it("is never the run's: a table begun after the two-second pass found the number gone ends the run", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });

    takeNumber(f);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.pass();

    expect(f.line.forTask("A").read().kept).toBeUndefined();
    expect(f.states()).toEqual({ B: "running" });
  });

  it("takes no signal from the run's cancel", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    takeNumber(f);
    f.wait(100);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toMatchObject({ id: f.a, signal: "none" });
    expect(answer).not.toHaveProperty("kept");
    expect(f.signals).toEqual([]);
  });
});

describe("a later run on an ended run's group number", () => {
  for (const order of ["as saved", "in the other order"])
    it(`follows the control group its own work moved into, with the ended run's hold ${order}`, async () => {
      const f = await started();
      await moveToScope(f);
      await f.line.forTask("A").cancel(f.a);
      await f.pass();
      f.add(4302, "Tue Nov  3 22:40:00 2026");
      const c = await f.line.forTask("C").claim({ pid: 4302, demand: small });
      if (!c.id) throw new Error("C holds a place");
      if (order !== "as saved") {
        const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as unknown[];
        writeFileSync(f.stateFile, JSON.stringify(saved.toReversed()));
        f.restart();
      }
      // C's supervisor exits; a process it started lives on in its group, in a scope of its own.
      f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4306, 1)]);
      f.events(scopeOf(4306), 1);
      f.place(4306, scopeOf(4306));
      await f.pass();
      f.end(4302);
      await f.pass();

      expect(f.line.forTask("C").read().kept).toEqual([
        { id: c.id, cgroups: [scopeOf(4306)], cancelled: false },
      ]);
    });
});

describe("a claim whose sampled table could not read its wrapper's control group", () => {
  it("reads a fresh table for it, so the run follows the control group its work moves into", async () => {
    const f = await setup([4302, 4403]);
    f.observeWith(
      f.rows().map((row) => {
        if (row.pid !== 4302) return row;
        const { cgroup: _cgroup, ...rest } = row;
        return rest;
      }),
    );
    const a = await f.line.forTask("A").claim({ pid: 4302, demand: small });
    if (!a.id) throw new Error("A holds a place");
    f.events(SCOPE, 1);
    f.place(4302, SCOPE);
    await f.pass();

    expect(await f.line.forTask("A").cancel(a.id)).toMatchObject({ id: a.id, kept: [SCOPE] });
  });

  it("holds nothing for a claim whose fresh table shows another program on its number, and verifies that program when it asks again", async () => {
    const f = await setup([4302, 4403]);
    f.observeWith(
      f.rows().map((row) => {
        if (row.pid !== 4302) return row;
        const { cgroup: _cgroup, ...rest } = row;
        return rest;
      }),
    );
    // The wrapper ends, and another program takes its number before its request is read.
    f.end(4302);
    f.add(4302, "Tue Nov  3 22:40:00 2026");

    expect(await f.line.forTask("A").claim({ pid: 4302, demand: small })).toEqual({
      state: "waiting",
      ahead: 0,
      reason: "unavailable",
    });
    expect(f.states()).toEqual({});

    // That program is a wrapper too, and asks after the next reading.
    await f.pass();
    const c = await f.line.forTask("C").claim({ pid: 4302, demand: small });
    expect(c.state).toBe("running");
    f.events(SCOPE, 1);
    f.place(4302, SCOPE);
    await f.pass();
    if (!c.id) throw new Error("C holds a place");
    expect(await f.line.forTask("C").cancel(c.id)).toMatchObject({ id: c.id, kept: [SCOPE] });
  });
});

describe("a control-group read the run's cancel or a restart overtakes", () => {
  it("keeps the claim when its cancel ends the group's process in the scope before any reading has shown it there", async () => {
    const f = await started();
    // Work the engine left in a session of its own keeps the scope populated after the kill.
    engineInScope(f);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toEqual({ id: f.a, state: "running", signal: "TERM", kept: [SCOPE] });
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim when a read begun before its group ended found the scope gone and the scope then returned", async () => {
    const f = await started();
    await moveToScope(f);
    // The program goes back to the service's control group, and systemd removes the scope.
    f.place(4302, SERVICE);
    rmSync(join(f.sys, SCOPE), { recursive: true });
    const open = f.holdStates();
    const reading = f.whenAsked("state");
    f.observe();
    await reading;
    f.end(4302);
    f.observe();
    // A unit of the same name starts again once the first read has found it gone.
    f.hooks.afterState = (path, state) => {
      if (path === SCOPE && state === "gone") f.events(SCOPE, 1);
    };

    open();
    await f.line.cgroupsSettled();

    expect(f.kept("A")).toEqual([f.a]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("reserves the declaration of a run whose program exited when its work enters a scope an earlier read found empty, whatever a read begun before that table finds", async () => {
    const f = await started();
    await moveToScope(f);
    // The program goes back to the service's control group, and the scope empties.
    f.place(4302, SERVICE);
    f.events(SCOPE, 0);
    await f.pass();
    const open = f.holdStates();
    const reading = f.whenAsked("state");
    f.observe();
    await reading;
    // The supervisor exits; a process it started lives on in its group, in the scope.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305, 1)]);
    f.place(4305, SCOPE);
    f.observe();
    // The read begun before that table reads the scope's file before the move reaches it.
    f.hooks.afterState = (path) => {
      if (path === SCOPE) f.events(SCOPE, 1);
    };

    open();
    await f.line.cgroupsSettled();

    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim across a restart that comes before a read has told its control group's state", async () => {
    const f = await started();
    engineInScope(f);
    const open = f.holdStates();
    f.observe();
    // The engine leaves the group in a session of its own and lives on in the scope.
    f.end(4302);
    f.observe();

    f.restart();
    open();
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("sends no signal when the run's group ends and another group takes its number while its cancel reads the process table", async () => {
    const f = await started();
    await moveToScope(f);
    const open = f.holdTable();
    const reading = f.whenAsked("table");
    const answer = f.line.forTask("A").cancel(f.a);
    await reading;
    f.end(4302);
    await f.pass();
    f.add(4302, "Tue Nov  3 22:40:00 2026");

    open();

    expect(await answer).toEqual({ id: f.a, state: "running", signal: "none", kept: [SCOPE] });
    expect(f.signals).toEqual([]);
  });

  it("answers the cancel of a run with no control group of its own while another run's read waits", async () => {
    const f = await started();
    await moveToScope(f);
    const open = f.holdStates();
    const waiting = f.whenAsked("state");
    f.observe();
    await waiting;

    const answer = await f.line.forTask("B").cancel(f.b);

    expect(answer).toEqual({ id: f.b, state: "waiting", signal: "TERM" });
    expect(f.states()).toEqual({ A: "running" });
    open();
  });

  it("reads many control groups a bounded number at a time, with a cancel's read beside a reading's", async () => {
    const f = await started();
    const engines = Array.from({ length: 40 }, (_, at) => 4310 + at);
    const scopes = engines.map((pid) => scopeOf(pid));
    f.replace((rows) => [...rows, ...engines.flatMap((pid) => engine(pid))]);
    for (const [at, pid] of engines.entries()) {
      f.events(scopes[at] as string, 1);
      f.place(pid, scopes[at] as string);
    }

    f.observe();
    const answer = await f.line.forTask("A").cancel(f.a);
    await f.line.cgroupsSettled();

    expect(f.mostReading()).toBeLessThanOrEqual(RUN_CGROUP_READS);
    expect(answer.kept?.toSorted()).toEqual(scopes.toSorted());
  });

  it("follows a control group the newest table shows its work in, in the place of one read empty or gone, when it already follows 64", async () => {
    const f = await started();
    const engines = Array.from({ length: RUN_CGROUPS_TRIM }, (_, at) => 4310 + at);
    f.replace((rows) => [...rows, ...engines.flatMap((pid) => engine(pid))]);
    for (const pid of engines) {
      f.events(scopeOf(pid), 1);
      f.place(pid, scopeOf(pid));
    }
    await f.pass();
    // Every engine leaves the group in a session of its own. The first one's scope
    // cannot be read, the second's empties, and systemd removes the third's.
    const [unread, emptied, removed] = engines.map((pid) => scopeOf(pid)) as [
      string,
      string,
      string,
    ];
    f.replace((rows) => rows.filter((row) => !engines.includes(row.pid)));
    f.events(emptied, 0);
    rmSync(join(f.sys, unread, "cgroup.events"));
    mkdirSync(join(f.sys, unread, "cgroup.events"));
    rmSync(join(f.sys, removed), { recursive: true });
    await f.pass();
    // Two more engines start, each in a new scope.
    f.replace((rows) => [...rows, ...engine(4400), ...engine(4401)]);
    f.events(SCOPE, 1);
    f.place(4400, SCOPE);
    f.events(scopeOf(4401), 1);
    f.place(4401, scopeOf(4401));
    f.observe();
    const followed = [SCOPE, scopeOf(4401), unread, ...engines.slice(3).map((pid) => scopeOf(pid))];
    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as {
      id: string;
      cgroups?: string[];
    }[];
    expect(saved.find((held) => held.id === f.a)?.cgroups?.toSorted()).toEqual(followed.toSorted());
    f.end(4302);
    await f.pass();

    expect(f.line.forTask("A").read().kept?.[0]?.cgroups?.toSorted()).toEqual(followed.toSorted());
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("follows a control group the last table before its group ended shows, while reads have not yet found the ones it follows gone", async () => {
    const f = await started();
    const engines = Array.from({ length: RUN_CGROUPS_TRIM }, (_, at) => 4310 + at);
    f.replace((rows) => [...rows, ...engines.flatMap((pid) => engine(pid))]);
    for (const pid of engines) {
      f.events(scopeOf(pid), 1);
      f.place(pid, scopeOf(pid));
    }
    await f.pass();
    // Every engine ends and systemd removes its scope; one more engine starts in a new scope,
    // and the table that shows it is the last before the group ends.
    for (const pid of engines) rmSync(join(f.sys, scopeOf(pid)), { recursive: true });
    f.replace((rows) => [...rows.filter((row) => !engines.includes(row.pid)), ...engine(4400)]);
    f.events(SCOPE, 1);
    f.place(4400, SCOPE);
    f.observe();
    f.end(4302);
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("reports the claim kept while no read begun after its group ended has answered, though an earlier read found its scope empty", async () => {
    const f = await started();
    await moveToScope(f);
    // The program goes back to the service's control group, and a read finds the scope empty.
    f.place(4302, SERVICE);
    f.events(SCOPE, 0);
    await f.pass();
    // Work outside the group's reach enters the scope again.
    f.events(SCOPE, 1);
    const open = f.holdStates();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const answer = f.line.forTask("A").cancel(f.a);
    await vi.advanceTimersByTimeAsync(PEAK_WAIT_MS);

    expect(await answer).toEqual({ id: f.a, state: "running", signal: "TERM", kept: [SCOPE] });
    open();
  });
});

describe("a cancel whose run's group lives past its termination signal", () => {
  it("sends no kill when the group ends in its grace and another group takes its number", async () => {
    const f = await started();
    await moveToScope(f);
    f.hooks.survives = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const answer = f.line.forTask("A").cancel(f.a);
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS / 2);
    f.end(4302);
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);

    expect(await answer).toEqual({ id: f.a, state: "running", signal: "TERM", kept: [SCOPE] });
    expect(f.signals).toEqual([4302]);
  });

  it("sends no kill when the run left the line in its grace, though a group with its leader's number and birth second runs", async () => {
    const f = await started();
    f.hooks.survives = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const answer = f.line.forTask("A").cancel(f.a);
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS / 2);
    f.end(4302);
    await f.pass();
    // A Mac stamps a birth to the second, so a number reused within it reads the same.
    f.add(4302);
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);

    expect(await answer).toEqual({ id: f.a, state: "running", signal: "TERM" });
    expect(f.signals).toEqual([4302]);
  });
});

describe("a cancel whose process table cannot be read again in its grace", () => {
  it("sends no kill and keeps the run in the line, since it cannot tell the group is still the run's", async () => {
    const f = await started();
    await moveToScope(f);
    f.hooks.survives = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const answer = f.line.forTask("A").cancel(f.a);
    const refused = expect(answer).rejects.toThrow(
      `The run ${f.a} took a termination signal, and its group could not be checked again, so it took no kill signal and stays in this computer's line`,
    );
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS / 2);
    f.hooks.unreadTable = true;
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
    await refused;

    expect(f.signals).toEqual([4302]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
    expect(f.kept("A")).toEqual([]);
  });
});

describe("a cancel whose run's leader exits in its grace", () => {
  it("sends no kill when the group ends and another takes its number, leaving only processes the cancel never saw", async () => {
    const f = await started();
    f.replace((rows) => [...rows, ...engine(4305)]);
    await f.pass();
    f.hooks.survives = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const answer = f.line.forTask("A").cancel(f.a);
    const refused = expect(answer).rejects.toThrow("its group could not be checked again");
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS / 2);
    // A new group takes the number; its leader exits and a process it started lives on.
    f.end(4302);
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    f.replace((rows) => [
      ...rows.filter((row) => row.pid !== 4302),
      ...(processesFromPs("  4307     1  4302 0:00.01  1200 Tue Nov  3 22:40:01 2026\n") ?? []),
    ]);
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
    await refused;

    expect(f.signals).toEqual([4302]);
  });

  it("kills the group when a process of it the cancel saw lives on", async () => {
    const f = await started();
    f.replace((rows) => [...rows, ...engine(4305)]);
    await f.pass();
    f.hooks.survives = true;
    f.hooks.takesKill = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const answer = f.line.forTask("A").cancel(f.a);
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS / 2);
    // The supervisor takes its termination and exits; the engine it started ignores it.
    f.replace((rows) => rows.filter((row) => row.pid !== 4302));
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);

    expect(await answer).toMatchObject({ id: f.a, signal: "KILL" });
    expect(f.signals).toEqual([4302, 4302]);
  });
});

describe("waiters of one priority behind a run whose exit a read has not told", () => {
  // Intent: least-held first (taskHoldings) counts a run as holding until admission stops reserving for it.
  it("puts the task that holds nothing first while the read of the table showing its work in a scope waits", async () => {
    const f = await setup([4302, 4403, 4504]);
    await f.line.forTask("A").claim({ pid: 4302, demand: small });
    // The supervisor exits; a process it started lives on in its group, in the service's control group.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305, 1)]);
    f.place(4305, SERVICE);
    await f.pass();
    // It then moves into the scope; this table is the first to show it there.
    f.events(SCOPE, 1);
    f.place(4305, SCOPE);
    const open = f.holdStates();
    f.observe();

    const second = await f.line.forTask("A").claim({ pid: 4403, demand: big });
    const c = await f.line.forTask("C").claim({ pid: 4504, demand: big });

    const ahead = (id?: string) => f.line.snapshot().runs.find((run) => run.id === id)?.ahead;
    expect([ahead(c.id), ahead(second.id)]).toEqual([0, 1]);
    open();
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

describe("a run whose group ends while its cancel reads the process table", () => {
  it("takes no signal when a two-second pass finds the group gone and another group takes its number before the table answers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    const open = f.holdTable();
    const asking = f.whenAsked("table");
    const cancel = f.line.forTask("A").cancel(f.a);
    await asking;
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    takeNumber(f);
    open();

    expect(await cancel).toMatchObject({ id: f.a, signal: "none" });
    expect(f.signals).toEqual([]);
  });

  it("keeps the claim for the scope only that table showed, as a run that ended on its own, though it sends no signal", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    engineInScope(f);
    const open = f.holdTable();
    const asking = f.whenAsked("table");
    const cancel = f.line.forTask("A").cancel(f.a);
    await asking;
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    open();

    expect(await cancel).toMatchObject({ id: f.a, signal: "none", kept: [SCOPE] });
    expect(f.signals).toEqual([]);
    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
    expect(await f.line.forTask("A").peak(4301)).not.toHaveProperty("cancelled");

    f.events(SCOPE, 0);
    await f.pass();

    expect(f.states()).toEqual({ B: "running" });
    expect(f.line.endedRuns().map((run) => [run.id, run.how])).toEqual([[f.a, "released"]]);
  });

  it("releases the run as ended on its own when its first table shows another program leading its group's number", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);
    f.add(4302, "Tue Nov  3 22:40:00 2026");

    expect(await f.line.forTask("A").cancel(f.a)).toMatchObject({ signal: "none", kept: [SCOPE] });
    expect(f.signals).toEqual([]);
    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    f.events(SCOPE, 0);
    await f.pass();
    expect(f.line.endedRuns().map((run) => [run.id, run.how])).toEqual([[f.a, "released"]]);
  });
});

/**
 * Run A's supervisor has exited and its engine 4305, which a table listed in the group, left
 * the group for a session of its own; the group ended, and a process 4305 started, 4311, now
 * lives in a scope of its own in a later group on the number 4302, whose leader has exited.
 */
async function laterGroupFromLeftEngine(f: Awaited<ReturnType<typeof started>>) {
  f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
  f.place(4305, SERVICE);
  await f.pass();
  f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4305 } : row)));
  f.end(4302);
}

function laterGroupMember(f: Awaited<ReturnType<typeof started>>) {
  f.add(4302, "Tue Nov  3 22:40:00 2026");
  f.replace((rows) => [
    ...rows.filter((row) => row.pid !== 4302),
    ...(processesFromPs("  4311  4305  4302 0:00.01  1200 Tue Nov  3 22:40:01 2026\n") ?? []),
  ]);
  f.events(scopeOf(4311), 1);
  f.place(4311, scopeOf(4311));
}

describe("a later group on an ended run's number, started by a process the run left outside its group", () => {
  it("gives the run no control group from a table begun before the end was found", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await laterGroupFromLeftEngine(f);
    const began = f.time();
    laterGroupMember(f);
    const table = f.rows();
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.replace((rows) => rows.filter((row) => row.pid !== 4311));
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);

    f.observeWith(table, began);
    await f.line.cgroupsSettled();
    await f.pass();

    expect(f.line.forTask("A").read().kept).toBeUndefined();
    expect(f.states()).toEqual({ B: "running" });
  });

  it("gives the run no control group from its cancel's table", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await laterGroupFromLeftEngine(f);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    laterGroupMember(f);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toMatchObject({ signal: "none" });
    expect(answer).not.toHaveProperty("kept");
    expect(f.signals).toEqual([]);
  });

  it("gives the run no control group from its cancel's table, asked before the end was found, whose pass began after it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
    f.place(4305, SERVICE);
    await f.pass();
    f.hooks.queued = true;
    const release = f.holdTable();
    const asked = f.whenAsked("table");
    const cancel = f.line.forTask("A").cancel(f.a);
    await asked;
    // While the cancel's pass waits behind another, the group ends and a check finds it gone.
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4305 } : row)));
    f.end(4302);
    f.wait(500);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.wait(500);
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4302 } : row)));
    f.events(scopeOf(4302), 1);
    f.place(4305, scopeOf(4302));
    f.wait(500);
    release();

    const answer = await cancel;

    expect(answer).toMatchObject({ signal: "none" });
    expect(answer).not.toHaveProperty("kept");
    expect(f.signals).toEqual([]);
  });

  it("gives the run no control group from its cancel's table, though a process the run's group listed joined the later group", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    await laterGroupFromLeftEngine(f);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4302 } : row)));
    f.events(scopeOf(4302), 1);
    f.place(4305, scopeOf(4302));
    f.wait(500);

    const answer = await f.line.forTask("A").cancel(f.a);

    expect(answer).toMatchObject({ signal: "none" });
    expect(answer).not.toHaveProperty("kept");
    expect(f.signals).toEqual([]);
  });
});

describe("a cancel of a run whose end a two-second pass found while a reading's process pass is under way", () => {
  it("keeps the claim for the control group that pass shows the run's work in, though it sends no signal", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    engineInScope(f);
    let release = () => {};
    const pass = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sampler = samplerOver(f, { pass });
    const reading = sampler.read();
    await sampler.passAsked;
    // The engine leaves the run's group for a session of its own, staying in the scope.
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4305 } : row)));
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);

    const cancel = f.line.forTask("A").cancel(f.a);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    release();
    await reading;

    expect(await cancel).toMatchObject({ id: f.a, signal: "none", kept: [SCOPE] });
    expect(f.signals).toEqual([]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });
});

describe("a table begun before a two-second pass found the run's group gone", () => {
  it("gives the run no control group of a later group on its number that the table lists", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    const began = f.time();
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    takeNumber(f);

    // The table's pass began before the end and read 4302's folders after another group took it.
    f.observeWith(f.rows(), began);
    await f.line.cgroupsSettled();
    await f.pass();

    expect(f.line.forTask("A").read().kept).toBeUndefined();
    expect(f.states()).toEqual({ B: "running" });
  });

  it("gives the run the control group of a process an earlier table listed in its group", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    // The supervisor exits; the engine it started lives on in the group.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
    f.place(4305, SERVICE);
    await f.pass();
    // The engine moves into a scope of its own as a pass begins, then leaves the group.
    f.events(SCOPE, 1);
    f.place(4305, SCOPE);
    const began = f.time();
    const table = f.rows();
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);

    f.observeWith(table, began);
    await f.line.cgroupsSettled();
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
  });

  it("gives the run the control group of a process it first lists, started by one an earlier table listed in its group", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    // The supervisor exits; the engine it started lives on in the group.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
    f.place(4305, SERVICE);
    await f.pass();
    // The engine starts a worker in the group, which moves into a scope as a pass begins.
    f.replace((rows) => [...rows, ...engine(4306, 4305)]);
    f.events(SCOPE, 1);
    f.place(4306, SCOPE);
    const began = f.time();
    const table = f.rows();
    f.end(4302);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);

    f.observeWith(table, began);
    await f.line.cgroupsSettled();
    await f.pass();

    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
  });
});

describe("a cancel whose run's group ends while a reading's process pass is under way", () => {
  it("keeps the claim for the control group that pass shows the run's work in", async () => {
    const f = await started();
    engineInScope(f);
    let release = () => {};
    const pass = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sampler = samplerOver(f, { pass });
    const reading = sampler.read();
    await sampler.passAsked;
    // The engine leaves the run's group for a session of its own, staying in the scope.
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4305 } : row)));

    const cancel = f.line.forTask("A").cancel(f.a);
    await vi.waitFor(() => expect(f.signals).toEqual([4302]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await reading;

    expect(await cancel).toMatchObject({ id: f.a, signal: "TERM", kept: [SCOPE] });
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });

  it("keeps the claim for the control group a pass begun in its grace shows the run's work in", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = await started();
    // The group lives past its termination signal.
    f.hooks.survives = true;
    const cancel = f.line.forTask("A").cancel(f.a);
    await vi.waitFor(() => expect(f.signals).toEqual([4302]));
    engineInScope(f);
    let release = () => {};
    const pass = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sampler = samplerOver(f, { pass });
    const reading = sampler.read();
    await sampler.passAsked;
    // The engine leaves the group for a session of its own, then the group ends in the grace.
    f.replace((rows) => rows.map((row) => (row.pid === 4305 ? { ...row, group: 4305 } : row)));
    f.end(4302);
    // The cancel's next look in its grace finds the group gone.
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
    release();
    await reading;

    expect(await cancel).toMatchObject({ id: f.a, signal: "TERM", kept: [SCOPE] });
    expect(f.signals).toEqual([4302]);
    expect(f.states()).toEqual({ A: "running", B: "waiting" });
  });
});

describe("a wrapper that takes an ended run's group number before a reading tells the end", () => {
  it("leaves the ended run keeping its claim for its populated control group", async () => {
    const f = await started();
    await moveToScope(f);
    f.end(4302);
    f.add(4302, "Tue Nov  3 22:40:00 2026");
    // A stale reading: the claim reads a table of its own.
    f.wait(RESOURCE_MAX_AGE_MS + 1);

    const c = await f.line.forTask("C").claim({ pid: 4302, demand: small });
    await f.line.cgroupsSettled();

    expect(c.id).toBeDefined();
    expect(f.line.forTask("A").read().kept).toEqual([
      { id: f.a, cgroups: [SCOPE], cancelled: false },
    ]);
    expect(f.states()).toMatchObject({ A: "running", B: "waiting" });
  });
});

describe("a wrapper's end line that reads the sampler's table", () => {
  it("keeps the empty state a later control-group read found, so the run counts only its leftovers", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
    const f = await started();
    // The supervisor exits; the engine it started lives on in the group, in the scope.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
    f.events(SCOPE, 1);
    f.place(4305, SCOPE);
    await f.pass();
    // The engine leaves the scope, and a two-second pass's read finds it empty.
    f.place(4305, SERVICE);
    f.events(SCOPE, 0);
    await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    const left = () => f.line.snapshot().runs.find((run) => run.id === f.a)?.processesLeft;
    expect(left()).toBe(1);

    const peak = f.line.forTask("A").peak(4301);
    await vi.advanceTimersByTimeAsync(0);

    expect(left()).toBe(1);
    await vi.advanceTimersByTimeAsync(PEAK_WAIT_MS);
    expect(await peak).toMatchObject({ id: f.a, ended: false });
  });

  const between: [string, (f: Awaited<ReturnType<typeof started>>) => ProcessReading[] | null][] = [
    ["a newer reading replaces", (f) => f.rows()],
    ["an unreadable reading clears", () => null],
  ];
  for (const [what, table] of between)
    it(`keeps the empty state a later read found when ${what} that table before the end line uses it`, async () => {
      vi.useFakeTimers({
        toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
      });
      const f = await started();
      f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
      f.events(SCOPE, 1);
      f.place(4305, SCOPE);
      await f.pass();
      f.place(4305, SERVICE);
      f.events(SCOPE, 0);
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      await f.line.cgroupsSettled();
      const left = () => f.line.snapshot().runs.find((run) => run.id === f.a)?.processesLeft;
      expect(left()).toBe(1);
      const states = f.holdStates();

      const peak = f.line.forTask("A").peak(4301);
      f.observeWith(table(f));
      await vi.advanceTimersByTimeAsync(0);

      expect(left()).toBe(1);
      states();
      await vi.advanceTimersByTimeAsync(PEAK_WAIT_MS);
      expect(await peak).toMatchObject({ id: f.a, ended: false });
    });
});

describe("a reading whose process pass the line already took the control groups from", () => {
  it("keeps what a later control-group read found, so a run whose program exited counts only its leftovers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const f = await started();
    // The supervisor exits; the engine it started lives on in the group, in the scope.
    f.replace((rows) => [...rows.filter((row) => row.pid !== 4302), ...engine(4305)]);
    f.events(SCOPE, 1);
    f.place(4305, SCOPE);
    let open = () => {};
    const memory = new Promise<void>((resolve) => {
      open = resolve;
    });
    const sampler = samplerOver(f, { memory });
    const reading = sampler.read();
    await sampler.memoryAsked;
    // The engine leaves the scope, and a two-second pass's read finds it empty.
    f.place(4305, SERVICE);
    f.events(SCOPE, 0);
    vi.advanceTimersByTime(RESOURCE_REFRESH_MS);
    await f.line.cgroupsSettled();
    const states = f.holdStates();

    open();
    await reading;

    expect(f.states()).toEqual({ A: "running", B: "running" });
    states();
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
