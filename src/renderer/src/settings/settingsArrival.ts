import { readerSheetAccount } from "@shared/allowanceReader";
import type { ShellEffect } from "@shared/cards";
import type { DeviceArrival } from "@shared/deviceArrival";
import { deviceArrival } from "@shared/deviceArrival";
import * as m from "@shared/i18n/messages.generated";
import { integrationSignIn, openedSection } from "@shared/integrations";
import {
  closedByPerson,
  type SettingsArrival,
  type SettingsWindowState,
} from "@shared/settingsWindow";
import { create } from "zustand";
import { type ShellState, useShellStore } from "../app/store";
import { focusWithRing } from "../design/focus";
import { openReaderSheet } from "./AllowanceReaderSheet";
import { arrivalOf } from "./accountArrival";
import { openBudgetSheet } from "./BudgetSheet";
import { retirePlaceWork } from "./placeWork";
import { followSettingsEdits, settingsEditing } from "./settingsEdits";
import { landingOf } from "./settingsLanding";
import { isSettingsWindowPage } from "./settingsWindowPage";
import { askWrapped } from "./wrappedAsk";

/**
 * Where a person lands in Settings when something sends them there
 * (docs/settings-window.md): a card's open effect, named here once, then
 * drawn in place with all its work, or, where Settings opens apart, handed to
 * the Settings window as its section alone (`windowArrival`).
 */

/**
 * A place in Settings drawn on the page that asks: the section, the row and what the section does
 * on arrival (a sign-in started, a reader's sheet, a device's link, a private site, a saved reset,
 * a forge sign-in), as store fields and one-shot sheets.
 */
export interface SettingsPlace {
  settingsSection?: string | null;
  settingsItem?: { section: string; item: string } | null;
  settingsLanding?: { section: string; item: string } | null;
  accountArrival?: { group: string; accountId?: string; providerId?: string } | null;
  pendingUseSavedReset?: string | null;
  pendingUseSavedResets?: string | null;
  pendingForgeSignIn?: string | null;
  pendingDeviceArrival?: DeviceArrival | null;
  pendingPrivateSite?: string | null;
  pendingDeviceForgeSignIn?: { deviceId: string; host: string } | null;
  /** A crewmate's reader opens its sheet filled in for review. */
  readerSheet?: { account: string; draft?: string };
  /** A crewmate's budget sheet opens on this account. */
  budgetSheet?: { account: string };
  /** Usage's Wrapped view, asked before the tab draws; "door" when the top bar's door asked. */
  wrapped?: "elsewhere" | "door";
  /** What takes focus once the section draws `place`, and how (`focusSettingsPlace`). */
  focus?: { place: string; mode: "ring" | "focus" | "click" | "checked" | "section" };
}

/** The store fields a place sets, which a window that hands the place on also clears. */
const PLACE_STORE_FIELDS = [
  "settingsItem",
  "settingsLanding",
  "accountArrival",
  "pendingUseSavedReset",
  "pendingUseSavedResets",
  "pendingForgeSignIn",
  "pendingDeviceArrival",
  "pendingPrivateSite",
  "pendingDeviceForgeSignIn",
] as const satisfies readonly (keyof SettingsPlace & keyof ShellState)[];

/**
 * What the Settings window takes of a place. A card's Settings button hands over the section
 * alone, and Wrapped, which only reads. A command or a pointing (Find a setting, show-settings, a
 * panel's point.openSettings) also hands over the row it names and the control and sheets it asks
 * for; the sign-in and the other work of an arrival stay with Settings drawn in place.
 */
export function windowArrival(place: SettingsPlace, fromCard = false): SettingsArrival {
  const arrival: SettingsArrival = place.settingsSection
    ? { settingsSection: place.settingsSection }
    : {};
  if (place.wrapped) arrival.wrapped = place.wrapped;
  if (fromCard) return arrival;
  if (place.settingsItem && place.settingsItem.section === place.settingsSection)
    arrival.item = place.settingsItem.item;
  if (place.focus) arrival.focus = place.focus;
  if (place.readerSheet) arrival.readerSheet = place.readerSheet;
  if (place.budgetSheet) arrival.budgetSheet = place.budgetSheet;
  return arrival;
}

