import { readerSheetAccount } from "@shared/allowanceReader";
import type { ShellEffect } from "@shared/cards";
import { deviceArrival } from "@shared/deviceArrival";
import { integrationSignIn, openedSection } from "@shared/integrations";
import {
  ARRIVAL_STORE_FIELDS,
  type SettingsArrival,
  type SettingsWindowState,
} from "@shared/settingsWindow";
import { create } from "zustand";
import type { ShellState } from "../app/store";
import { useShellStore } from "../app/store";
import { openReaderSheet } from "./AllowanceReaderSheet";
import { arrivalOf } from "./accountArrival";
import { isSettingsWindowPage } from "./settingsWindowPage";
import { askWrapped } from "./wrappedAsk";

/**
 * Where a person lands in Settings when something sends them there
 * (docs/settings-window.md): a card's open effect, named here once, then
 * either drawn in place or handed to the Settings window.
 */

/** Usage's Wrapped view, which the Wrapped card's open effect asks for. */
export function arrivalForWrapped(): SettingsArrival {
  return { settingsSection: "usage", wrapped: true };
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

/** Draws the arrival where this page is: Settings open at the place it names. */
export function applyArrival(arrival: SettingsArrival, set: SetShell): void {
  if (arrival.readerSheet) openReaderSheet(arrival.readerSheet.account, arrival.readerSheet.draft);
  if (arrival.wrapped) askWrapped();
  const fields: Partial<ShellState> = { view: "settings" };
  for (const field of ARRIVAL_STORE_FIELDS) {
    if (arrival[field] !== undefined) Object.assign(fields, { [field]: arrival[field] });
  }
  set(fields);
}

/** Whether this page's windows open Settings apart: a desktop's main window, never the Settings window itself or the card overlay. */
function opensApart(): boolean {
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
    if (!useSettingsWindowState.getState().open) return;
    const arrival: SettingsArrival = {};
    const cleared: Partial<ShellState> = { view: previous.view };
    for (const field of ARRIVAL_STORE_FIELDS) {
      if (state[field] !== null && state[field] !== undefined)
        Object.assign(arrival, { [field]: state[field] });
      Object.assign(cleared, { [field]: null });
    }
    useShellStore.setState(cleared);
    void api.open(arrival).catch(() => {});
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
