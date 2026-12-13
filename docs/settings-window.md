# Settings in its own window

On a Mac, a Windows PC and a Linux computer, Settings can open in a window of its own, so the card that sent a person there stays in view on the main window.
The window opens the section a card names and no row in it: it starts nothing there, so the person chooses the row and does the work (a sign-in, a reader, a device's link) themselves.
A phone draws no second window: its card buttons name the computer and send no action (`docs/ios.md`, `docs/android.md`).

## What opens it

- A card's Settings button (any card whose action has an `open` effect that only goes to Settings, and the Wrapped door's card) opens the window at the card's section (`windowArrival` in `src/renderer/src/settings/settingsArrival.ts`).
  The row, the sign-in, the reader's sheet, the device's link, the saved reset and the forge sign-in the effect names are not carried to the window; the Wrapped button's read-only Usage view is.
  The core still records a first mate's forge sign-in card on a navigation press (`CardForgeSignIns.record`), so a sign-in the person starts by hand on the Integrations row wakes the first mate; the press starts none.
  The press goes through the core as a navigation: `cards.act` carries `{ navigate: true }`, and `act` in `src/core/orchestrator/cardActions.ts` returns the open effect without resolving the card (`opensSettingsOnly` in `src/shared/cardEffects.ts` says which effects qualify).
  The card stays up and answerable beside the window, and its own choice buttons still answer it.
  Only a chrome press of an open effect is a navigation; any other action refuses it, and a home that does not know the value answers the card as before.
  The core refuses a navigation unless it names the card's mounted offer and opening (`pressApart` in `src/core/orchestrator/cardOpenEffect.ts`), and both sends refuse one against a home that does not list the change: the paired dispatch (`ViewBackend`) and the local window's dispatch to a first mate an older version started (`LocalWindow`), each only for a chrome press, so an ordinary body reply is never refused.
  A reply typed in the card's own message box is an ordinary body reply: it answers the card whatever Settings does.
