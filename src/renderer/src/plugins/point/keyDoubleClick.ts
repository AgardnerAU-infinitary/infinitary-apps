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
if (typeof window !== "undefined") void learnDoubleClick();

/** The view a click was made in: the application view and the card or record shown in it. */
export function viewToken(): string {
  const state = useShellStore.getState();
  return `${state.view}|${shownEntry(state)?.id ?? ""}`;
}

const waiting = new Map<object, { cancel: () => void; first: boolean }>();
/** The links whose native click sequence has begun a double-click: a third click of it continues that sequence and opens nothing. */
const doubled = new WeakSet<object>();

/**
 * Opens the task a key in the window names. With Copy on select on, a click
 * waits for the second of a double-click: a double-click copies the key
 * (docs/copy-on-select.md), so it opens nothing, and the copy finds the key
 * still under the pointer. `clicks` is the click's own count from the browser
 * (`MouseEvent.detail`), so the second click of one native double-click on this
 * link cancels the first and nothing else does; null is a key press, which
 * opens at once, as does any click with the setting off. After the wait the open
 * runs only in the view the click was made in and while `still` holds: the link
 * is still there and the caller may still act.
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
  if (clicks === 1) doubled.delete(link);
  else if (doubled.has(link)) return;
  const pending = waiting.get(link);
  if (pending !== undefined) {
    // Only a count of 2 that follows this link's own first click (count 1) takes it back; a count the browser
    // carried over from another link, or a click counted afresh, leaves the wait to open.
    if (!(pending.first && clicks === 2)) return;
    pending.cancel();
    waiting.delete(link);
    doubled.add(link);
    return;
  }
  const view = viewToken();
  // The wait starts once this computer has said its own double-click time, so a first click never uses a stale one.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const entry = {
    first: clicks === 1,
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
    },
  };
  waiting.set(link, entry);
  void learnDoubleClick().then(() => {
    if (cancelled) return;
    timer = setTimeout(() => {
      if (waiting.get(link) === entry) waiting.delete(link);
      if (viewToken() === view && still()) open();
    }, waitFor(systemMs));
  });
}
