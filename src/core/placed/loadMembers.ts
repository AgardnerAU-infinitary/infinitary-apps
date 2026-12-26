import type { CgroupFollow } from "./loadCgroupFollow";
import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";

export type RunMembersHost = {
  held: () => Held[];
  /** When each hold's wrapper last asked (`LoadLine.asked`): a table begun before verifies it not. */
  asked: ReadonlyMap<string, number>;
  /** When a check first found each running hold's group number gone (`LoadTables.goneAt`). */
  goneAt: ReadonlyMap<string, number>;
  follow: CgroupFollow;
  /**
   * Whether the hold's group was shown to be its task's (`shownTheTasks`): the
   * line attributes no process to any other, so it follows none of its control groups.
   */
  shown: (held: Held) => boolean;
};

const identity = (row: { pid: number; started: string }) => `${row.pid}:${row.started}`;

/**
 * Which processes of a process table show each running hold's work, so the line
 * follows the control groups they are in (docs/heavy-runs.md, "A control group
 * of the run's own"). A table is read file by file, so one under way when a
 * group ended may list a later group on its number: once a check has found
 * the number gone, a table shows the run's work only through its registered
 * leader, a process an earlier table verified in its group, or a process of
 * the group one of those started.
 */
type TableIndex = {
  byPid: Map<number, ProcessReading>;
  byGroup: Map<number, ProcessReading[]>;
  living: Set<number>;
};

function indexOf(rows: readonly ProcessReading[]): TableIndex {
  const byPid = new Map<number, ProcessReading>();
  const byGroup = new Map<number, ProcessReading[]>();
  const living = new Set<number>();
  for (const row of rows) {
    byPid.set(row.pid, row);
    const group = byGroup.get(row.group);
    if (group) group.push(row);
    else byGroup.set(row.group, [row]);
    if (!row.exited) living.add(row.group);
  }
  return { byPid, byGroup, living };
}

export class RunMembers {
  /**
   * The processes, by number and birth, that the newest table verifying each
   * running hold before its found end listed in its group.
   */
  private readonly members = new Map<string, Set<string>>();

  constructor(private readonly host: RunMembersHost) {}

  /**
   * Whether a table begun at `at` lists each hold's group as the one its caller
   * registered: a group with a living process, whose leader, if listed, has the
   * registered birth, and whose number no check had found gone before the
   * table began, since then another group holds it. A table begun the same
   * moment as the check may predate it (`LoadTables.pending`).
   */
  lives(rows: readonly ProcessReading[], at: number): (held: Held) => boolean {
    return this.livesIn(indexOf(rows), at);
  }

  /**
   * Records the control groups a sampler's table begun at `at` shows each
   * running hold's work in, only for a hold it verified: a hold claimed after
   * it began, or a later hold on the same group number, takes none.
   */
  adopt(rows: readonly ProcessReading[], at: number): void {
    const { follow, goneAt } = this.host;
    if (!follow.on) return;
    const held = this.host.held();
    const active = new Set(held.filter((each) => !each.drain).map((each) => each.id));
    for (const id of this.members.keys()) if (!active.has(id)) this.members.delete(id);
    const index = indexOf(rows);
    const lives = this.livesIn(index, at);
    const groups = new Map<number, string>();
    const shown: ProcessReading[] = [];
    for (const each of held) {
      if (each.state !== "running" || each.drain || !this.host.shown(each)) continue;
      if ((this.host.asked.get(each.id) ?? -Infinity) > at || !lives(each)) continue;
      const own = index.byGroup.get(each.pid) ?? [];
      groups.set(each.pid, each.id);
      if (goneAt.has(each.id)) shown.push(...this.runs(each, own, index.byPid));
      else {
        this.members.set(each.id, new Set(own.map(identity)));
        shown.push(...own);
      }
    }
    follow.adopt(shown, groups);
  }

  /**
   * Records the control groups a cancel's or the wrapper's end line's own
   * table, whose pass began at `began`, shows the hold's work in: every
   * process of its group while no end is found, as before each signal; after a
   * found end only the ones `runs` names, and none from a pass begun after it,
   * which read the number after the group ended.
   */
  direct(rows: readonly ProcessReading[], held: Held, began: number): void {
    if (!this.host.follow.on || !this.host.shown(held)) return;
    const end = this.host.goneAt.get(held.id);
    if (end !== undefined && end < began) return;
    const index = indexOf(rows);
    const own = index.byGroup.get(held.pid) ?? [];
    const shown = end === undefined ? own : this.runs(held, own, index.byPid);
    this.host.follow.adopt(shown, new Map([[held.pid, held.id]]));
  }

  private livesIn({ byPid, living }: TableIndex, at: number): (held: Held) => boolean {
    return (held) => {
      if (!living.has(held.pid) || (this.host.goneAt.get(held.id) ?? Infinity) < at) return false;
      const leader = byPid.get(held.pid);
      return !leader || leader.group !== held.pid || leader.started === held.started;
    };
  }

  /**
   * The processes of `own`, the table's rows in the hold's group number, that
   * are the run's: all of them when the table lists the registered leader in
   * it, or else each that `members` names or that a parent the table lists in
   * the same group started, back to one of those or the registered leader. A
   * parent outside the group links nothing: a known process that left it may
   * have started a later group on the number.
   */
  private runs(
    held: Held,
    own: readonly ProcessReading[],
    byPid: ReadonlyMap<number, ProcessReading>,
  ): ProcessReading[] {
    const leader = identity(held);
    if (own.some((row) => identity(row) === leader)) return [...own];
    const known = this.members.get(held.id);
    const found = new Map<number, boolean>();
    // A stale table may list a parent cycle through reused numbers, so each process is asked once.
    const isRuns = (row: ProcessReading | undefined): boolean => {
      if (!row || row.group !== held.pid) return false;
      const seen = found.get(row.pid);
      if (seen !== undefined) return seen;
      found.set(row.pid, false);
      const key = identity(row);
      const answer = key === leader || !!known?.has(key) || isRuns(byPid.get(row.parent));
      found.set(row.pid, answer);
      return answer;
    };
    return own.filter((row) => isRuns(row));
  }
}
