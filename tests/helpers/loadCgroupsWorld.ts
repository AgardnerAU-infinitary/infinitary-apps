import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { CpuInfo } from "node:os";
import { dirname, join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { expect, vi } from "vitest";
import { LoadLine } from "../../src/core/placed/loadLine";
import { RESTART_PLACES_FILE } from "../../src/core/placed/loadRestartPlaces";
import {
  type ProcessPass,
  type ProcessReading,
  processesFromPs,
} from "../../src/core/placed/processResources";
import { ResourceSampler } from "../../src/core/placed/resourceSampler";
import { type CgroupState, linuxCgroups, type RunCgroups } from "../../src/core/placed/runCgroups";
import { readLoadJournal } from "./loadJournal";
import { scratchDir } from "./scratchDirs";

/**
 * The real LoadLine over the real control-group reader, for `src/core/placed/loadCgroups.test.ts`.
 * Fixture: a folder tree laid out as Linux lays out /sys/fs/cgroup/<path>/cgroup.events, with
 * the paths a systemd user manager gives a service and a transient scope in a slice; recorded
 * Mac ps rows for the process table, a wrapper leading each run's group, each row carrying the
 * control group its process is in, as the Linux table's pass reads it from /proc/<pid>/cgroup;
 * a 24 GiB computer reading 16 GiB available. Installed memory less the margin is 21.6 GiB and
 * the measured room 13.6 GiB, so an 18 GiB run starts only when nothing counts as running.
 */

export const gib = 1024 ** 3;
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
export const small = { cpu: 4, memoryBytes: gib };
export const big = { cpu: 2, memoryBytes: 18 * gib };

export const SERVICE = "/user.slice/user-1000.slice/user@1000.service/app.slice/infinitary.service";
export const SCOPE =
  "/user.slice/user-1000.slice/user@1000.service/trials.slice/trials-a.slice/trial-a.scope";

const lines: LoadLine[] = [];
const restores: (() => void)[] = [];
/** After each test: real timers and mocks again, a writable load folder, and every line disposed. */
export function cleanUp(): void {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const restore of restores.splice(0)) restore();
  for (const line of lines.splice(0)) line.dispose();
}

/**
 * The line's load folder, once the journal has its file: `refuse` makes it refuse every save,
 * as a folder the app cannot write does, and `allow` makes it writable again.
 */
export async function store(f: { line: LoadLine; stateFile: string }) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await f.line.journalLog.written();
  const folder = dirname(f.stateFile);
  const allow = () => chmodSync(folder, 0o700);
  restores.push(allow);
  return { refuse: () => chmodSync(folder, 0o500), allow };
}

/** The tasks the line keeps a restart place for. */
export function restartPlaces(f: { stateFile: string }): string[] {
  const file = join(dirname(f.stateFile), RESTART_PLACES_FILE);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { taskId: string }[]).map((place) => place.taskId)
    : [];
}

/** A line over the given groups, each wrapper asking from the app's service, with a signal ending its group at once. */
export async function setup(pids: number[]) {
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
export async function started() {
  const f = await setup([4302, 4403]);
  const a = await f.line.forTask("A").claim({ pid: 4302, demand: small });
  const b = await f.line.forTask("B").claim({ pid: 4403, demand: big });
  if (!a.id || !b.id) throw new Error("each run holds a place");
  expect(f.states()).toEqual({ A: "running", B: "waiting" });
  // Not a copy: a restart replaces the line the fixture holds.
  return Object.assign(f, { a: a.id, b: b.id });
}

/** The run's program moves into its transient scope, and a reading sees it there. */
export async function moveToScope(f: Awaited<ReturnType<typeof started>>) {
  f.events(SCOPE, 1);
  f.place(4302, SCOPE);
  await f.pass();
}

/** A process of run A's group 4302 that `parent` started. */
export const engine = (pid: number, parent = 4302) =>
  processesFromPs(`  ${pid}  ${parent}  4302 0:00.01  1200 Tue Nov  3 21:25:11 2026\n`) ?? [];

/** A transient scope of its own for the process, in the same slice as `SCOPE`. */
export const scopeOf = (pid: number) => SCOPE.replace("trial-a.scope", `trial-${pid}.scope`);

/** The engine the run started, 4305 in its group, placed in the populated scope. */
export function engineInScope(f: Awaited<ReturnType<typeof started>>) {
  f.events(SCOPE, 1);
  f.replace((rows) => [...rows, ...engine(4305)]);
  f.place(4305, SCOPE);
}

/**
 * The app's sampler over the fixture's table and clock, handing the line each process pass
 * as it returns and its reading once the memory read answers. `between` runs in the
 * reading's processor window, between its two passes; `memory` holds the memory read;
 * `pass` holds the first pass's return, its table read as the pass began.
 */
export function samplerOver(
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
