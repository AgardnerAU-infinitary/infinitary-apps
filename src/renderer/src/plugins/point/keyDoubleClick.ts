import { shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";

/** Long enough for the second click of a double-click, short enough that one click still opens the task. */
export const DOUBLE_CLICK_MS = 350;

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

/**
 * The same for a key in a card's or record's frame, whose message says neither
 * click nor Enter (the bridge's message is pinned): this window's main process
 * says which came last and how many clicks the press made. A press that was not
 * the newest, a key after it, or no press at all opens at once; a single click
 * waits and opens unless a press of two or more clicks came in the meantime.
 */
export async function openFrameKeyUnlessDoubled(
  still: () => boolean,
  open: () => void,
): Promise<void> {
  if (!useShellStore.getState().copyOnSelect) {
    if (still()) open();
    return;
  }
  const view = viewToken();
  const first = await window.infinitary.app.copyInput();
  if (!first.press || first.key) {
    if (viewToken() === view && still()) open();
    return;
  }
  if (first.press.clicks >= 2) return;
  await new Promise((done) => setTimeout(done, DOUBLE_CLICK_MS));
  const later = await window.infinitary.app.copyInput();
  const doubled =
    later.press !== null && later.press.id !== first.press.id && later.press.clicks >= 2;
  if (!doubled && viewToken() === view && still()) open();
}
