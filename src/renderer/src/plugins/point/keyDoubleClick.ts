import { shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";

/** Long enough for the second click of a double-click, short enough that one click still opens the task. */
export const DOUBLE_CLICK_MS = 350;

const numbers = new WeakMap<object, number>();
let counted = 0;

/** A name for one link element or frame, so two clicks count as a double-click only on the same one. */
export function linkNumber(link: object): number {
  let n = numbers.get(link);
  if (n === undefined) {
    counted += 1;
    n = counted;
    numbers.set(link, n);
  }
  return n;
}

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Opens the task a key names. With Copy on select on, a click waits for a
 * second one: a double-click copies the key (docs/copy-on-select.md), so it
 * opens nothing, and the copy finds the key still under the pointer. A key
 * pressed from the keyboard, and any click with the setting off, opens at once.
 */
export function openKeyUnlessDoubled(identity: string, byClick: boolean, open: () => void): void {
  if (!byClick || !useShellStore.getState().copyOnSelect) {
    open();
    return;
  }
  const pending = waiting.get(identity);
  if (pending !== undefined) {
    clearTimeout(pending);
    waiting.delete(identity);
    return;
  }
  // The click belongs to the card or record in front when it was made: a task is opened from it only if it still is.
  const view = shownEntry(useShellStore.getState())?.id ?? null;
  waiting.set(
    identity,
    setTimeout(() => {
      waiting.delete(identity);
      if ((shownEntry(useShellStore.getState())?.id ?? null) === view) open();
    }, DOUBLE_CLICK_MS),
  );
}
