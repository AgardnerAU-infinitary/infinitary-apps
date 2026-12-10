import { readerSheetAccount } from "@shared/allowanceReader";
import {
  ARRIVAL_STORE_FIELDS,
  type PlaceReceipt,
  type SettingsArrival,
} from "@shared/settingsWindow";
import { type ShellState, useShellStore } from "../app/store";
import {
  arrivalAcknowledged,
  currentDelivery,
  deliveryRetired,
  retireDelivery,
  wasMissed,
} from "./arrivalMissed";
import { applyArrival } from "./settingsArrival";

/** How long a place may take to come up before the page says it never did. */
const STALL_MS = 8_000;

// Module state on purpose: a language change remounts the window's page tree, which must neither
// replay an arrival it already drew nor lose the answer one is waiting on.
const drawn = new Set<number>();
let waiting: { delivery: number; arrival: SettingsArrival } | undefined;

/**
 * Whether the page now shows the place an arrival named and has run its work: its section is up,
 * the row it names is there, and every one-shot field it set has been taken up by the tab that owns
 * it (a Devices row waits for its list, an Integrations sign-in for its reads).
 */
function placeIsUp(arrival: SettingsArrival, state: ShellState): boolean {
  for (const field of ARRIVAL_STORE_FIELDS) {
    if (arrival[field] !== undefined && state[field] != null && !arrivalAcknowledged(field))
      return false;
  }
  if (
    arrival.settingsSection &&
    document.querySelector(`[data-settings-section="${CSS.escape(arrival.settingsSection)}"]`) ===
      null
  )
    return false;
  // An account's reader sheet is up only once its sheet is drawn, which a row without a reader never does.
  const sheet = readerSheetAccount(arrival.settingsItem?.item);
  if (
    sheet !== undefined &&
    document.querySelector(`[data-reader-sheet="${CSS.escape(sheet)}"]`) === null
  )
    return false;
  return !arrival.focus || document.querySelector(arrival.focus.place) !== null;
}

/**
 * Takes back the one-shot work of an arrival that will not be drawn (replaced, or a place that
 * never came up), so a list that resolves later cannot act on it: each field it set that still
 * holds the value it set is cleared.
 */
function retire(arrival: SettingsArrival): void {
  retireDelivery(arrival.delivery);
  const cleared: Partial<ShellState> = {};
  const state = useShellStore.getState();
  for (const field of ARRIVAL_STORE_FIELDS) {
    if (
      arrival[field] !== undefined &&
      state[field] === arrival[field] &&
      !arrivalAcknowledged(field, arrival[field])
    )
      Object.assign(cleared, { [field]: null });
  }
  useShellStore.setState(cleared);
}

/** The host gave up on a delivery: whatever of it the page has not started is dropped, unanswered. */
export function cancelArrival(delivery: number): void {
  drawn.add(delivery);
  retireDelivery(delivery);
  if (waiting?.delivery !== delivery) return;
  retire(waiting.arrival);
  waiting = undefined;
}

/**
 * The page started over (a language change) while a place was still coming up: its screen is on
 * its default tab again, so the section is asked for once more. The row's work is not, for a tab
 * that has begun it holds it in the store or has done it. The host's slot is not read for this:
 * a warm delivery emptied it long before.
 */
export function resumeArrival(set: Parameters<typeof applyArrival>[1]): void {
  const section = waiting?.arrival.settingsSection;
  if (section && !deliveryRetired(waiting?.delivery) && currentDelivery() === waiting?.delivery)
    set({ settingsSection: section });
}

/**
 * Draws an arrival the host delivered and answers for it once its place is up (`placeIsUp`): a
 * newer arrival drawn first makes this one `replaced`, and a place that never comes up is `stalled`,
 * so an open reports only what the person can see.
 */
export function drawArrival(
  arrival: SettingsArrival,
  set: Parameters<typeof applyArrival>[1],
  answer: (delivery: number, how: PlaceReceipt) => void,
): void {
  const { delivery } = arrival;
  // An arrival already drawn (the page started over and read it again) is not drawn twice.
  if (delivery !== undefined && drawn.has(delivery)) return;
  // The host stamped when it stops waiting for this arrival. A page that was too busy to read it
  // before then must not start the work for a caller that has already been refused.
  if (arrival.expiresAt !== undefined && Date.now() >= arrival.expiresAt) {
    if (delivery !== undefined) drawn.add(delivery);
    retireDelivery(delivery);
    return;
  }
  if (waiting !== undefined) {
    retire(waiting.arrival);
    answer(waiting.delivery, "replaced");
  }
  waiting = undefined;
  applyArrival(arrival, set);
  if (delivery === undefined) return;
  drawn.add(delivery);
  waiting = { delivery, arrival };
  const started = performance.now();
  // At the deadline the host has already answered: what this arrival left in the store, for a tab
  // that has not got to it yet, is taken back, so no delayed effect or remount starts it.
  const deadline =
    arrival.expiresAt === undefined
      ? undefined
      : setTimeout(
          () => {
            if (waiting?.delivery !== delivery) return;
            waiting = undefined;
            retireDelivery(delivery);
            retire(arrival);
          },
          Math.max(0, arrival.expiresAt - Date.now()),
        );
  const check = () => {
    if (waiting?.delivery !== delivery) {
      clearTimeout(deadline);
      return;
    }
    // Past its deadline the host has answered: nothing more is reported, and the deadline's own
    // cleanup, which may not have run yet, is not waited for.
    if (deliveryRetired(delivery)) {
      waiting = undefined;
      clearTimeout(deadline);
      retire(arrival);
      // A local command or the page's own control took over the place: the open is told so.
      if (currentDelivery() !== delivery) answer(delivery, "replaced");
      return;
    }
    // A field a tab cleared without doing its work is no place drawn, and ends the wait at once.
    const missed = ARRIVAL_STORE_FIELDS.some(
      (field) => arrival[field] !== undefined && wasMissed(field),
    );
    const up = !missed && placeIsUp(arrival, useShellStore.getState());
    if (up || missed || performance.now() - started > STALL_MS) {
      waiting = undefined;
      clearTimeout(deadline);
      if (!up) retire(arrival);
      answer(delivery, up ? "drawn" : "stalled");
      return;
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}
