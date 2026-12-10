import {
  ARRIVAL_STORE_FIELDS,
  type PlaceReceipt,
  type SettingsArrival,
} from "@shared/settingsWindow";
import { type ShellState, useShellStore } from "../app/store";
import { applyArrival } from "./settingsArrival";

/** How long a place may take to come up before the page says it never did. */
const STALL_MS = 8_000;

// Module state on purpose: a language change remounts the window's page tree, which must neither
// replay an arrival it already drew nor lose the answer one is waiting on.
const drawn = new Set<number>();
let waiting: number | undefined;

/**
 * Whether the page now shows the place an arrival named and has run its work: its section is up,
 * the row it names is there, and every one-shot field it set has been taken up by the tab that owns
 * it (a Devices row waits for its list, an Integrations sign-in for its reads).
 */
function placeIsUp(arrival: SettingsArrival, state: ShellState): boolean {
  for (const field of ARRIVAL_STORE_FIELDS) {
    if (arrival[field] !== undefined && state[field] != null) return false;
  }
  if (
    arrival.settingsSection &&
    document.querySelector(`[data-settings-section="${CSS.escape(arrival.settingsSection)}"]`) ===
      null
  )
    return false;
  return !arrival.focus || document.querySelector(arrival.focus.place) !== null;
}

/**
 * Draws an arrival the host delivered and answers for it once its place is up (`placeIsUp`): a
 * newer arrival drawn first makes this one `replaced`, and a place that never comes up is `stalled`,
 * so an open reports only what the person can see. An arrival already drawn (the page started over
 * and read it again) is not drawn twice.
 */
export function drawArrival(
  arrival: SettingsArrival,
  set: Parameters<typeof applyArrival>[1],
  answer: (delivery: number, how: PlaceReceipt) => void,
): void {
  const { delivery } = arrival;
  if (delivery !== undefined && drawn.has(delivery)) return;
  if (waiting !== undefined) answer(waiting, "replaced");
  waiting = undefined;
  applyArrival(arrival, set);
  if (delivery === undefined) return;
  drawn.add(delivery);
  waiting = delivery;
  const started = performance.now();
  const check = () => {
    if (waiting !== delivery) return;
    const up = placeIsUp(arrival, useShellStore.getState());
    if (up || performance.now() - started > STALL_MS) {
      waiting = undefined;
      answer(delivery, up ? "drawn" : "stalled");
      return;
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}
