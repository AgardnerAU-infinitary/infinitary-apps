export const REMIND_DAYS: number;
export const CLOSE_DAYS: number;
import type { MarkedItem } from "./intake/discord-mark.mjs";
/** An item as GitHub lists it; a Discord issue is known by its body and labels. */
type Waiting = MarkedItem & { user: { login: string }; pull_request?: unknown };
/** The one reminder an item waiting on its author gets. */
export function reminderComment(item: Waiting): string;
/** The note an item gets as it closes. */
export function closeComment(item: Waiting): string;
/** When an item started waiting, from its timeline, as milliseconds; null when the label's addition is not found. */
export function waitingSince(item: Omit<MarkedItem, "user"> & { user?: { id: number; login?: string } }, timeline: readonly unknown[]): number | null;
/** Runs once and returns the items it reminded and closed, those due one that no longer wait on their author, and those GitHub refused. */
export function tick(script: {
  github: unknown;
  context: unknown;
  core: { info(text: string): void; setFailed(why: string): void };
  now?: () => Date;
}): Promise<{ reminded: number[]; closed: number[]; passed: number[]; failed: number[] }>;
