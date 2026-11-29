import { shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";

/** What a click waits for the second of a double-click until this computer says how long its own setting allows. */
export const DOUBLE_CLICK_MS = 500;
/** Added to the system's double-click time: the second press reaches the window a moment after the system times it. */
const LAG_MS = 100;

let systemMs: number | undefined;
const waitFor = (ms: number | undefined) => (ms && ms > 0 ? ms + LAG_MS : DOUBLE_CLICK_MS);

/** Learns this computer's double-click time from its window, for the next click a drawn link waits on. */
function learnDoubleClick(): Promise<void> {
  return (
    window.infinitary?.app
      ?.copyInput(null)
      .then((facts) => {
        if (facts?.doubleClickMs > 0) systemMs = facts.doubleClickMs;
      })
      .catch(() => {}) ?? Promise.resolve()
  );
}
if (typeof window !== "undefined") void learnDoubleClick();

/** The view a click was made in: the application view and the card or record shown in it. */
export function viewToken(): string {
  const state = useShellStore.getState();
  return `${state.view}|${shownEntry(state)?.id ?? ""}`;
}

const waiting = new Map<object, { cancel: () => void }>();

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
  const pending = waiting.get(link);
  if (pending !== undefined) {
    pending.cancel();
    waiting.delete(link);
  }
  if (clicks >= 2) return;
  const view = viewToken();
  // The wait starts once this computer has said its own double-click time, so a first click never uses a stale one.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const entry = {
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

/** Presses of one native double-click land within a few pixels of each other. */
const SAME_SPOT_PX = 6;

/**
 * The same for a key in a card's or record's frame, whose message says neither
 * click nor Enter (the bridge's message is pinned): this window's main process
 * says which presses and keys came last, and the key's resting place says which of them were on this link. A key after the newest press, or no
 * press at all, opens at once. A single click waits, and opens unless a press
 * of two or more clicks landed on the same spot in the meantime, whatever
 * other presses came between; a press of two clicks was itself the second click.
 */
type Box = { left: number; top: number; right: number; bottom: number };

export async function openFrameKeyUnlessDoubled(
  over: Box | Box[] | undefined,
  still: () => boolean,
  open: () => void,
  key?: string,
): Promise<void> {
  if (!useShellStore.getState().copyOnSelect) {
    if (still()) open();
    return;
  }
  const view = viewToken();
  const { events, doubleClickMs } = await window.infinitary.app.copyInput(null);
  if (doubleClickMs > 0) systemMs = doubleClickMs;
  // With the key's last resting place known, only a press on it is this link's: a press on another link is not.
  // A press inside a card's frame is told in the frame's own coordinates, so the place comes in both: the
  // window's and the frame's.
  const places = over === undefined ? [] : [over].flat();
  const onKey = (event: { x: number; y: number }) =>
    places.length === 0 ||
    places.some(
      (place) =>
        event.x >= place.left &&
        event.x <= place.right &&
        event.y >= place.top &&
        event.y <= place.bottom,
    );
  const press = [...events].reverse().find((event) => event.clicks !== null && onKey(event));
  if (!press || events.some((event) => event.clicks === null && event.n > press.n)) {
    if (viewToken() === view && still()) open();
    return;
  }
  if ((press.clicks ?? 1) >= 2) return;
  // The link under this press is marked in its own document now; only that element, still there, opens it.
  if (key) {
    const marked = await window.infinitary.app.copyInput({ key, at: { x: press.x, y: press.y } });
    if (marked.linkPresent !== true) return;
  }
  await new Promise((done) => setTimeout(done, waitFor(doubleClickMs)));
  const after = await window.infinitary.app.copyInput(key ? { key } : null);
  const doubled = after.events.some(
    (event) =>
      event.n > press.n &&
      (event.clicks ?? 0) >= 2 &&
      onKey(event) &&
      Math.hypot(event.x - press.x, event.y - press.y) <= SAME_SPOT_PX,
  );
  // A link the card took away while the click waited opens nothing, and so does a document that cannot say it is still there.
  if (!doubled && (!key || after.linkPresent === true) && viewToken() === view && still()) open();
}