interface WindowWork {
  delivery: number | undefined;
  expiresAt: number | undefined;
  live: boolean;
}

let windowWork: WindowWork | undefined;

/**
 * Drops the focus or click the arrival `delivery` queued and has not yet made, because the host
 * gave up on it. Work another arrival owns is left alone: a late cancel for an expired one must
 * not suppress the newer one that was accepted first.
 */
export function retireWindowWork(delivery: number): void {
  if (windowWork?.delivery === delivery) windowWork.live = false;
}

/**
 * The sheets, Wrapped view and focus an arrival names, run in the Settings window once its section
 * is shown. Every arrival retires the work an earlier one queued, so a control that appears late
 * is never clicked for an arrival that was replaced.
 */
export function applyWindowWork(arrival: SettingsArrival): void {
  if (windowWork) windowWork.live = false;
  const mine: WindowWork = { delivery: arrival.delivery, expiresAt: arrival.expiresAt, live: true };
  windowWork = mine;
  const from = document.activeElement;
  if (arrival.readerSheet) openReaderSheet(arrival.readerSheet.account, arrival.readerSheet.draft);
  if (arrival.budgetSheet) openBudgetSheet(arrival.budgetSheet.account);
  if (arrival.wrapped) askWrapped(arrival.wrapped);
  if (arrival.focus && arrival.settingsSection)
    focusSettingsPlace(
      arrival.settingsSection,
      arrival.focus,
      from,
      () => mine.live && (mine.expiresAt === undefined || Date.now() < mine.expiresAt),
    );
}

/** Usage's Wrapped view, which the Wrapped card's open effect asks for. */
export function arrivalForWrapped(): SettingsPlace {
  return { settingsSection: "usage", wrapped: "elsewhere" };
}

/**
 * The arrival a card's open effect names: the section, the row and what the
 * section does on arrival (a sign-in started, a reader's sheet, a device's
 * link, a private site, a saved reset, a forge sign-in).
 */
export function arrivalForOpenEffect(effect: ShellEffect): SettingsPlace {
  const readerAccount =
    effect.target === "subscriptions" ? readerSheetAccount(effect.item) : undefined;
  const account = arrivalOf(effect);
  const device = effect.target === "devices" ? deviceArrival(effect) : {};
  const place = effect.section ?? undefined;
  const privateSite = effect.target === "settings" ? effect.privateSite : undefined;
  const section =
    place ??
    (privateSite
      ? "integrations"
      : effect.target !== "settings"
        ? openedSection(effect)
        : undefined);
  return {
    ...(readerAccount
      ? {
          readerSheet: {
            account: readerAccount,
            ...(effect.readerCommand !== undefined ? { draft: effect.readerCommand } : {}),
          },
        }
      : {}),
    ...(section ? { settingsSection: section } : {}),
    ...(account ? { accountArrival: account } : {}),
    ...(effect.useSavedReset ? { pendingUseSavedReset: effect.useSavedReset } : {}),
    ...(effect.useSavedResets ? { pendingUseSavedResets: effect.useSavedResets } : {}),
    ...(effect.signIn ? { pendingForgeSignIn: integrationSignIn(effect.signIn) } : {}),
    ...device,
    ...(privateSite ? { pendingPrivateSite: privateSite } : {}),
    ...(effect.target === "projects" && effect.forgeSignInOn
      ? { pendingDeviceForgeSignIn: effect.forgeSignInOn }
      : {}),
    ...(effect.item
      ? {
          settingsItem: {
            section: place ?? openedSection(effect),
            item: effect.item,
          },
        }
      : {}),
    // A row the shared list names is landed on: in view, ringed and marked.
    ...landingOf(place ?? openedSection(effect), effect.item),
  };
}

type SetShell = (partial: Partial<ShellState>) => void;

/**
 * Runs `then` once `ready` holds, checking each frame for about half a
 * second: a view just opened draws on the next frames.
 */
export function whenReady(ready: () => boolean, then: () => void, frames = 30): void {
  if (ready()) {
    then();
    return;
  }
  if (frames > 0) requestAnimationFrame(() => whenReady(ready, then, frames - 1));
}

