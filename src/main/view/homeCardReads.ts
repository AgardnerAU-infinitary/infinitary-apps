import { CARD_NOTE_PLACES } from "@core/connection/cardCompatibility";
import { contractChange, listsChange } from "@core/connection/contractChanges";
import { isNavigation } from "@core/orchestrator/cardOpenEffect";
import { CARD_DRAFTS } from "@shared/cardDrafts";
import { homeTakesChoiceAttachments } from "@shared/choiceCarried";
import { hasSince16, readsSeenUpdate } from "@shared/contractFeatures";
import type { ThisMac } from "@shared/devices";
import { CREWMATE_TAB_FILES } from "./crewmateTabFiles";

const CARD_DRAFTS_CHANGE = contractChange(CARD_DRAFTS);
/** A Settings button pressed apart from its answer (`card-settings-press-apart.md`). */
export const SETTINGS_PRESS_CHANGE = contractChange("card-settings-press-apart");

/**
 * Whether a card press is the chrome's Settings navigation that the home it goes to would read as
 * an answer: it lists no `card-settings-press-apart` change. A body's reply holding the same field
 * is an ordinary answer on every home, so only the chrome's press (`source`) is judged. `known`
 * says the home's welcome has been read; before one, only a paired window refuses.
 */
export function settingsPressUnsupported(
  rawArgs: readonly unknown[],
  homeChanges: readonly string[] | null,
  options: { requireWelcome: boolean },
): boolean {
  if (rawArgs[2] !== "chrome" || !isNavigation(rawArgs[3])) return false;
  if (homeChanges === null && !options.requireWelcome) return false;
  return !listsChange(homeChanges, SETTINGS_PRESS_CHANGE);
}

/** What a view's cards ask of the first mate there, as `ThisMac` carries it (docs/view.md, "What the cards there read"). */
export type HomeCardReads = Pick<
  Extract<ThisMac, { role: "view" }>,
  | "cardAnnotations"
  | "notePlaces"
  | "choiceAttachments"
  | "crewmateFiles"
  | "seenUpdates"
  | "cardDrafts"
  | "settingsPress"
>;

/**
 * The card requests the first mate there takes, read from its latest welcome:
 * a home that comes back may be another version, so these are read again from
 * each welcome and a window asks its home nothing to learn them. Before any
 * welcome the home takes none of them.
 */
export function homeCardReads(
  version: string | null,
  changes: readonly string[] | null,
): HomeCardReads {
  return {
    ...(hasSince16(version, changes, "card-annotations") ? { cardAnnotations: true } : {}),
    ...(listsChange(changes, CARD_NOTE_PLACES) ? { notePlaces: true } : {}),
    ...(homeTakesChoiceAttachments(true, changes) ? { choiceAttachments: true } : {}),
    ...(listsChange(changes, CREWMATE_TAB_FILES) ? { crewmateFiles: true } : {}),
    ...(readsSeenUpdate(version ?? undefined, changes ?? undefined) ? { seenUpdates: true } : {}),
    ...(listsChange(changes, CARD_DRAFTS_CHANGE) ? { cardDrafts: true } : {}),
    ...(listsChange(changes, SETTINGS_PRESS_CHANGE) ? { settingsPress: true } : {}),
  };
}
