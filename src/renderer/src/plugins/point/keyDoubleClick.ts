import { shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";

/** Long enough for the second click of a double-click, short enough that one click still opens the task. */
export const DOUBLE_CLICK_MS = 500;

/** The view a click was made in: the application view and the card or record shown in it. */
export function viewToken(): string {
  const state = useShellStore.getState();
  return `${state.view}|${shownEntry(state)?.id ?? ""}`;
}

const waiting = new Map<object, ReturnType<typeof setTimeout>>();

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
    clearTimeout(pending);
    waiting.delete(link);
  }
  if (clicks >= 2) return;
  const view = viewToken();
  waiting.set(
    link,
    setTimeout(() => {
      waiting.delete(link);
      if (viewToken() === view && still()) open();
    }, DOUBLE_CLICK_MS),
  );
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
export async function openFrameKeyUnlessDoubled(
  over: { left: number; top: number; right: number; bottom: number } | undefined,
  still: () => boolean,
  open: () => void,
): Promise<void> {
  if (!useShellStore.getState().copyOnSelect) {
    if (still()) open();
    return;
  }
  const view = viewToken();
  const { events } = await window.infinitary.app.copyInput();
  // With the key's last resting place known, only a press on it is this link's: a press on another link is not.
  const onKey = (event: { x: number; y: number }) =>
    !over ||
    (event.x >= over.left &&
      event.x <= over.right &&
      event.y >= over.top &&
      event.y <= over.bottom);
  const press = [...events].reverse().find((event) => event.clicks !== null && onKey(event));
  if (!press || events.some((event) => event.clicks === null && event.n > press.n)) {
    if (viewToken() === view && still()) open();
    return;
  }
  if ((press.clicks ?? 1) >= 2) return;
  await new Promise((done) => setTimeout(done, DOUBLE_CLICK_MS));
  const later = (await window.infinitary.app.copyInput()).events;
  const doubled = later.some(
    (event) =>
      event.n > press.n &&
      (event.clicks ?? 0) >= 2 &&
      onKey(event) &&
      Math.hypot(event.x - press.x, event.y - press.y) <= SAME_SPOT_PX,
  );
  if (!doubled && viewToken() === view && still()) open();
}