/**
 * Puts focus on the first `place` the section draws. A window that paints
 * late draws it many frames on, after a person may already have pressed into
 * the section: focus they moved there since stays where they put it (INF-963).
 */
function focusSettingsPlace(
  section: string,
  focus: NonNullable<SettingsPlace["focus"]>,
  from: Element | null,
  current: () => boolean = () => true,
): void {
  whenReady(
    () => document.querySelector(focus.place) !== null,
    () => {
      if (!current()) return;
      const now = document.activeElement;
      if (now !== from && now?.closest(`[data-settings-section="${CSS.escape(section)}"]`)) return;
      const found = document.querySelector<HTMLElement>(focus.place);
      if (!found) return;
      if (focus.mode === "focus") found.focus({ preventScroll: true });
      else if (focus.mode === "click") found.click();
      else if (focus.mode === "checked") found.querySelector<HTMLElement>("input:checked")?.focus();
      else if (focus.mode === "section") {
        found.scrollIntoView({ block: "start" });
        found.focus({ preventScroll: true });
      } else focusWithRing(found);
    },
  );
}

/** Draws the arrival where this page is: Settings open at the place it names. */
export function applyArrival(arrival: SettingsPlace, set: SetShell): void {
  // Row work an earlier place left waiting is not this one's, here as in the Settings window.
  retirePlaceWork();
  // Read where no page draws too, such as a card action's unit test.
  const from = typeof document === "undefined" ? null : document.activeElement;
  if (arrival.readerSheet) openReaderSheet(arrival.readerSheet.account, arrival.readerSheet.draft);
  if (arrival.budgetSheet) openBudgetSheet(arrival.budgetSheet.account);
  if (arrival.wrapped) askWrapped(arrival.wrapped);
  const fields: Partial<ShellState> = { view: "settings" };
  const idle = useShellStore.getInitialState();
  if (arrival.settingsSection !== undefined) fields.settingsSection = arrival.settingsSection;
  for (const field of PLACE_STORE_FIELDS) {
    // A one-shot value an older place left unfinished is not this one's: it is dropped, never
    // adopted, so a section-only entry cannot start the old sign-in again.
    Object.assign(fields, { [field]: arrival[field] !== undefined ? arrival[field] : idle[field] });
  }
  set(fields);
  if (arrival.focus && arrival.settingsSection)
    focusSettingsPlace(arrival.settingsSection, arrival.focus, from);
}

/** Whether this page's windows open Settings apart: a desktop's main window, never the Settings window itself or the card overlay. */
export function opensApart(): boolean {
  return (
    !isSettingsWindowPage() &&
    typeof window !== "undefined" &&
    window.infinitary?.settingsWindow !== undefined
  );
}

/**
 * A card's Settings button: Settings in its own window, so the card stays on
 * the main window's stack; in this window where no window of its own can open.
 */
export async function showSettingsFromCard(
  arrival: SettingsPlace,
  set: SetShell,
): Promise<"window" | "here"> {
  if (opensApart()) {
    try {
      await window.infinitary.settingsWindow.open(windowArrival(arrival, true));
      return "window";
    } catch (error) {
      // A window the person closed while it opened is not one that would not open.
      if (closedByPerson(error)) return "window";
      // A window that would not open leaves the person where the card sent them before this window existed.
    }
  }
  applyArrival(arrival, set);
  return "here";
}

/**
 * A live card's Settings button: Settings in a window of its own, with the card left on the
 * main window's stack. A window that cannot take the place refuses, and the card says so on
 * its own error line: drawing Settings here instead would cover the card the person is
 * answering from. Where no window of its own can open (a test's page), Settings draws here.
 */
export async function openSettingsFromLiveCard(
  arrival: SettingsPlace,
  set: SetShell,
): Promise<void> {
  if (!opensApart()) {
    applyArrival(arrival, set);
    return;
  }
  try {
    await window.infinitary.settingsWindow.open(windowArrival(arrival, true));
  } catch (error) {
    if (closedByPerson(error)) return;
    throw new Error(m.cardSettingsWindowFailed());
  }
}

/**
 * Settings at the place from a command or the top bar: its section handed to the open Settings
 * window, else drawn on this page with all the place's work.
 */
