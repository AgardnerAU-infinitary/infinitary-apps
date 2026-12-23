import type { Held } from "./loadRunCalls";
import {
  type CgroupState,
  ownCgroup,
  RUN_CGROUPS_MAX,
  type RunCgroups,
  readBounded,
} from "./runCgroups";

/** Processes whose control group a read is to tell, by the hold the table that listed them verified. */
export type CgroupCandidates = Map<string, Set<number>>;

export type CgroupFollowHost = {
  /** This computer's control groups (`hostCgroups`); absent where there are none. */
  cgroups: RunCgroups | undefined;
  held: () => Held[];
  commit: (next: Held[]) => void;
  /** Whether the line has stopped or failed, so a read's answer changes nothing. */
  idle: () => boolean;
  fail: (error: unknown) => void;
  /** The line's exited programs (`LoadLine.exited`), told here for a hold that can follow a control group. */
  exited: () => Map<string, number>;
  /** A draining run that a read begun after its group ended found still kept; told once. */
  kept: (held: Held, cgroups: string[]) => void;
  /** After a read's answer: `admit` when it released a run or told exits, `notify` when the exits it told changed. */
  answered: (admit: boolean, notify: boolean) => void;
};

/**
 * The line's reads of the control groups its runs moved into, asynchronously so
 * the main thread never waits on a file (docs/heavy-runs.md, "A control group of
 * the run's own"). It owns what the reads found; `LoadLine` asks it.
 */
export class CgroupFollow {
  /** Each followed control group's state at the newest read. */
  private states = new Map<string, CgroupState>();
  private chain: Promise<void> = Promise.resolve();
  /** The read waiting behind the one under way, with the newest table's candidates. */
  private next: { seq?: number; candidates: CgroupCandidates } | undefined;
  /** The candidates of the read under way until it has read their control groups. */
  private reading: CgroupCandidates = new Map();
  /** How many reads have begun, and how many had begun when each hold drained. */
  private reads = 0;
  private drainedAt = new Map<string, number>();
  private keptTold = new Set<string>();
  /** The process tables the line has read, and the newest one a finished read followed. */
  private tables = 0;
  private tableRead = 0;
  /** The newest table's exited programs, with how many processes each left. */
  private exitsAt: { seq: number; exits: Map<string, number> } | undefined;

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

  /** Whether a read under way or waiting, or one a restart owes, may still find a control group of the hold's own. */
  discovering(held: Held): boolean {
    return !!held.finding?.length || this.unread(held.id).length > 0;
  }

  /** The hold's processes whose control group no read has told yet. */
  unread(id: string): number[] {
    return [
      ...new Set([...(this.reading.get(id) ?? []), ...(this.next?.candidates.get(id) ?? [])]),
    ];
  }

  /** The hold's group has ended: only a read begun from now on may release it. */
  drained(id: string): void {
    this.drainedAt.set(id, this.reads);
  }

  /** Numbers the next process table, whose exits and candidates the line then gives. */
  table(): number {
    return ++this.tables;
  }

  /** The table's exited programs, which its read tells for a hold that can follow a control group. */
  exits(seq: number, exits: Map<string, number>): void {
    this.exitsAt = { seq, exits };
  }

  /**
   * Whether a hold's program exit may drop its reservation: a hold that can
   * follow a control group of its own waits for the newest table's read to
   * finish and find each empty, since an older read cannot tell what this
   * table's processes moved into.
   */
  exitTold(held: Held): boolean {
    return (
      (held.home === undefined || !this.on || this.tableRead >= this.tables) &&
      !this.unemptied(held).length
    );
  }

  /**
   * Starts a read of the followed control groups, and of the control group of
   * each candidate process, after the one under way. One read waits at most and
   * takes every waiting table's candidates, so a slow file system never piles
   * reads up behind the readings and no candidate is dropped.
   */
  refresh(table?: { seq: number; candidates: CgroupCandidates }): void {
    if (!this.on || this.host.idle()) return;
    const waiting = this.next;
    const candidates: CgroupCandidates = waiting?.candidates ?? new Map();
    for (const [id, pids] of table?.candidates ?? [])
      for (const pid of pids) candidates.set(id, (candidates.get(id) ?? new Set()).add(pid));
    const seq = table?.seq ?? waiting?.seq;
    this.next = { ...(seq === undefined ? {} : { seq }), candidates };
    if (waiting) return;
    this.chain = this.chain.then(async () => {
      const next = this.next ?? { candidates: new Map() };
      this.next = undefined;
      // A restart's owed processes are read again with the table's.
      for (const held of this.host.held())
        for (const pid of held.drain ? (held.finding ?? []) : [])
          next.candidates.set(held.id, (next.candidates.get(held.id) ?? new Set()).add(pid));
      this.reading = next.candidates;
      try {
        await this.read(next);
      } catch (error) {
        this.host.fail(error);
      } finally {
        this.reading = new Map();
      }
    });
  }

