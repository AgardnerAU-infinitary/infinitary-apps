import type { PlaceReceipt, SettingsArrival } from "@shared/settingsWindow";
import { retirePlaceWork } from "./placeWork";
import { landingOf } from "./settingsLanding";

type Landing = { section: string; item: string } | null;

/** How long a section may take to come up before the page says it never did. */
const STALL_MS = 8_000;

// Module state on purpose: a language change remounts the window's page tree, which must neither
// show an arrival again that it already drew nor lose the answer one is waiting on.
const seen = new Set<number>();
const stopped = new Set<number>();
let waiting: { delivery: number; section: string | undefined } | undefined;

/** Whether the page shows the section an arrival named, or Settings at all when it named none. */
function sectionIsUp(section: string | undefined): boolean {
  const selector = section
    ? `[data-settings-section="${CSS.escape(section)}"]`
    : "[data-settings-tabs]";
  return document.querySelector(selector) !== null;
}

/** The host gave up on a delivery: the page shows nothing more of it and answers nothing. */
export function cancelArrival(delivery: number): void {
  seen.add(delivery);
  stopped.add(delivery);
  if (waiting?.delivery === delivery) waiting = undefined;
}

/**
 * The page started over (a language change) while a section was still coming up: its screen is on
 * its default tab again, so the section is asked for once more.
 */
export function resumeArrival(set: (fields: { settingsSection: string }) => void): void {
  if (waiting?.section) set({ settingsSection: waiting.section });
}

/**
 * Shows the section an arrival the host delivered names (true when it did) and answers for it once the page draws it:
 * a newer arrival shown first makes this one `replaced`, and a section that never comes up is
 * `stalled`, so an open reports only what the person can see.
 */
export function drawArrival(
  arrival: SettingsArrival,
  set: (fields: {
    view: "settings";
    settingsSection?: string;
    settingsItem?: Landing;
    settingsLanding?: Landing;
  }) => void,
  answer: (delivery: number, how: PlaceReceipt) => void,
): boolean {
  const { delivery, settingsSection: section } = arrival;
  // An arrival already shown (the page started over and read it again) is not shown twice.
  if (delivery !== undefined && seen.has(delivery)) return false;
  if (delivery !== undefined) seen.add(delivery);
  // The host stamped when it stops waiting for this arrival. A page too busy to read it before then
  // must not move a person who was already refused.
  if (arrival.expiresAt !== undefined && Date.now() >= arrival.expiresAt) {
    if (delivery !== undefined) stopped.add(delivery);
    return false;
  }
  // Row work an earlier arrival left waiting is not this one's.
  retirePlaceWork();
  if (waiting !== undefined) answer(waiting.delivery, "replaced");
  waiting = undefined;
  // A section arrival also clears the row an earlier one named, so it never lands later; a row
  // the shared list names is landed on (the same path Settings drawn in place uses).
  set(
    section
      ? {
          view: "settings",
          settingsSection: section,
          settingsItem: arrival.item ? { section, item: arrival.item } : null,
          ...landingOf(section, arrival.item),
        }
      : { view: "settings", settingsItem: null, settingsLanding: null },
  );
  if (delivery === undefined) return true;
  waiting = { delivery, section };
  const started = performance.now();
  const check = () => {
    if (waiting?.delivery !== delivery || stopped.has(delivery)) return;
    const up = sectionIsUp(section);
    if (up || performance.now() - started > STALL_MS) {
      waiting = undefined;
      answer(delivery, up ? "drawn" : "stalled");
      return;
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
  return true;
}
