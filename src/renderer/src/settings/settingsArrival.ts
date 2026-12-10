import { readerSheetAccount } from "@shared/allowanceReader";
import type { ShellEffect } from "@shared/cards";
import { deviceArrival } from "@shared/deviceArrival";
import * as m from "@shared/i18n/messages.generated";
import { integrationSignIn, openedSection } from "@shared/integrations";
import {
  ARRIVAL_STORE_FIELDS,
  type SettingsArrival,
  type SettingsWindowState,
} from "@shared/settingsWindow";
import { create } from "zustand";
import type { ShellState } from "../app/store";
import { useShellStore } from "../app/store";
import { focusWithRing } from "../design/focus";
import { openReaderSheet } from "./AllowanceReaderSheet";
import { arrivalOf } from "./accountArrival";
import { beginDelivery, deliveryRetired } from "./arrivalMissed";
import { openBudgetSheet } from "./BudgetSheet";
import { isSettingsWindowPage } from "./settingsWindowPage";
import { askWrapped } from "./wrappedAsk";

/**
 * Where a person lands in Settings when something sends them there
 * (docs/settings-window.md): a card's open effect, named here once, then
 * either drawn in place or handed to the Settings window.
 */

/** Usage's Wrapped view, which the Wrapped card's open effect asks for. */
export function arrivalForWrapped(): SettingsArrival {
  return { settingsSection: "usage", wrapped: "elsewhere" };
}

/**
 * The arrival a card's open effect names: the section, the row and what the
 * section does on arrival (a sign-in started, a reader's sheet, a device's
 * link, a private site, a saved reset, a forge sign-in).
 */
export function arrivalForOpenEffect(effect: ShellEffect): SettingsArrival {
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
  focus: NonNullable<SettingsArrival["focus"]>,
  from: Element | null,
  delivery: number | undefined,
): void {
  whenReady(
    () => document.querySelector(focus.place) !== null,
    () => {
      // An arrival the host gave up on or a newer one replaced does not act late (a click would
      // run, such as Runbooks' folder pick).
      if (deliveryRetired(delivery)) return;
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
export function applyArrival(arrival: SettingsArrival, set: SetShell): void {
  // Read where no page draws too, such as a card action's unit test.
  const from = typeof document === "undefined" ? null : document.activeElement;
  beginDelivery(arrival.delivery, arrival.expiresAt);
  if (arrival.readerSheet) openReaderSheet(arrival.readerSheet.account, arrival.readerSheet.draft);
  if (arrival.budgetSheet) openBudgetSheet(arrival.budgetSheet.account);
  if (arrival.wrapped) askWrapped(arrival.wrapped);
  const fields: Partial<ShellState> = { view: "settings" };
  const idle = useShellStore.getInitialState();
  for (const field of ARRIVAL_STORE_FIELDS) {
    if (arrival[field] !== undefined) Object.assign(fields, { [field]: arrival[field] });
    // A one-shot value an older arrival left unfinished is not this one's: it is dropped, never
    // adopted, so a section-only entry cannot start the old sign-in again.
    else if (field !== "settingsSection") Object.assign(fields, { [field]: idle[field] });
  }
  set(fields);
  if (arrival.focus && arrival.settingsSection)
    focusSettingsPlace(arrival.settingsSection, arrival.focus, from, arrival.delivery);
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
  arrival: SettingsArrival,
  set: SetShell,
): Promise<"window" | "here"> {
  if (opensApart()) {
    try {
      await window.infinitary.settingsWindow.open(arrival);
      return "window";
    } catch {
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
  arrival: SettingsArrival,
  set: SetShell,
): Promise<void> {
  if (!opensApart()) {
    applyArrival(arrival, set);
    return;
  }
  try {
    await window.infinitary.settingsWindow.open(arrival);
  } catch {
    throw new Error(m.cardSettingsWindowFailed());
  }
}

/**
 * Settings at the arrival from a command or the top bar: handed whole to the
 * open Settings window, sheets and focus included, else drawn on this page.
 */
export function showSettings(
  arrival: SettingsArrival,
  stillNewest: () => boolean = () => true,
): void {
  if (opensApart() && useSettingsWindowState.getState().open) {
    // A window that cannot take the arrival leaves the person where the command put them, unless
    // a newer pointing has moved them since (`stillNewest`); drawn here, it is final, so the view
    // watcher does not send it to the window a second time.
    void window.infinitary.settingsWindow.open(arrival).catch(() => {
      if (!stillNewest()) return;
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

/** The place drawn on this page after the open window could not take it, which is no new way in. */
let fallingBack = false;
function drawHere(arrival: SettingsArrival): void {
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
  const stopView = useShellStore.subscribe((state, previous) => {
    if (state.view !== "settings" || previous.view === "settings") return;
    if (fallingBack || !useSettingsWindowState.getState().open) return;
    const arrival: SettingsArrival = {};
    const cleared: Partial<ShellState> = { view: previous.view };
    for (const field of ARRIVAL_STORE_FIELDS) {
      if (state[field] !== null && state[field] !== undefined)
        Object.assign(arrival, { [field]: state[field] });
      Object.assign(cleared, { [field]: null });
    }
    useShellStore.setState(cleared);
    // A window that cannot take the place (its page reloading, gone or closed) leaves the person
    // at Settings here, at the place they asked for, never at the board with nothing shown.
    void api.open(arrival).catch(() => {
      drawHere(arrival);
    });
  });
  return () => {
    live = false;
    stopState();
    stopView();
  };
}

/**
 * Settings in its own window from the main window's Settings (its button, the
 * `settings.window` command): the open Settings tab moves there and this
 * window goes home, so the board and its cards are back where they were.
 */
export async function moveSettingsToOwnWindow(): Promise<void> {
  if (!opensApart()) return;
  const section =
    document.querySelector<HTMLElement>("[data-settings-section]")?.dataset.settingsSection;
  try {
    await window.infinitary.settingsWindow.open(section ? { settingsSection: section } : {});
  } catch {
    return;
  }
  if (useShellStore.getState().view === "settings") useShellStore.getState().setView("home");
}
