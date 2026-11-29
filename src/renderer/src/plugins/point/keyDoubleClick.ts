import { shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";

/** What a click waits for the second of a double-click until this computer says how long its own setting allows. */
export const DOUBLE_CLICK_MS = 500;
/** Added to the system's double-click time: the second press reaches the window a moment after the system times it. */
const LAG_MS = 100;
const LOOKUP_MS = 2500;

let systemMs: number | undefined;
const waitFor = (ms: number | undefined) => (ms && ms > 0 ? ms + LAG_MS : DOUBLE_CLICK_MS);

/** Learns this computer's double-click time from its window, for the next click a drawn link waits on. */
function learnDoubleClick(): Promise<void> {
  const asked =
    window.infinitary?.app
      ?.copyInput()
      .then((facts) => {
        if (facts?.doubleClickMs > 0) systemMs = facts.doubleClickMs;
      })
      .catch(() => {}) ?? Promise.resolve();
  // A reply that never comes leaves the click on the last time learned, not unopened; the bound is past the 2 s the window itself allows the platform's answer.
  return Promise.race([asked, new Promise<void>((done) => setTimeout(done, LOOKUP_MS))]);
}
if (typeof window !== "undefined") {
  void learnDoubleClick();
  // Every click in the window, a task link's or not, so a link can tell its own native sequence from one an ordinary click broke.
  window.addEventListener("click", () => clicksSeen++, true);
}

/** The view a click was made in: the application view and the card or record shown in it. */
export function viewToken(): string {
  const state = useShellStore.getState();
  return `${state.view}|${shownEntry(state)?.id ?? ""}`;
}

/**
 * The newest counted click: the next one continues its native sequence only when it is on the same link with the next count.
 * `cancel` takes back the wait this click started; `swallowed`: it took a first click back, or continued one that did, and opens nothing.
 */
let clicksSeen = 0;
let last: {
  link: object;
  clicks: number;
  seen: number;
  swallowed: boolean;
  cancel: () => void;
} | null = null;
/** The wait a link's click is under, so a count carried onto a link already waiting adds no second open. */
const waiting = new Map<object, { cancel: () => void }>();

/**
 * Opens the task a key in the window names. With Copy on select on, a click
 * waits for the second of a double-click: a double-click copies the key
 * (docs/copy-on-select.md), so it opens nothing, and the copy finds the key
 * still under the pointer. `clicks` is the click's own count from the browser
 * (`MouseEvent.detail`); only a count of 2 right after this link's own count of 1 is
 * its double-click and takes that one click back, every other click waits and
 * opens on its own; null is a key press, which opens at once, as does any click
 * with the setting off. After the wait the open runs only in the view the click
 * was made in and while `still` holds: the link is still there and the caller may
 * still act.
 */
export function openKeyUnlessDoubled(
  link: object,
  clicks: number | null,
  still: () => boolean,
  open: () => void,
): void {
  if (clicks === null || !useShellStore.getState().copyOnSelect) {
    if (still()) open();
    return;
  }
  const prev = last;
  const mine = { link, clicks, seen: clicksSeen, swallowed: false, cancel: () => {} };
  last = mine;
  // Adjacent: this click's own event is the only one since the last link click's.
  const adjacent = prev !== null && prev.link === link && mine.seen - prev.seen <= 1;
  const continues = adjacent && prev.clicks === clicks - 1;
  // The second click of a sequence takes the first back, and a third keeps that sequence's highlight; neither opens anything.
  if (continues && (prev.swallowed || clicks === 2)) {
    if (!prev.swallowed) prev.cancel();
    mine.swallowed = true;
    return;
  }
  const pending = waiting.get(link);
  // A first click that follows a click on another link, or one an ordinary click came between, starts its own sequence, so an older wait on this link stays independent of it.
  if (pending !== undefined && !(clicks === 1 && !adjacent)) {
    // A first click borrows the older wait without owning it, so a double-click it begins takes back only itself.
    mine.cancel = clicks === 1 ? () => {} : pending.cancel;
    return;
  }
  const view = viewToken();
  // The wait starts once this computer has said its own double-click time, so a first click never uses a stale one.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const entry = {
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
      if (waiting.get(link) === entry) waiting.delete(link);
    },
  };
  mine.cancel = entry.cancel;
  waiting.set(link, entry);
  void learnDoubleClick().then(() => {
    if (cancelled) return;
    timer = setTimeout(() => {
      if (waiting.get(link) === entry) waiting.delete(link);
      if (viewToken() === view && still()) open();
    }, waitFor(systemMs));
  });
}
