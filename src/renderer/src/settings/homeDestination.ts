import type { DraftOutcome, HomeDestination } from "@shared/settingsWindow";
import { useShellStore } from "../app/store";
import { focusWithRing } from "../design/focus";
import { openTask, openTaskFromKey } from "../plugins/point/openTask";
import { startFirstmateMove } from "./firstmateMove";
import { moveSecrets } from "./secretsMove";
import { isSettingsWindowPage } from "./settingsWindowPage";

/**
 * The window commands that need the board, which the Settings window cannot draw: a press of
 * their key there runs them on the main window instead (`runWindowCommand`).
 */
export const HOME_COMMANDS: ReadonlySet<string> = new Set([
  "firstmate.reply",
  "feedback.start",
  "focus.main-message",
  "focus.card-reply",
  "focus.card-body",
  "focus.card-actions",
  "views.left",
  "views.right",
]);

/** Runs a window command by id on the main window; set by the shell commands that own them. */
let runHomeCommand: ((id: string) => void) | undefined;
export function onHomeCommand(run: (id: string) => void): void {
  runHomeCommand = run;
}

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

/**
 * The main window's half: draws the destination, here or as a Settings window sent it.
 * A command and a draft change the view only once their own gates let them run, so a refused
 * key or a held message box leaves the main window where it was.
 */
export function showHomeDestination(destination: HomeDestination): void {
  const shell = useShellStore.getState();
  // The window comes forward only for a destination that applies: one its gates refuse leaves
  // the person in Settings.
  const toHome = () => {
    if (shell.view !== "home") shell.setView("home");
    bringMainForward();
  };
  if ("draft" in destination) {
    const reply = destination.reply;
    const run = () =>
      void runDraft(destination.draft).then((outcome) => {
        if (outcome.kind === "drafted") bringMainForward();
        if (reply !== undefined)
          void window.infinitary.settingsWindow.done(reply, outcome).catch(() => {});
      });
    if (reply === undefined) run();
    // The draft starts only once the host grants this document its claim, which it does while it
    // still waits: a message handled after the host answered `unreached` does nothing, so no
    // picker opens for a press that was told it never arrived. A picker opened after the grant
    // is untimed.
    else
      void window.infinitary.settingsWindow
        .accepted(reply)
        .then((granted) => {
          if (granted.claimed) run();
        })
        .catch(() => {});
  } else if ("command" in destination) {
    runHomeCommand?.(destination.command);
  } else if ("door" in destination) {
    toHome();
    // The door stays mounted through Settings, so it draws with the next frame.
    requestAnimationFrame(() => {
      const door = document.querySelector<HTMLElement>("[data-wrapped-door]");
      if (door) focusWithRing(door);
    });
  } else if ("record" in destination) {
    toHome();
    void openTaskFromKey({ id: destination.record }).catch(() => {});
  } else if ("task" in destination) {
    toHome();
    void openTask({ taskId: destination.task }).catch(() => {});
  } else if ("card" in destination) {
    toHome();
    if (!shell.focusCard(destination.card) && destination.past)
      shell.openPastCard(destination.card);
  } else {
    toHome();
  }
}

/** The host brings this window to the front: only a destination that applied asks for it. */
export function bringMainForward(): void {
  void window.infinitary.settingsWindow.foreground().catch(() => {});
}

async function runDraft(draft: "secrets-move" | "firstmate-move"): Promise<DraftOutcome> {
  if (draft === "firstmate-move") return startFirstmateMove();
  const refusal = await moveSecrets();
  return refusal === null ? { kind: "drafted" } : { kind: "refused", text: refusal };
}

/** Follows the Settings window's destinations while this main window lives. */
export function followHomeDestinations(): () => void {
  if (isSettingsWindowPage() || window.infinitary?.settingsWindow === undefined) return () => {};
  const stop = window.infinitary.settingsWindow.onDestination(showHomeDestination);
  // Said once the listener stands: the host sends a draft to a page only after this.
  void window.infinitary.settingsWindow.listening().catch(() => {});
  return stop;
}
