import type { ARRIVAL_STORE_FIELDS } from "@shared/settingsWindow";

type Field = (typeof ARRIVAL_STORE_FIELDS)[number];

/**
 * The one-shot fields a tab took up and could not carry out (a row or section the list does not
 * hold). A tab that clears its field has not drawn the place: it says so here, so the window's
 * receipt for that arrival reads `stalled` rather than `drawn` (`drawArrival`).
 */
const missed = new Set<Field>();
// Module state on purpose, like the receipt's: a language change remounts the tabs, and a
// completion that started before it still has to land on the delivery it began under.
let generation = 0;
const claims = new Map<Field, unknown>();

/**
 * Which arrival is current. A tab asks for it when it starts work and gives it back with the
 * result, so work that outlives its arrival (replaced by a newer one) cannot mark the newer one.
 */
export function arrivalGeneration(): number {
  return generation;
}

export function arrivalMissed(field: Field, began: number = generation): void {
  if (began === generation) missed.add(field);
}

/** Whether a field the arrival set was missed since it began; each arrival starts with none (`forgetMissed`). */
export function wasMissed(field: Field): boolean {
  return missed.has(field);
}

export function forgetMissed(): void {
  missed.clear();
  generation += 1;
}

/**
 * Takes the work a one-shot field names, once: false while the same value is already being carried
 * out (a remounted tab sees the field still set). A different value takes the claim over, so each
 * delivery's work runs and only its own completion releases it (`releaseArrival`).
 */
export function claimArrival(field: Field, value: unknown): boolean {
  if (claims.has(field) && claims.get(field) === value) return false;
  claims.set(field, value);
  return true;
}

export function releaseArrival(field: Field, value: unknown): void {
  if (claims.get(field) === value) claims.delete(field);
}

const retired = new Set<number>();

/** A delivery the page will not carry out any further: replaced, cancelled by the host or out of time. */
export function retireDelivery(delivery: number | undefined): void {
  if (delivery !== undefined) retired.add(delivery);
}

/** Whether work an arrival deferred (a focus once its place draws) may still run. */
export function deliveryRetired(delivery: number | undefined): boolean {
  return delivery !== undefined && retired.has(delivery);
}
