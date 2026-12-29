import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";

const identity = (row: ProcessReading) => `${row.pid}:${row.started}`;

/** A Linux birth, in clock ticks since the computer started, which no clock change moves. */
const birthTick = (row: ProcessReading) =>
  row.started.startsWith("linux:") ? Number(row.started.slice("linux:".length)) : undefined;

/**
 * Linux gives its table one program at a time, so a parent can end after its child was read and
 * its number be a later program's by the time it is reached: born after the child, it is no
 * parent. The Windows reader already names no such parent, and a Mac's birth stamp is local time,
 * which a clock change can set back, so it settles no order.
 */
const bornAfter = (parent: ProcessReading, child: ProcessReading) => {
  const [parentTick, childTick] = [birthTick(parent), birthTick(child)];
  return parentTick !== undefined && childTick !== undefined && parentTick > childTick;
};

/**
 * The programs each run in the line started, whatever process group they are in: package
 * managers, test runners and `timeout` often start theirs in a group of its own, and on
 * Windows an app execution alias starts one outside the run's job, so the run's group alone
 * can hold only idle parents.
 *
 * A program counts as the nearest run at or above it, so one that a run started and that
 * took its own place counts once, as its own. A program counted once stays its run's for as
 * long as the run is in the line: when the program that started it ends, the system gives it
 * another parent, which on Linux can be a program of a run further up. In memory only: after a
 * restart, or when that parent ended before any table listed the program, nothing leads from it
 * to its run.
 */
export class RunPrograms {
  /** Each program counted at the newest table, by process number and birth, and its run's hold id. */
  private counted = new Map<string, string>();

  /** Each hold's programs in one process table, by hold id; a hold with none is left out. */
  read(
    held: readonly Held[],
    rows: readonly ProcessReading[],
    byPid: ReadonlyMap<number, ProcessReading>,
  ): Map<string, ProcessReading[]> {
    if (held.length === 0) {
      this.counted.clear();
      return new Map();
    }
    const holds = new Map(held.map((one) => [one.pid, one.id]));
    const ids = new Set(holds.values());
    const answers = new Map<number, string | undefined>();
    const find = (row: ProcessReading): string | undefined => {
      const own = holds.get(row.group);
      if (own) return own;
      const before = this.counted.get(identity(row));
      if (before && ids.has(before)) return before;
      if (answers.has(row.pid)) return answers.get(row.pid);
      // Set first, so a table whose parents form a circle ends the walk.
      answers.set(row.pid, undefined);
      const parent = byPid.get(row.parent);
      const answer = parent && !bornAfter(parent, row) ? find(parent) : undefined;
      answers.set(row.pid, answer);
      return answer;
    };
    const programs = new Map<string, ProcessReading[]>();
    const counted = new Map<string, string>();
    for (const row of rows) {
      const hold = find(row);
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
