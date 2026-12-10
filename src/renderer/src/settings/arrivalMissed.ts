import type { ARRIVAL_STORE_FIELDS } from "@shared/settingsWindow";

/**
 * The one-shot fields a tab took up and could not carry out (a row or section the list does not
 * hold). A tab that clears its field has not drawn the place: it says so here, so the window's
 * receipt for that arrival reads `stalled` rather than `drawn` (`drawArrival`).
 */
const missed = new Set<(typeof ARRIVAL_STORE_FIELDS)[number]>();

export function arrivalMissed(field: (typeof ARRIVAL_STORE_FIELDS)[number]): void {
  missed.add(field);
}

/** Whether a field the arrival set was missed since it began; each arrival starts with none (`forgetMissed`). */
export function wasMissed(field: (typeof ARRIVAL_STORE_FIELDS)[number]): boolean {
  return missed.has(field);
}

export function forgetMissed(): void {
  missed.clear();
}
