import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";
import {
  type CgroupState,
  ownCgroup,
  RUN_CGROUPS_MAX,
  type RunCgroups,
  readBounded,
} from "./runCgroups";

export type CgroupFollowHost = {
  /** This computer's control groups (`hostCgroups`); absent where there are none. */
  cgroups: RunCgroups | undefined;
  held: () => Held[];
  commit: (next: Held[]) => void;
  /** Whether the line has stopped or failed, so a read's answer changes nothing. */
  idle: () => boolean;
  fail: (error: unknown) => void;
  /** A draining run that a read begun after its group ended found still kept; told once. */
  kept: (held: Held, cgroups: string[]) => void;
  /** After a read whose answer released a run or changed what a control group holds. */
  answered: () => void;
};

/**
 * The control groups the line's runs moved into, and what reads of them found
 * (docs/heavy-runs.md, "A control group of the run's own"). Which control group
 * each process is in comes with the process table, read in the same pass as its
 * birth; whether a control group holds a process is read here, asynchronously,
 * so the main thread never waits on a file. `LoadLine` asks it.
 */
export class CgroupFollow {
  /** Each followed control group's state at the newest read. */
  private states = new Map<string, CgroupState>();
  private chain: Promise<void> = Promise.resolve();
  /** Whether a read waits behind the one under way. */
  private waiting = false;
  /** How many reads have begun, and how many had begun when each hold drained or a table showed a process in each control group. */
  private reads = 0;
  private drainedAt = new Map<string, number>();
  private shown = new Map<string, number>();
  /** The draining holds a read begun after their group ended has answered, and the answers waited for. */
  private told = new Set<string>();
  private waiters = new Map<string, (() => void)[]>();

  constructor(private readonly host: CgroupFollowHost) {}

  get on(): boolean {
    return !!this.host.cgroups;
  }

  /**
   * The control groups of the run's own that still hold a process or cannot be
   * read, as the newest read found them; one not yet read counts as unreadable.
   * Only a started run has any: a waiting wrapper sits in its caller's.
   */
  unemptied(held: Held): string[] {
    if (!this.on || held.state !== "running" || !held.cgroups) return [];
    return held.cgroups.filter((path) => {
      const state = this.states.get(path) ?? "unread";
      return state === "populated" || state === "unread";
    });
  }

  /**
   * The control groups a draining run keeps its claim for: until a read begun
   * after its group ended has answered, every one, since an earlier read may
   * predate work moving in; none for a run whose group has not ended.
   */
  keptFor(held: Held): string[] {
    if (!held.drain) return [];
    return this.told.has(held.id) ? this.unemptied(held) : (held.cgroups ?? []);
  }

  /**
   * Records, for each hold `groups` names by its group's number, the control
   * group of each living process of that group in `rows` that is one of the
   * run's own. A table's rows carry each process's control group as read with
   * its birth, so no later program on the same number lends it one. Each path
   * the table shows holds a process, whatever a read begun before it finds.
   * Beyond `RUN_CGROUPS_MAX` a new path takes the place of one a read found
   * empty, or else waits in the list, up to as many again, until a read frees
   * places: one found gone leaves at that read, and any other may still hold
   * the run's work.
   * Saved at once, so a restart keeps every path found.
   */
  adopt(rows: readonly ProcessReading[], groups: ReadonlyMap<number, string>): void {
    if (!this.on || !groups.size) return;
    const found = new Map<string, Set<string>>();
    for (const row of rows) {
      const id = row.exited || !row.cgroup ? undefined : groups.get(row.group);
      if (id && row.cgroup) found.set(id, (found.get(id) ?? new Set()).add(row.cgroup));
    }
    let changed = false;
    const next = this.host.held().map((held): Held => {
      const home = held.home;
      if (held.drain || home === undefined) return held;
      const paths = [...(found.get(held.id) ?? [])].filter((path) => ownCgroup(path, home));
      if (!paths.length) return held;
      for (const path of paths) {
        this.states.set(path, "populated");
        this.shown.set(path, this.reads);
      }
      const before = held.cgroups ?? [];
      let cgroups = [...new Set([...before, ...paths])];
      for (const path of before) {
        if (cgroups.length <= RUN_CGROUPS_MAX) break;
        if (this.states.get(path) === "empty") cgroups = cgroups.filter((each) => each !== path);
      }
      cgroups = cgroups.slice(0, 2 * RUN_CGROUPS_MAX);
      if (cgroups.length === before.length && cgroups.every((path) => before.includes(path)))
        return held;
      changed = true;
      const { cgroups: _cgroups, ...rest } = held;
      return cgroups.length ? { ...rest, cgroups } : rest;
    });
    if (changed) this.host.commit(next);
  }

