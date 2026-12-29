import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";

/** The run a program counts as, and whether its living parents lead there or only an earlier table did. */
type Found = { hold: string; living: boolean };

const identity = (row: ProcessReading) => `${row.pid}:${row.started}`;

/**
 * The programs each run in the line started, whatever process group they are in: package
 * managers, test runners and `timeout` often start theirs in a group of its own, and on
 * Windows an app execution alias starts one outside the run's job, so the run's group alone
 * can hold only idle parents.
 *
 * A program counts as the nearest run at or above it, so one that a run started and that
 * took its own place counts once, as its own. A program counted once stays its run's after
 * the program that started it ends and the system gives it another parent, for as long as
 * the run is in the line. In memory only: after a restart, or when that parent ended before
 * any table listed the program, nothing leads from it to its run.
 */
export class RunPrograms {
  /** Each program counted at the newest table, by process number and birth, and its run's hold id. */
  private counted = new Map<string, string>();

  /** Each hold's programs in one process table, by hold id; a hold with none is left out. */
  read(held: readonly Held[], rows: readonly ProcessReading[]): Map<string, ProcessReading[]> {
    const holds = new Map(held.map((one) => [one.pid, one.id]));
    const ids = new Set(holds.values());
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const answers = new Map<number, Found | undefined>();
    const find = (row: ProcessReading | undefined): Found | undefined => {
      if (!row) return undefined;
      const own = holds.get(row.group);
      if (own) return { hold: own, living: true };
      if (row.pid <= 1) return undefined;
      if (answers.has(row.pid)) return answers.get(row.pid);
      // Set first, so a table whose parents form a circle ends the walk.
      answers.set(row.pid, undefined);
      const above = find(byPid.get(row.parent));
      const before = this.counted.get(identity(row));
      const answer =
        above?.living || !before || !ids.has(before) ? above : { hold: before, living: false };
      answers.set(row.pid, answer);
      return answer;
    };
    const programs = new Map<string, ProcessReading[]>();
    const counted = new Map<string, string>();
    for (const row of rows) {
      const hold = find(row)?.hold;
      if (!hold) continue;
      counted.set(identity(row), hold);
      const listed = programs.get(hold);
      if (listed) listed.push(row);
      else programs.set(hold, [row]);
    }
    this.counted = counted;
    return programs;
  }
}
