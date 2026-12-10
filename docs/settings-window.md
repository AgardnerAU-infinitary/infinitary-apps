# Settings in its own window

On a Mac, a Windows PC and a Linux computer, Settings can open in a window of its own, so the card that sent a person there stays in view on the main window.
A phone draws no second window: its card buttons name the computer and send no action (`docs/ios.md`, `docs/android.md`).

## What opens it

- A card's Settings button (any card whose action has an `open` effect, and the Wrapped door's card) opens the window at the section and row the card names, doing the arrival work the card asks for: a sign-in started, a reader's sheet, a device's link, a private site, a saved reset, a forge sign-in.
  The press is a typed route that does not answer the card (`openSettingsApart` in `cardActions.ts`, from the card's own `effect`): the card stays up and answerable beside the window, and its own choice buttons still answer it.
  A press that starts something stays on the answering path: a folder pick, an `add` effect and a view's own page keep `cards.act`, and their Settings then opens in the window too (`openPastCard` shows the answered card in the main window).
- On a page that has no window for it (the card overlay, a test's page, a phone), a press draws Settings in place as before (`showSettingsFromCard`).
- Settings in the main window, where the gear and ⌘, / Ctrl+, still open it, has an "Open in its own window" button in the top bar and the command `settings.window`: the open tab moves to the window and the main window goes home.
- While the window is open, every other way into Settings (the gear, ⌘, / Ctrl+,, the first mate's show-settings, a panel's `point.openSettings`, a command) brings it forward at the asked place instead of showing Settings on the main window (`followSettingsWindow`).
  The main window never shows a second Settings.

## How it is made

| Part | Where |
| --- | --- |
| The window: one at most, made like the main window with the preload argument `--inf-settings-window` | `src/main/settingsWindow.ts` (`startSettingsWindow`) |
| Where it first opens (beside the main window, on the side with more room) and the one-window slot | `src/main/settingsWindowRules.ts` |
| The channels: `inf:settings-window:open`, `:close`, `:state`, and the pushes `inf:settings-window:state` (open or not, to every window) and `inf:settings-window:arrive` (to the window alone) | `src/shared/channels/shell.ts`, `src/shared/ipc.ts` |
| The arrival: the store fields a place sets, as one typed value | `src/shared/settingsWindow.ts` (`SettingsArrival`) |
| The arrival a card's open effect names, applied in place or handed to the window | `src/renderer/src/settings/settingsArrival.ts` |
| The page: Settings alone, with the main window's reads, theme, keys and command search | `src/renderer/src/app/SettingsWindowApp.tsx` |

The page starts no board, crew scene, music, panel rails or panel commands.
The first arrival waits in the host until the page asks for it as it starts (`inf:settings-window:state`), so an arrival is never pushed to a page that has not subscribed.

## Rules

- **One window.**
  A second open brings the first forward and sends it the new arrival.
- **The first mate.**
  A switch of the shown first mate starts the window over with the main window (`startWindowsOver`); a window that cannot control the first mate (`controlOff`) closes it; closing the last main window closes it (`closeSettingsWithMain`), and quitting does.
- **Main-board places.**
  A button in Settings that leads to a place only the main window has (Home, a task, the overlay) shows the main window and sends it there (`goHome` in `homeDestination.ts`, `inf:settings-window:show-main` and `:destination`); the Settings window stays open.
  Reads that belong to the main window alone (overlay lending, the notified card) do not run in the Settings page.
- **A reload or close.**
  An arrival not yet applied is dropped with the page, so a reopened window never replays an old one; an open that cannot load rejects, and its caller falls back to Settings in place.
- **Keys.**
  Cmd+W and Ctrl+W close it, like any window; an Escape nothing else used closes it; focus lands on the first tab; the tabs pattern and F6 regions work as in the main window (`docs/keyboard.md`).
  Its close control stands where Back does in the main window.
- **Look.**
  The same theme, size, language and fonts as the main window.
  A Mac keeps the inset window buttons; Windows and Linux draw the app's own.
- **Where it opens.**
  Beside the main window on first open and where it was left for the rest of the run; nothing is saved to a file.

Settings search, several iPad windows and a task record in its own window are not part of this.
