import { describe, expect, it } from "vitest";
import type { Held } from "./loadRunCalls";
import { type ProcessReading, processesFromPs } from "./processResources";
import { RunPrograms } from "./runPrograms";

// #1763: a run's peak, quiet stretch and over-ask counted its own process group alone, so a
// full check whose workers led their own groups read as 33 MiB and no processor use.
// Fixture: a recorded Linux table of one full check under pnpm 12: the crewmate's shell
// (249895) runs the wrapper (250297), which started the run's group leader (250318). Its
// groups 2439476 and 2388222 are pnpm scripts', the second holding the test runner (2388273).
// Failure: a program the run started is left out, or one counts for no run, two or another's.
const RECORDED = `
 250297  249895  250297 00:00:00  3748 Tue Dec 29 13:27:45 2026 S
 250318  250297  250318 00:00:00  1412 Tue Dec 29 13:27:45 2026 S
 250657  250318  250318 00:00:00  4360 Tue Dec 29 13:27:45 2026 S
2439364  250657  250318 00:00:00 27956 Tue Dec 29 13:45:43 2026 Sl
2439476 2439364 2439476 00:00:00  1924 Tue Dec 29 13:45:43 2026 S
2439484 2439364 2439484 00:00:00  1852 Tue Dec 29 13:45:43 2026 S
2439485 2439476 2439476 00:00:00  4092 Tue Dec 29 13:45:43 2026 S
2388094 2439485 2439476 00:00:00  2388 Tue Dec 29 14:49:12 2026 S
2388097 2388094 2439476 00:00:00 29344 Tue Dec 29 14:49:12 2026 Sl
2388222 2388097 2388222 00:00:00  1928 Tue Dec 29 14:49:12 2026 S
2388273 2388222 2388222 00:00:52 457192 Tue Dec 29 14:49:12 2026 Rl
3935444 2388273 2388222 00:00:03 425644 Tue Dec 29 15:11:13 2026 Rl
`;
const OUTER = 250318;
const STARTED = [
  250318, 250657, 2439364, 2439476, 2439484, 2439485, 2388094, 2388097, 2388222, 2388273, 3935444,
];

const table = (text: string): ProcessReading[] => {
  const rows = processesFromPs(text);
  if (!rows) throw new Error("The recorded table did not parse");
  return rows;
};
const run = (id: string, pid: number): Held => ({
  id,
  pid,
  taskId: "INF-1763",
  started: "Tue Dec 29 13:27:45 2026",
  demand: { cpu: 2, memoryBytes: 4 * 1024 ** 3 },
  state: "running",
});
/** Each run's programs in one table, by number. */
const read = (programs: RunPrograms, held: Held[], rows: ProcessReading[]) => {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const read = programs.read(held, rows, byPid);
  return Object.fromEntries([...read].map(([id, listed]) => [id, listed.map((row) => row.pid)]));
};
/** The table without some programs, each program one of them started now under `parent`. */
const ended = (rows: ProcessReading[], gone: number[], parent: number) =>
  rows
    .filter((row) => !gone.includes(row.pid))
    .map((row) => (gone.includes(row.parent) ? { ...row, parent } : row));

describe("the programs a run started", () => {
  it("counts every one, in whatever group, and none above the run", () => {
    expect(read(new RunPrograms(), [run("check", OUTER)], table(RECORDED))).toEqual({
      check: STARTED,
    });
  });

  it("counts a program below two runs once, for the nearer one", () => {
    const held = [run("check", OUTER), run("nested", 2388222)];
    expect(read(new RunPrograms(), held, table(RECORDED))).toEqual({
      check: STARTED.slice(0, 8),
      nested: [2388222, 2388273, 3935444],
    });
  });

  it("keeps a program its parent left behind, and what that program starts, until the run leaves", () => {
    const programs = new RunPrograms();
    const held = [run("check", OUTER)];
    const rows = table(RECORDED);
    read(programs, held, rows);
    const orphaned = [
      ...ended(rows, [2388097, 2388222], 1),
      ...table("3939181 2388273 2388222 00:00:00 31232 Tue Dec 29 15:11:16 2026 Rl"),
    ];
    const left = [...STARTED.filter((pid) => pid !== 2388097 && pid !== 2388222), 3939181];
    expect(read(programs, held, orphaned)).toEqual({ check: left });
    expect(read(programs, held, orphaned)).toEqual({ check: left });
    expect(read(programs, [], orphaned)).toEqual({});
  });

  it("keeps a program with its run when a run further up becomes its parent", () => {
    const programs = new RunPrograms();
    const held = [run("check", OUTER), run("nested", 2439476)];
    const rows = table(RECORDED);
    read(programs, held, rows);
    // A Linux subreaper takes in what an ended program below it leaves behind.
    expect(read(programs, held, ended(rows, [2388097], 2439364))).toEqual({
      check: [250318, 250657, 2439364, 2439484],
      nested: [2439476, 2439485, 2388094, 2388222, 2388273, 3935444],
    });
  });

  it("never counts a program below one born after it, which took its parent's number", () => {
    // The births as Linux reads them: ticks of a hundredth of a second since the computer started.
    const boot = Date.parse("Sun Dec 27 13:24:00 2026");
    const rows = [
      ...table(RECORDED).filter((row) => row.pid !== 2388273),
      ...table("2388273 2388222 2388222 00:00:00 31232 Tue Dec 29 15:11:14 2026 R"),
    ].map((row) => ({ ...row, started: `linux:${((row.bornMs ?? 0) - boot) / 10}` }));
    // 3935444 was read as a child of the earlier 2388273, a second before the later one's birth.
    expect(new Set(read(new RunPrograms(), [run("check", OUTER)], rows).check)).toEqual(
      new Set(STARTED.filter((pid) => pid !== 3935444)),
    );
  });

  it("counts a Mac's program whose birth reads before its parent's, as after its clock went back", () => {
    const rows = table(`
  5010  5009  5010 0:00.03  3100 Sun Nov  1 01:50:10 2026
  5140  5010  5140 0:41.20 425644 Sun Nov  1 01:05:12 2026
`);
    expect(read(new RunPrograms(), [run("check", 5010)], rows)).toEqual({ check: [5010, 5140] });
  });

  it("never counts a later program given an earlier one's number", () => {
    const programs = new RunPrograms();
    const held = [run("check", OUTER)];
    const rows = table(RECORDED);
    read(programs, held, rows);
    const later = [
      ...rows.filter((row) => row.pid !== 3935444),
      ...table("3935444    2970 3935444 00:00:09 90000 Tue Dec 29 15:40:00 2026 R"),
    ];
    expect(read(programs, held, later)).toEqual({
      check: STARTED.filter((pid) => pid !== 3935444),
    });
  });
});
