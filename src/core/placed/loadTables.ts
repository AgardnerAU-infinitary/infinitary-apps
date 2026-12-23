import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import type { CgroupFollow } from "./loadCgroupFollow";
import type { Held } from "./loadRunCalls";

export type LoadTablesHost = {
  now: () => number;
  held: () => Held[];
  follow: CgroupFollow;
};

/**
 * When the line's process tables began and arrived, so a run whose group
 * ended waits for a table that can tell what its work left in a control group
 * of its own (docs/heavy-runs.md, "A control group of the run's own").
 */
export class LoadTables {
  /** Waiting for the next readable process table (`told`), and when the newest one began. */
  private readonly waiters: (() => void)[] = [];
  private began = -Infinity;
  /**
   * When a check of each running hold's group number first found it gone
   * (`pending`). Kept while the hold stays, even once the number answers
   * again: only another group can have taken it, so a table begun since never
   * lists the hold's run (`RunMembers.lives`).
   */
  readonly goneAt = new Map<string, number>();
  /** When the sampler's process pass under way began, until it returns (`passEnded`). */
  private passFrom: number | undefined;

  constructor(private readonly host: LoadTablesHost) {}

  /** The sampler begins a process pass (`LoadLine.passed`). */
  passing(): void {
    this.passFrom = this.host.now();
  }

  passEnded(): void {
    this.passFrom = undefined;
  }

  /** A table arrived, readable when it says when it began; either way, whoever waits looks again. */
  arrived(began?: number): void {
    if (began !== undefined) this.began = Math.max(this.began, began);
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  /**
   * Resolves once the sampler's process pass under way has returned, at most
   * `RESOURCE_MAX_AGE_MS` after it began, by which it has returned or been
   * given up (`RESOURCE_READ_TIMEOUT_MS`): at once with none under way, or for
   * a run that follows no control group of its own (`pending`).
   */
  async passReturned(held: Held): Promise<void> {
    const from = this.passFrom;
    if (from === undefined || !this.host.follow.on || held.state !== "running" || !held.home)
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due = false;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(
        () => {
          due = true;
          resolve();
        },
        Math.max(0, from + RESOURCE_MAX_AGE_MS - this.host.now()),
      );
    });
    while (!due && this.passFrom === from)
      await Promise.race([new Promise<void>((resolve) => this.waiters.push(resolve)), deadline]);
    clearTimeout(timer);
  }

  /**
   * Whether a run whose group's number a check found gone waits for a process
   * table to tell its end: on Linux a table begun before the group ended may
   * show its work's first control group (`CgroupFollow.adopt`). It waits until
   * a readable table begun after that check arrives, or for
   * `RESOURCE_MAX_AGE_MS`, by which a sampler's table begun earlier has
   * arrived or been given up (`RESOURCE_READ_TIMEOUT_MS`). The sampler reads
   * one table at a time, so the later one arrives after any earlier one.
   */
  pending(held: Held): boolean {
    if (!this.host.follow.on || held.state !== "running" || held.drain || held.home === undefined)
      return false;
    const now = this.host.now();
    const since = this.goneAt.get(held.id) ?? now;
    this.goneAt.set(held.id, since);
    return this.began <= since && now - since < RESOURCE_MAX_AGE_MS;
  }

  /** Resolves once no table is pending for the run (`pending`), at most `RESOURCE_MAX_AGE_MS` after its group was found gone. */
  async told(held: Held): Promise<void> {
    if (!this.pending(held)) return;
    const since = this.goneAt.get(held.id) ?? this.host.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due = false;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(
        () => {
          due = true;
          resolve();
        },
        Math.max(0, since + RESOURCE_MAX_AGE_MS - this.host.now()),
      );
    });
    let current: Held | undefined = held;
    while (!due && current && this.pending(current)) {
      await Promise.race([new Promise<void>((resolve) => this.waiters.push(resolve)), deadline]);
      current = this.host.held().find((each) => each.id === held.id);
    }
    clearTimeout(timer);
  }
}
