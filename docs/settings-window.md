# Settings in its own window

On a Mac, a Windows PC and a Linux computer, Settings can open in a window of its own, so the card that sent a person there stays in view on the main window.
A phone draws no second window: its card buttons name the computer and send no action (`docs/ios.md`, `docs/android.md`).

## What opens it

- A card's Settings button (any card whose action has an `open` effect that only goes to Settings, and the Wrapped door's card) opens the window at the section and row the card names, doing the arrival work the card asks for: a sign-in started, a reader's sheet, a device's link, a private site, a saved reset, a forge sign-in.
  The press goes through the core as a navigation: `cards.act` carries `{ navigate: true }`, and `act` in `src/core/orchestrator/cardActions.ts` returns the open effect without resolving the card (`opensSettingsOnly` in `src/shared/cardEffects.ts` says which effects qualify).
  The card stays up and answerable beside the window, its own choice buttons still answer it, and a forge sign-in still wakes the first mate.
  Only a chrome press of an open effect is a navigation; any other action refuses it, and a home that does not know the value answers the card as before.
  The core refuses a navigation unless it names the card's mounted offer and opening (`pressApart` in `src/core/orchestrator/cardOpenEffect.ts`), and both sends refuse one against a home that does not list the change: the paired dispatch (`ViewBackend`) and the local window's dispatch to a first mate an older version started (`LocalWindow`), each only for a chrome press, so an ordinary body reply is never refused.
  A reply typed in the card's own message box is an ordinary body reply: it answers the card whatever Settings does.
  A button whose effect answers the card (a device made, removed or switched, a site allowed) answers it too, and its Settings then opens in the window as a host effect after the answer; `openPastCard` shows the answered card in the main window.
  A local folder pick is an answer that opens no Settings: the picked folder is the effect, and the main window goes on from the card.
  An `add`, `update`, `make`, `remove` or `privateSite` effect and a view's own page keep their ordinary `cards.act` as well.
