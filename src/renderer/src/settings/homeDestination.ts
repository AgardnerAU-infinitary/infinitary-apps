import type { HomeDestination } from "@shared/settingsWindow";
import { useShellStore } from "../app/store";
import { focusWithRing } from "../design/focus";
import { openTask } from "../plugins/point/openTask";
import { isSettingsWindowPage } from "./settingsWindowPage";

/**
 * Leaves Settings for a place on the main window's board: a card, a task or
 * the top bar's Wrapped door. In the main window that is going home; in the
 * Settings window of its own, which has no board, the main window comes
 * forward there and Settings stays as it was (docs/settings-window.md).
 */
export function goHome(destination: HomeDestination): void {
  if (isSettingsWindowPage()) {
    void window.infinitary.settingsWindow.showMain(destination).catch(() => {});
    return;
  }
  showHomeDestination(destination);
}

/** The main window's half: draws the destination, here or as a Settings window sent it. */
export function showHomeDestination(destination: HomeDestination): void {
  const shell = useShellStore.getState();
  if (shell.view !== "home") shell.setView("home");
  if ("door" in destination) {
    // The door stays mounted through Settings, so it draws with the next frame.
    requestAnimationFrame(() => {
      const door = document.querySelector<HTMLElement>("[data-wrapped-door]");
      if (door) focusWithRing(door);
    });
  } else if ("task" in destination) {
    void openTask({ taskId: destination.task }).catch(() => {});
  } else if ("card" in destination) {
    if (!shell.focusCard(destination.card) && destination.past)
      shell.openPastCard(destination.card);
  }
}

/** Follows the Settings window's destinations while this main window lives. */
export function followHomeDestinations(): () => void {
  if (isSettingsWindowPage() || window.infinitary?.settingsWindow === undefined) return () => {};
  return window.infinitary.settingsWindow.onDestination(showHomeDestination);
}