  /** The hold's group has ended: only a read begun from now on may release it. */
  drained(id: string): void {
    this.drainedAt.set(id, this.reads);
    this.told.delete(id);
  }

  /**
   * Starts a read of the followed control groups after the one under way. One
   * read waits at most, so a slow file system never piles reads up behind the readings.
   */
  refresh(): void {
    if (!this.on || this.host.idle()) return;
    if (this.waiting) return;
    this.waiting = true;
    this.chain = this.chain.then(async () => {
      this.waiting = false;
      try {
        await this.read();
      } catch (error) {
        this.host.fail(error);
      }
    });
  }

  /** Resolves once every read started so far has ended. */
  settled(): Promise<void> {
    return this.chain;
  }

  /** Resolves once a read begun after the hold's group ended has answered, or the hold has left. */
  answeredFor(id: string): Promise<void> {
    const held = this.host.held().find((each) => each.id === id);
    if (!held?.drain || this.told.has(id)) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]);
    });
  }

  /**
   * Forgets followed control groups that no longer exist, and reads whether
   * each holds a process. A process that leaves the run's group there, as an
   * engine in a session of its own does, stays in that control group. A
   * draining run leaves only at a read that began after its group ended and
   * finds each control group of its own empty or gone; the next run may then start.
   */
  private async read(): Promise<void> {
    const cgroups = this.host.cgroups;
    if (!cgroups || this.host.idle()) return;
    const read = ++this.reads;
    const paths = [...new Set(this.host.held().flatMap((held) => held.cgroups ?? []))];
    const states = new Map(
      await readBounded(paths, async (path) => [path, await cgroups.state(path)] as const),
    );
    if (this.host.idle()) return;
    // A table read after this read began shows a later moment than its files.
    for (const [path, at] of this.shown)
      if (at >= read) states.set(path, "populated");
      else this.shown.delete(path);
    const changed = [...states].some(([path, state]) => this.states.get(path) !== state);
    this.states = states;
    const after = (held: Held) => !!held.drain && read > (this.drainedAt.get(held.id) ?? 0);
    // A read that began before the group ended may predate the control group's return,
    // so only a later read forgets one of a draining run's.
    this.host.commit(
      this.host.held().map((held): Held => {
        if (held.drain && !after(held)) return held;
        const kept = (held.cgroups ?? []).filter((path) => states.get(path) !== "gone");
        if (kept.length === (held.cgroups?.length ?? 0)) return held;
        const { cgroups: _cgroups, ...rest } = held;
        return kept.length ? { ...rest, cgroups: kept } : rest;
      }),
    );
    const answered = this.host.held().filter(after);
    const done = answered.filter((held) => !this.unemptied(held).length);
    for (const held of answered) {
      if (!done.includes(held) && !this.told.has(held.id))
        this.host.kept(held, this.unemptied(held));
      this.told.add(held.id);
    }
    if (done.length) {
      this.host.commit(this.host.held().filter((held) => !done.includes(held)));
      for (const held of done) {
        this.drainedAt.delete(held.id);
        this.told.delete(held.id);
      }
    }
    for (const [id, resolves] of this.waiters)
      if (this.told.has(id) || !this.host.held().some((held) => held.id === id)) {
        this.waiters.delete(id);
        for (const resolve of resolves) resolve();
      }
    if (done.length || changed) this.host.answered();
  }
}
