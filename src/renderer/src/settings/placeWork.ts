/**
 * Row work a place leaves waiting (a landing for a row still to draw, the focus a row takes once
 * its control enables, a Secrets page or secret opened once its list is read). A newer arrival at
 * the Settings window takes over the section, so what an older one left waiting stops: a card's
 * section-only press must never focus, mark or open a row an earlier pointing named.
 */
const retirers = new Set<() => void>();

/** Registers waiting row work to stop when a newer arrival takes over; returns the way to unregister it. */
export function onPlaceWorkRetired(stop: () => void): () => void {
  retirers.add(stop);
  return () => retirers.delete(stop);
}

/** A newer arrival takes over: every row work an older one left waiting stops. */
export function retirePlaceWork(): void {
  for (const stop of [...retirers]) stop();
}