- A button whose effect makes a change on arrival (a device made, removed, added, updated or switched, a site allowed, Tailscale turned on, a phone's invitation made, a saved reset used) or picks a folder is a choice, never a navigation: it answers its card, and its Settings draws in the main window with the row and the work, as it did before the window existed, even while the window is open (`drawHere`); the open window never takes a choice's work.
  `openPastCard` shows the answered card in the main window beside a window that took a body press.
- A phone sends no navigation; its card buttons name the computer.
- A paired desktop sends the press only to a home that lists the change `card-settings-press-apart` (`settingsPress` in `ThisMac`, `homeCardReads`); against an older home, which would answer the card with the value, nothing is sent and the card says where to open Settings there.
- The card overlay floats over another app and opens nothing: a card choice that opens Settings, a browser or a folder picker there says where to make it (`cardOverlayOpensWindow`).
- On a page with no window of its own (a test's page), a press draws Settings in place with its row and work.
  A live card's press whose window does not open writes `cardSettingsWindowFailed` on the card's own error line; the main window never draws Settings over a card still waiting to be answered.
  Every other way in (the gear, a key, a command, a pointing) draws Settings in place when the window fails.
- Every other way into Settings (the gear, ⌘, / Ctrl+,, a command, the first mate's show-settings, a panel's `point.openSettings`) draws Settings in the main window with its row and work, as before.
  While the window is open they bring it forward at the section instead (`followSettingsWindow`), carrying the row a command, Find a setting, `show-settings` or a pointing names (`arrival.item`, landed on by `landingOf`); the sign-in and other work are left out.
  A command, the Wrapped door and a pointing also hand over what they name that only reads or moves focus: Usage's Wrapped view, the control to focus (the Runbooks folder, a Keyboard search), an allowance reader's or a budget sheet (`windowArrival`, run by `applyWindowWork`).

## Moving Settings

Settings in the main window has an "Open in its own window" button in the top bar and the command `settings.window`: the open tab moves to the window and the main window goes home.
Moving drops what the tab holds, so it waits for an edit in progress (`settingsEditing`, noted by `followSettingsEdits`).
A form in Settings holds an edit from the first thing the person changes in it (typed text, a chosen day, a cleared command) until it goes away, so a save that is refused or still running keeps the wait.
A control that knows its own state (`data-settings-draft="dirty"` or `"clean"`) reports it instead: the Automation form and the Cost limit field count as an edit while their value differs from the saved one or a save is pending, whichever way it changed.
The Automation form, its review step and notes, the cost limit and the project's own save forms report this the same way, so a save still running or a review step in place keeps the wait, and a form that stays mounted after a successful save releases it.
A project's policy edits (working branch, disclosure, Project cost limit) apply on screen at once, so the project page reports an edit from the first change until every write it started is answered (a project's writes run one after another, across visits to the tab too, so an older save never finishes after a newer one, and a list is read only once earlier writes are answered and read again if one answers during the read, and a second save started before the first answers keeps the wait), and a refused write stays shown and held, apart from what the host acknowledged, with the host's reason, Save (to try the same value again) and Discard in both Projects views, until a save of the same fields is answered, the person discards it or leaves the Projects tab; reading the list back neither retires it nor, when that read fails, hides it; Discard ends the hold and puts the host's acknowledged values back at once without a read, and text typed in a field after the refusal stays (a field's draft follows a changed saved value only while it still says what the old one said, as the field submits it, so a trimmed or numeric value counts as unchanged: `useSavedDraft`; the Project cost limit amount reports clean or dirty by its numeric value, so a focused `50.0` saved as `50` holds no move); a refused write is answered when the host answers, not when the list read after it ends, and Save sends only the fields no newer edit has replaced; a Runs on choice is held and shown until its own request is answered, then put back to the acknowledged placement if refused, so two refusals or a choice repeated never restore an older one; only the newest choice for a repository shows its refusal, kept for each repository apart until that repository's next choice or the Projects tab closes, on that repository's page.
Every list the project pages show (a read, an answer, a Runs on change, a move or a read-back) is laid under the edits still being written, waiting or refused, and a list read that a write answered during is read again, while a newer read takes over an older one, so a snapshot never wipes a newer edit or installs an older value (setup, removal and Move read both lists as one pair through one reader, a refused project read keeps the projects already shown beside the repositories read, and a Move reads again if a newer read took over, then opens the moved repository on its destination project even when the reads fail, placing it there from the Move's own answer (its live key and name, even for a destination the cached list holds archived), without sending the Move again), and both the list and the project page report the wait.
The Cost limit row reports an edit while its amount differs or its switch's save is running, and the Google client setup while a file is being read, chosen or kept (the newest chosen file owns the draft and the wait, an older read that ends later is ignored, and a read that fails keeps the earlier draft and says so; text typed or pasted while a file is being read replaces that read, and Keep waits until a read ends); an amount equal to the saved one is not an edit.
The usage connection form reports an edit while any field, a switch or a removed header differs from the saved connection, so a change made only by a button holds the wait too.
A field outside a form saves when focus leaves it or on Enter, so it holds an edit only while it is focused and differs from what it held when focus arrived or Enter was last pressed.
A search or filter box and a read-only field are not edits.
The button and the command say why they wait (`refuseSettingsHasAnEditInProgress`), and a move that finds an edit begun while the window opened leaves Settings in place beside the window.
Saving or cancelling the edit ends the wait.
No value of an edit is carried to the window.

## How it is made

| Part | Where |
| --- | --- |
| The window: one at most, made like the main window with the preload argument `--inf-settings-window` | `src/main/settingsWindow.ts` (`startSettingsWindow`) |
| Where it first opens (beside the main window, on the side with more room) and the one-window slot | `src/main/settingsWindowRules.ts` |
| The channels: `inf:settings-window:open`, `:applied` (the page has drawn a delivery), `:done` (the main window's answer to a draft), `:listening` (the main window follows destinations), `:accepted` (the main page took a draft in hand), `:foreground`, `:show-main`, `:close`, `:state`, and the pushes `inf:settings-window:state` (open or not, to every window) `inf:settings-window:arrive` and `inf:settings-window:cancel` (to the window alone) | `src/shared/channels/shell.ts`, `src/shared/ipc.ts` |
| The arrival: the section, as one typed value | `src/shared/settingsWindow.ts` (`SettingsArrival`) |
| The place a card's open effect names (`SettingsPlace`), applied in place or narrowed to its section for the window; the receipt | `src/renderer/src/settings/settingsArrival.ts`, `arrivalReceipt.ts` |
| The page: Settings alone, with the main window's reads, theme, keys and command search | `src/renderer/src/app/SettingsWindowApp.tsx` |

The page starts no board, crew scene, music, panel rails or panel commands.
The first arrival waits in the host until the page asks for it as it starts (`inf:settings-window:state`), so an arrival is never pushed to a page that has not subscribed.

## Rules

- **One window.**
  A second open brings the first forward and sends it the new section.
- **The first mate.**
  A switch of the shown first mate starts the window over with the main window (`startWindowsOver`); a window that cannot control the first mate (`controlOff`) closes it; closing the last main window closes it (`closeSettingsWithMain`), and quitting does.
- **Main-board places.**
  A button in Settings that leads to a place only the main window has (Home, a task, a task's record, a conversation, a shell command in `HOME_COMMANDS` or a message-box draft such as Move from another tool, `draft`) shows the main window and sends it there (`goHome` in `homeDestination.ts`, `inf:settings-window:show-main` and `:destination`); the Settings window stays open.
  A draft's press waits for the main window's outcome (`inf:settings-window:done`): a held message box or a refused Move from another tool comes back to the button that asked, and a main window that closes, stops or reloads first answers `unreached`, which the button shows apart from a cancelled folder picker.
  The main window comes to the front (`inf:settings-window:foreground`) and changes its view only once the destination passes its own gates, so a key it refuses takes no focus from Settings.
  A key the Settings window itself holds (an open dialog, a key recorder, command search) is refused there before anything is sent; the main window then applies its own holds to the command.
  The main page says it follows destinations (`inf:settings-window:listening`) once its listener stands; a draft sent before that answers `unreached`, and only the page the draft went to can answer it (`inf:settings-window:done`).
  The first mate's and a panel's pointing at Settings go through the same path as every other way in (`showSettings`), so an open window comes forward at the section, even after a fallback in place.
  Point events for the board (`task_record_shown`, the card events) are drawn by the main window alone.
  Reads that belong to the main window alone (overlay lending, the notified card) do not run in the Settings page.
- **A reload or close.**
  An arrival not yet shown is dropped with the page, so a reopened window never replays an old one.
  Each delivery carries a number, which the page returns in `inf:settings-window:applied` as one of three answers, and the open that stamped it ends accordingly:
  - `drawn`: the section is up.
  - `replaced`: a newer section came first.
    The open ends without a failure and the newer open carries the window.
  - `stalled`: the section never came up (one Settings does not offer).
    The open is rejected.
    A language change that remounts the page while a section is still coming up asks again for it (`resumeArrival`).
    A page that does not load, whose renderer stops or that is reloaded over, and a window that closes because this computer lost control, reject every open waiting on them, and each caller reports it: a live card's button on its error line, the gear, keys, commands and pointings by drawing Settings in place (a pointing only while it is still the newest, and then once, without a second send).
    A window the person closes on purpose (Cmd+W, Ctrl+W, Escape, the close control or the main window's own close) while an open waits, whether or not its page had drawn yet, ends that open as cancelled (`settings-window-closed-by-person`), not as a failure: no caller draws Settings in the main window, writes an error or goes home (`moveSettingsToOwnWindow` leaves Settings where it was).
    A first mate's start-over of a page still loading settles only the opens made to the page it replaced; the window stays, and only a load that really fails (not one a newer load cut short) closes a window that never loaded.
    The host bounds every open: a page that loads but neither reads nor answers within twenty seconds is told to drop the delivery (`inf:settings-window:cancel`), and the open is rejected, so the card's button is usable again.
    Each arrival carries the time the host stops waiting (`expiresAt`); a page that reads it later ignores it.
    A draft sent to the main window is bounded the same way: the page that registered (`:listening`, by its document) must claim it (`:accepted` answers whether the host still waits) within five seconds, else the press answers `unreached`; the page starts nothing without that claim, and once it is granted a folder picker has no limit.
- **Keys.**
  Cmd+W and Ctrl+W close it, like any window; an Escape nothing else used closes it, except where a field or control is using it (a text field, a recorder, a dictation key pick); focus lands on the first tab; the tabs pattern and F6 regions work as in the main window (`docs/keyboard.md`).
  Its close control stands where Back does in the main window.
- **Look.**
  The same theme, size, language and fonts as the main window.
  A Mac keeps the inset window buttons; Windows and Linux draw the app's own.
- **Where it opens.**
  Beside the main window on first open and where it was left for the rest of the run; nothing is saved to a file.
  Its smallest size shrinks to fit a display smaller than the app's usual minimum (`settingsMinimum`).

Several iPad windows, a sign-in or a card's row carried into the window and a task record in its own window are not part of this.

## Work an arrival queues

An arrival's focus or click on a control the section draws late (the Runbooks folder, for one) belongs to that arrival.
A newer arrival retires it, and a cancel retires only the arrival it names (`retireWindowWork`) or one past its deadline, so a replaced arrival never clicks and a late cancel of an older one leaves the newer one's click alone.
A choice that answers a card and carries work on the host's open effect (a saved reset, signing in again to a model account, a computer's new account) is done where the card is, not in the window.