export function showSettings(
  arrival: SettingsPlace,
  stillNewest: () => boolean = () => true,
): void {
  if (opensApart() && useSettingsWindowState.getState().open) {
    // A window that cannot take the arrival leaves the person where the command put them, unless
    // a newer pointing has moved them since (`stillNewest`); drawn here, it is final, so the view
    // watcher does not send it to the window a second time.
    void window.infinitary.settingsWindow.open(windowArrival(arrival)).catch((error: unknown) => {
      // The person closed the window while it opened: Settings stays closed, not drawn here.
      if (closedByPerson(error) || !stillNewest()) return;
      drawHere(arrival);
    });
    return;
  }
  applyArrival(arrival, useShellStore.setState);
}

/** Whether a way into Settings from this page goes to the open window of its own, not to this page's view. */
export function settingsGoesToWindow(): boolean {
  return opensApart() && useSettingsWindowState.getState().open;
}

/** The place drawn on this page without handing it to an open window: after that window could not take it, or for a choice whose work is done where its row draws. */
let fallingBack = false;
export function drawHere(arrival: SettingsPlace): void {
  fallingBack = true;
  try {
    applyArrival(arrival, useShellStore.setState);
  } finally {
    fallingBack = false;
  }
}

/** Whether Settings is open in its window of its own, as every app window learns it. */
export const useSettingsWindowState = create<SettingsWindowState>(() => ({ open: false }));

/**
 * The main window follows the Settings window (docs/settings-window.md,
 * "One window"): while it is open, a way into Settings that would show
 * Settings here hands its place to that window instead, and this window
 * stays where it was.
 */
export function followSettingsWindow(): () => void {
  if (!opensApart()) return () => {};
  const api = window.infinitary.settingsWindow;
  let live = true;
  void api
    .state()
    .then((read) => {
      if (live) useSettingsWindowState.setState({ open: read.open });
    })
    .catch(() => {});
  const stopState = api.onState((state) => useSettingsWindowState.setState({ open: state.open }));
  const stopEdits = followSettingsEdits();
  const stopView = useShellStore.subscribe((state, previous) => {
    if (state.view !== "settings" || previous.view === "settings") return;
    if (fallingBack || !useSettingsWindowState.getState().open) return;
    const arrival: SettingsPlace = {};
    const cleared: Partial<ShellState> = { view: previous.view, settingsSection: null };
    if (state.settingsSection) arrival.settingsSection = state.settingsSection;
    for (const field of PLACE_STORE_FIELDS) {
      if (state[field] !== null && state[field] !== undefined)
        Object.assign(arrival, { [field]: state[field] });
      Object.assign(cleared, { [field]: null });
    }
    useShellStore.setState(cleared);
    // A window that cannot take the place (its page reloading, gone or closed) leaves the person
    // at Settings here, at the place they asked for, never at the board with nothing shown.
    void api.open(windowArrival(arrival)).catch((error: unknown) => {
      if (closedByPerson(error)) return;
      drawHere(arrival);
    });
  });
  return () => {
    live = false;
    stopState();
    stopView();
    stopEdits();
  };
}

/**
 * Settings in its own window from the main window's Settings (its button, the
 * `settings.window` command): the open Settings tab moves there and this
 * window goes home, so the board and its cards are back where they were.
 * An edit in progress stays here (`settingsEditing`): the person saves or
 * cancels it first, and the refusal says so.
 */
export async function moveSettingsToOwnWindow(): Promise<string | null> {
  if (!opensApart()) return null;
  if (settingsEditing()) return m.refuseSettingsHasAnEditInProgress();
  const section =
    document.querySelector<HTMLElement>("[data-settings-section]")?.dataset.settingsSection;
  try {
    await window.infinitary.settingsWindow.open(section ? { settingsSection: section } : {});
  } catch (error) {
    // A window the person closed while it opened leaves Settings here, as it was.
    return closedByPerson(error) ? null : m.cardSettingsWindowFailed();
  }
  // An edit begun while the window opened stays where it was typed, beside the new window.
  if (!settingsEditing() && useShellStore.getState().view === "settings")
    useShellStore.getState().setView("home");
  return null;
}
