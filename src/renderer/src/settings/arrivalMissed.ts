import type { ARRIVAL_STORE_FIELDS } from "@shared/settingsWindow";
import { create } from "zustand";
import { useShellStore } from "../app/store";

type Field = (typeof ARRIVAL_STORE_FIELDS)[number];

// Module state on purpose: a language change remounts the tabs, and work that began before it
// still has to land on the delivery it began under, and on no other.
let current = 0;
const expiries = new Map<number, number>();
const retired = new Set<number>();
const missed = new Set<Field>();
const claims = new Map<Field, ArrivalWork>();
const acknowledged = new Map<Field, unknown>();

/**
 * Counts the arrivals this page has taken up. A tab that acts on a one-shot field depends on it
 * as well as on the field's value, so a second arrival naming the same place (same site, same
 * host) runs its work again, even when it replaced the first in one commit.
 */
export const useArrivalSerial = create<{ serial: number }>(() => ({ serial: 0 }));
let inPlace = 0;

/**
 * Which delivery the page is drawing now: the one an arrival's work and result belong to. An
 * arrival with no host delivery (one drawn in the main window) is a delivery of its own too, so
 * its work cannot be taken for a neighbour's.
 */
export function beginDelivery(delivery: number | undefined, expiresAt: number | undefined): void {
  inPlace += 1;
  // The request that was being drawn is replaced, whoever replaces it: a host delivery, a local
  // command or a control of the Settings page itself.
  if (current > 0 && current !== delivery) retired.add(current);
  current = delivery ?? -inPlace;
  useArrivalSerial.setState((state) => ({ serial: state.serial + 1 }));
  missed.clear();
  acknowledged.clear();
  if (delivery !== undefined && expiresAt !== undefined) expiries.set(delivery, expiresAt);
}

/** A delivery the page will not carry out any further: replaced, cancelled by the host or out of time. */
export function retireDelivery(delivery: number | undefined): void {
  if (delivery !== undefined) retired.add(delivery);
}

/**
 * Whether work a delivery owns may not start or report any more: the host gave up on it, a newer
 * place replaced it or its deadline passed, which the host stamped on it.
 */
export function deliveryRetired(delivery: number | undefined): boolean {
  if (delivery === undefined) return false;
  if (retired.has(delivery)) return true;
  const expiresAt = expiries.get(delivery);
  return expiresAt !== undefined && Date.now() >= expiresAt;
}

/** The delivery the page is drawing now (negative for one drawn in place). */
export function currentDelivery(): number {
  return current;
}

/** Whether the delivery being drawn may still start work: not past its deadline, cancelled or replaced. */
export function liveArrival(): boolean {
  return !deliveryRetired(current);
}

/**
 * The one-shot fields a tab took up and could not carry out (a row or section the list does not
 * hold). A tab that clears its field has not drawn the place: it says so here, so the window's
 * receipt for that arrival reads `stalled` rather than `drawn` (`drawArrival`).
 */
export function arrivalMissed(field: Field): void {
  if (!deliveryRetired(current)) missed.add(field);
}

/** Whether a field the arrival set was missed since it began; each arrival starts with none (`beginDelivery`). */
export function wasMissed(field: Field): boolean {
  return missed.has(field);
}

/**
 * The work a one-shot field names, owned by the delivery that set it. Every start, result, field
 * clear and screen update of that work asks it first, so an older delivery (even one naming the
 * same site or host), a retired one or one past its deadline changes nothing a newer one shows.
 */
export interface ArrivalWork {
  readonly delivery: number;
  /** Whether this delivery is still the one being drawn and has not been retired. */
  live(): boolean;
  /** Whether this work still holds the field's claim, which a newer delivery's work takes over. */
  owns(): boolean;
  /** The work is over: the claim goes back, and a live delivery's field is cleared and its miss marked. */
  finish(failed: boolean): void;
}

/**
 * Takes the work a field names for the delivery being drawn. Null where this delivery already
 * holds it (a remounted tab sees the field still set) or where the delivery is retired.
 */
export function beginArrivalWork(field: Field, value: unknown): ArrivalWork | null {
  const delivery = current;
  if (deliveryRetired(delivery)) return null;
  const held = claims.get(field);
  if (held && held.delivery === delivery) return null;
  const work: ArrivalWork = {
    delivery,
    live: () => current === delivery && !deliveryRetired(delivery),
    owns: () => claims.get(field) === work,
    finish(failed) {
      if (claims.get(field) === work) claims.delete(field);
      if (!work.live()) return;
      if (useShellStore.getState()[field] === value) useShellStore.setState({ [field]: null });
      if (failed) missed.add(field);
    },
  };
  claims.set(field, work);
  return work;
}

/**
 * A one-shot request the page has drawn as a visible wait (an account sign-in kept for a computer
 * that is away): it counts as the arrival's result, and it stays in the store, owned by whoever
 * keeps it, until it starts, is cancelled or a newer arrival replaces it, whatever the delivery's
 * deadline.
 */
export function acknowledgeArrival(field: Field, value: unknown): void {
  if (liveArrival() && useShellStore.getState()[field] === value) acknowledged.set(field, value);
}

/** Whether the request a field holds is a drawn wait (`acknowledgeArrival`). */
export function arrivalAcknowledged(field: Field, value?: unknown): boolean {
  return acknowledged.has(field) && (value === undefined || acknowledged.get(field) === value);
}