- A phone sends no navigation; its card buttons name the computer.
- A paired desktop sends the press only to a home that lists the change `card-settings-press-apart` (`settingsPress` in `ThisMac`, `homeCardReads`); against an older home, which would answer the card with the value, nothing is sent and the card says where to open Settings there.
- The card overlay floats over another app and opens nothing: a card choice that opens Settings, a browser or a folder picker there says where to make it (`cardOverlayOpensWindow`), as before.
- On a page with no window of its own (a test's page), a press draws Settings in place (`showSettingsFromCard`).
  A live card's press whose window does not open or does not bring its place up leaves the card as it was and writes `cardSettingsWindowFailed` on the card's own error line; the main window never draws Settings over a card still waiting to be answered.
  Every other way in (the gear, a key, a command, a pointing) draws Settings in place when the window fails.
- A button that makes a change on arrival (a device made, removed or switched, a site allowed, a folder picked) or a phone's invitation (`phone`) is an explicit choice, never a navigation, so it answers its card.
- Settings in the main window, where the gear and ⌘, / Ctrl+, still open it, has an "Open in its own window" button in the top bar and the command `settings.window`: the open tab moves to the window and the main window goes home.
- While the window is open, every other way into Settings (the gear, ⌘, / Ctrl+,, the first mate's show-settings, a panel's `point.openSettings`, a command) brings it forward at the asked place instead of showing Settings on the main window (`followSettingsWindow`).
  Only a way in whose open failed draws Settings in the main window as well, and an open window is brought forward by every later way in, the Settings key and the Devices commands included, even when that fallback left the main window on Settings.

## How it is made

| Part | Where |
| --- | --- |
| The window: one at most, made like the main window with the preload argument `--inf-settings-window` | `src/main/settingsWindow.ts` (`startSettingsWindow`) |
| Where it first opens (beside the main window, on the side with more room) and the one-window slot | `src/main/settingsWindowRules.ts` |
| The channels: `inf:settings-window:open`, `:applied` (the page has drawn a delivery), `:done` (the main window's answer to a draft), `:listening` (the main window follows destinations), `:accepted` (the main page took a draft in hand), `:foreground`, `:show-main`, `:close`, `:state`, and the pushes `inf:settings-window:state` (open or not, to every window) `inf:settings-window:arrive` and `inf:settings-window:cancel` (to the window alone) | `src/shared/channels/shell.ts`, `src/shared/ipc.ts` |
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
  A button in Settings that leads to a place only the main window has (Home, a task, a task's record, a conversation, a shell command in `HOME_COMMANDS` or a message-box draft such as Move from another tool, `draft`) shows the main window and sends it there (`goHome` in `homeDestination.ts`, `inf:settings-window:show-main` and `:destination`); the Settings window stays open.
  A draft's press waits for the main window's outcome (`inf:settings-window:done`): a held message box or a refused Move from another tool comes back to the button that asked, and a main window that closes, stops or reloads first answers `unreached`, which the button shows apart from a cancelled folder picker.
  The main window comes to the front (`inf:settings-window:foreground`) and changes its view only once the destination passes its own gates, so a key it refuses takes no focus from Settings.
  A key the Settings window itself holds (an open dialog, a key recorder, command search) is refused there before anything is sent; the main window then applies its own holds to the command.
  The main page says it follows destinations (`inf:settings-window:listening`) once its listener stands; a draft sent before that answers `unreached`, and only the page the draft went to can answer it (`inf:settings-window:done`).
  The first mate's and a panel's pointing at Settings go through the same arrival path as every other way in (`showSettings`), so an open window comes forward at the place, even after a fallback in place.
  Point events for the board (`task_record_shown`, the card events) are drawn by the main window alone.
  Reads that belong to the main window alone (overlay lending, the notified card) do not run in the Settings page.
- **A reload or close.**
  An arrival not yet applied is dropped with the page, so a reopened window never replays an old one.
  Each delivery carries a number, which the page returns in `inf:settings-window:applied` as one of three answers, and the open that stamped it ends accordingly:
  - `drawn`: the section is up, the row is there and the one-shot work is done or accepted (a sign-in launch that answered, before the person signs in (GitHub here: the launch's reply, which carries the code; a computer's: the code, notice or failure that computer reports for the flow id the dispatch returned, or the form drawn for a host signed in to by its address); a reader sheet drawn under its account; a site added).
    The open resolves, and only then is the arrival spent, so a language change that remounts the page replays no sign-in, invitation or site action.
  - `replaced`: a newer place came first.
    The open ends without a failure and the newer open carries the window.
  - `stalled`: the place never came up, or a tab took up its field and could not do the work (`arrivalMissed`: a row, account, computer, rule or section the list does not hold, a refused launch, an account whose reader is absent or switched off, a disabled or failed site add).
    The open is rejected; the page retires the work it had not started, so it cannot appear after the refusal.
    Each tab says what happened from its real row, sheet or launch, never from its field having been cleared.
    The work, its result, the clearing of its field and what it shows belong to the delivery that set the field (`beginArrivalWork`), even when a newer delivery names the same site or host: a remounted tab does not start the same delivery twice, a newer delivery takes the work over, and an older completion changes neither the newer field, outcome nor screen.
    A language change that remounts the page while a place is still coming up asks again for its section only (`resumeArrival`), whatever the host's slot holds; work already started is not replayed.
    A page that does not load, whose renderer stops, that is reloaded over or whose window closes first rejects every open waiting on it, and each caller reports it: a live card's button on its error line, the gear, keys, commands and pointings by drawing Settings in place at the place they were asked for (a pointing only while it is still the newest, and then once, without a second send).
    A first mate's start-over of a page still loading settles only the opens made to the page it replaced; the window stays, and only a load that really fails (not one a newer load cut short) closes a window that never loaded.
    The host bounds every open: a page that loads but neither reads nor answers its place within twenty seconds is told to drop the delivery (`inf:settings-window:cancel`), and the open is rejected, so the card's button is usable again.
    Each arrival carries the time the host stops waiting (`expiresAt`); a page that reads it later ignores it, and one read in time is taken back at that time (its fields in the store are cleared), so a tab that has not started its work then never does.
    Work that has not started (a tab's start, a restored section, a deferred focus or click, a sheet or a saved reset) asks `liveArrival` at the moment it begins, so it checks the delivery is neither cancelled, replaced nor at or past its deadline by the clock, whether or not the cleanup timer has run yet.
    Every arrival, one drawn in the main window included, takes a number of its own (`useArrivalSerial`), which a tab's effect depends on besides the field's value: two arrivals naming the same site or host run their work twice, and the older work's busy state and result stay with the older arrival.
    An arrival drops every one-shot value it does not name that an earlier arrival left unfinished, so a section-only entry never starts the old sign-in, and the Settings page's own direct controls (Add project's sign-in chip, a computer's Standby sign-in) enter as arrivals of their own.
    A computer's sign-in settles only while its launch is still the one in the shared slot: a render older than the slot's launch clears and answers nothing.
    A local command or the Settings page's own control that takes over the place retires the open that was still waiting, which is answered as `replaced`, and a remount no longer restores its section.
    A model account's landing keeps its target, request and phase together, and a different request for the same group replaces the one still kept before its own target is looked up: a kept landing never starts for a request the store no longer holds, and each request launches once, whatever list change follows.
    Its result is the sign-in refused, or a step that was not on screen when it launched (the flow or the choice of how) drawn inside the row for an account, or inside the group for the Add account foot, whose choice and flows sit beside its chips; a launch accepted on dispatch alone settles nothing, and a refusal reads as stalled.
    A saved reset, or a computer's Use saved resets on their own, finishes from what the launch came to: a setting already on is drawn, a refused or unreachable launch or a computer that cannot start one is a miss, and the field stays until then.
    A forge address form counts as drawn only when its form is on screen under a row or the footer.
    A request kept for a computer that is away, or for one that has not listed its accounts yet, is acknowledged once its wait is on screen, which is the arrival's result; it then stays, independent of the delivery's deadline, until it starts, the person cancels it or a newer arrival replaces it.
    A computer's sign-in keeps its pending form and flow id in subscribed state (`useDeviceArrival`), so whichever mount of the rows is live draws the form or reads the flow, and a language change cannot lose either.
    Work already started when the deadline or the cancel passed, such as a sign-in launch, is not undone, and its result is dropped.
    Only a window no other delivery waits on goes with it.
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

Settings search, several iPad windows and a task record in its own window are not part of this.