  /** Resolves once every read started so far has ended. */
  settled(): Promise<void> {
    return this.chain;
  }

  /**
   * Reads the control group of each of the hold's processes now, outside the
   * queue, and records each of the run's own: a cancel reads them before its
   * signal, since a process it ends takes its `/proc` entry with it.
   */
  async discover(id: string, pids: number[]): Promise<void> {
    const cgroups = this.host.cgroups;
    if (!cgroups || !pids.length) return;
    const placed = await readBounded(pids, async (pid) => ({ id, path: await cgroups.of(pid) }));
    if (this.host.idle()) return;
    this.adopt(placed, new Map());
  }

  /**
   * Records each read path that is a control group of its hold's own, and takes
   * the processes a read answered out of a draining hold's owed list; saved at
   * once, so a restart during the state reads keeps every path found.
   */
  private adopt(placed: { id: string; path: string | undefined }[], read: CgroupCandidates): void {
    const held = this.host.held();
    const own = (id: string, path: string | undefined): path is string => {
      const home = held.find((each) => each.id === id)?.home;
      return path !== undefined && home !== undefined && ownCgroup(path, home);
    };
    const found = new Map<string, string[]>();
    for (const { id, path } of placed)
      if (own(id, path)) found.set(id, [...(found.get(id) ?? []), path]);
    this.host.commit(
      held.map((each): Held => {
        const answered = read.get(each.id);
        if (!found.has(each.id) && !each.finding?.some((pid) => answered?.has(pid))) return each;
        const cgroups = [...(each.cgroups ?? [])];
        for (const path of found.get(each.id) ?? [])
          if (!cgroups.includes(path) && cgroups.length < RUN_CGROUPS_MAX) cgroups.push(path);
        const finding = (each.finding ?? []).filter((pid) => !answered?.has(pid));
        const { cgroups: _cgroups, finding: _finding, ...rest } = each;
        return {
          ...rest,
          ...(cgroups.length ? { cgroups } : {}),
          ...(finding.length ? { finding } : {}),
        };
      }),
    );
  }

  /**
   * Records the control group of each candidate, a living process of a running
   * run's group as the table that named it verified that run, when it is one of
   * the run's own; forgets followed ones that no longer exist; and reads whether
   * each followed one holds a process. A process that leaves the group there, as
   * an engine in a session of its own does, stays in that control group. A
   * draining run leaves only at a read that began after its group ended and
   * finds each control group of its own empty or gone, since an earlier read may
   * predate work moving in; the next run may then start.
   */
  private async read(table: { seq?: number; candidates: CgroupCandidates }): Promise<void> {
    const cgroups = this.host.cgroups;
    if (!cgroups || this.host.idle()) return;
    const read = ++this.reads;
    const candidates = [...table.candidates].flatMap(([id, pids]) =>
      [...pids].map((pid) => ({ id, pid })),
    );
    const placed = await readBounded(candidates, async ({ id, pid }) => ({
      id,
      path: await cgroups.of(pid),
    }));
    if (this.host.idle()) return;
    this.adopt(placed, table.candidates);
    this.reading = new Map();
    const paths = [...new Set(this.host.held().flatMap((held) => held.cgroups ?? []))];
    const states = new Map(
      await readBounded(paths, async (path) => [path, await cgroups.state(path)] as const),
    );
    if (this.host.idle()) return;
    this.states = states;
    if (table.seq !== undefined) this.tableRead = Math.max(this.tableRead, table.seq);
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
    const done = this.host
      .held()
      .filter((held) => after(held) && !held.finding?.length && !this.unemptied(held).length);
    for (const held of this.host.held())
      if (after(held) && !done.includes(held) && !this.keptTold.has(held.id)) {
        this.keptTold.add(held.id);
        this.host.kept(held, this.unemptied(held));
      }
    if (done.length) {
      this.host.commit(this.host.held().filter((held) => !done.includes(held)));
      for (const held of done) {
        this.drainedAt.delete(held.id);
        this.keptTold.delete(held.id);
      }
    }
    const exits = this.exitsAt;
    if (!exits || table.seq !== exits.seq) {
      this.host.answered(done.length > 0, false);
      return;
    }
    const exited = this.host.exited();
    const before = JSON.stringify([...exited]);
    for (const held of this.host.held()) {
      if (held.home === undefined) continue;
      const left = exits.exits.get(held.id);
      if (left !== undefined && !held.drain && !this.unemptied(held).length)
        exited.set(held.id, left);
      else exited.delete(held.id);
    }
    this.host.answered(done.length > 0 || exited.size > 0, JSON.stringify([...exited]) !== before);
  }
}
