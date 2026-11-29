# Copy on select

Settings → Appearance has a Copy on select switch, off by default.
With it on, letting go of the pointer after selecting words copies them as ⌘C or Ctrl+C would, formatting included, and shows nothing.

## What copies

- A drag across words that changed what is selected.
- A double-click on a word and a triple-click on a paragraph.
- Words selected inside a field the person types in.
  Pasting over such a selection puts the same words back.

Never copied: a click with nothing selected, a drag that leaves the earlier selection as it was (a panel, a card's edge or a file chip moved), a password field, and a selection made with the keyboard.
A double-click on the picture viewer's picture selects no words, so it copies nothing and runs no copy handler.

## How it works

`followCopyOnSelect` (`src/main/copyOnSelect.ts`) listens to each window's `before-mouse-event`, which hears only the person's own presses, so a card's script cannot start a copy.
Card bodies run in sandboxed frames the page cannot see into, and the window's own process reads them, so the frame bridge, its hash and the frame's content policy stay as they are.

1. While the switch is on, the window attaches Chromium's debugging channel to itself and loads a small script into an isolated world of every frame, a card's frame included, before the page's own scripts run, replacing any copy a failed removal left behind.
   Only frames are enrolled; any other target the channel offers is let go.
   The script arms at the person's own left press (`isTrusted`): it keeps the caret under the pointer as a range that moves with the page, takes the selection as it stood at the first press of a click sequence, and counts the selection events the gesture makes through a second or third click.
   At the person's own release, before any handler of the page's runs, it keeps the release caret and the selection that stood, with the words it held, and reports that one release to the window through a function only its own world has.
2. The window asks no other document.
   A left release that cannot have selected (a click that stayed put) reads nothing.
   Otherwise one waiter takes the report of the press this release belongs to and asks that document once, after a moment for the page's selection events.
   It must hold focus itself, which is where native Copy acts, and asking consumes the report and its arming.
   A newer release, a later press, a key, a blur or the switch turning off ends the waiter.
   The document ends the gesture itself too on any trusted key, another button's press, a left press and the window's blur, so a copy that is already on its way finds it over.
   Only a yes or no leaves the document: the words stay in it.
   The document says whether the person's pointer made the selection, from what it kept at the press and release, never from what the page does later:
   - a drag in a page: the selection's start and end are the press and release carets, compared as range boundaries, so scrolling during the drag changes nothing;
   - a double-click: the whole word under the press caret; a triple-click: the whole block under it; a drag after a second click: whole words, or whole blocks, from the one under the press caret to the one under the release caret, and no wider;
   - a field: the field under the press holds the selection, its text is unchanged since the press, and its offsets are those the press and release fall on, found by laying out a copy of the field's text for a moment and asking the browser which caret lies under each point; a double-click selects the word at the press offset (or from the word at one offset to the word at the other, when dragged) and a triple-click the line or the value, and no wider; a password field is never laid out, so its value never enters the document;
   - the browser made the selection: a press whose default the page cancelled, a start of selection the page cancelled, or words the page marked `user-select: none` leave the browser none to make, and a selection in a page needs a trusted `selectstart` that the browser announced for this very press (every press of a multi-click sequence clears the earlier starts), that the page did not cancel, and that names the node holding the press caret, so a selection the page set itself, or one whose start belongs to an earlier click, copies nothing (the script reads this from the events themselves, after the page's handlers ran).
     The browser announces no start for a text field, so a field's selection is held to the pointer's own offsets alone, on top of the cancelled-press and `user-select` checks; the release's endpoint is the field's own: past the field's edge the browser extends its selection to the start or end of the text on that side (above or below, and left or right in a one-line input), and a textarea keeps the nearest line's caret beside its text, so no page caret outside the field is asked.
     Limit: a selection the page set to exactly the span the pointer's own offsets give cannot be told from the browser's, and copies as the browser's.
     What this proves is that the range standing is the span this pointer's press and release select, started by the browser at the press; a page cannot make a copy that differs from what that drag selects, and a page that sets exactly that span selects what the person's drag selected;
   - the selection, and the words it held, must be those standing when the release began, so a page that selects or rewrites words after the release, or in its release handlers, copies nothing.
     The words then copy when the gesture changed the selected range or field (compared as a range, not as text), or a second or third click selected the same words again, the selection holds words, and either a second or third click ended the gesture or the pointer moved a few pixels.
3. The release belongs to its own gesture (`Gesture`): a newer press, a key, the window losing focus, the switch turning off, the focused frame navigating or the window closing ends it.
   Just before the copy the same document is asked once more whether it still holds that press, release, focus and the same selection and the same words as at the release, which includes that it holds focus itself rather than as the parent of a focused frame, so native Copy acts in the document that answered; the window, the switch, the focused frame and the gesture are checked again, and nothing is awaited between that last check and the copy.
   The question is asked in the script's own world, so the page cannot answer it.
   One half second bounds the wait for the report, the read and that second ask together; a read that takes longer is dropped, and no question is sent after the bound.
   The copy command carries its own, much shorter bound into the document (150 ms): reaching it later, the document finds the gesture over and copies nothing, whatever the window's wait did.
   Turning the switch off first tells the document a copy is on its way to remove its script, before any other step, so a command already sent finds it gone; the one thing a command in flight can still do is run in the moments before that removal arrives, and it never runs after the bound.

4. The copy is the copy command (`document.execCommand("copy")`) run in that same document's isolated world, in the evaluation that makes the last check above, started with the person's gesture.
   No copy is a separate native command after a snapshot, and no page-readable marker is used.
   A task key (INA-32, as `TASK_KEY_EXACT` in `src/shared/taskKeys.ts` spells it) copies whole on a double-click; the script joins the word pieces the browser's segmenter finds, never a split on spaces.
   Only a lone double-click that landed in part of such a key widens, and only inside that last step, which first checks again, with the shared task-key matcher and its surrounding-text boundaries, that the very key found at the release still stands at the same range and that the words standing lie inside it: any other double-click, including on `hello-world` or `INA-32-draft`, keeps the selection the browser made, trailing space included, and the clipboard holds what Ctrl+C would.
   With the switch on, a click on a linked key (a card's, or one the window draws) opens the task after a double-click's wait, and a double-click on the same link opens nothing and copies the key; clicks on two links to one task do not cancel each other, and a deferred open runs only while its frame, task and admission still stand and the card or record in front is still the one the click was made on.
   Enter on a key the window draws opens at once, and with the switch off a click opens at once.
   A key in a card's body arrives through the pinned bridge message, which does not say click or Enter, so the window's main process, which hears every left press (with its click count and spot) and every key first, answers the newest of them (`inf:copy-on-select:input`).
   No press on the key, or a key after the newest press, opens at once; a single click waits as long as this computer's own double-click setting allows (read by the window's main process from the system: the Mac's mouse preference, Windows' `DoubleClickSpeed`, GNOME's `double-click`; half a second where it says none) and a moment more for the second press to arrive, and then opens unless a press of two clicks landed on the same spot meanwhile, whatever other presses came between.
   A drawn link waits the same time, learned from the window at its first click and refreshed at each.
   At dispatch the open checks the application view and card shown, that this window holds focus, and that an app-drawn link is still drawn with the same key; for a frame it also checks that the frame holds focus, still shows the page the click was made in, that the frame's controller still holds the very document that sent the click, and that the very element under the press, which the window marked in the document that reported the newest trusted release as the click began, is still attached there with its key.
   A document that cannot answer in time, or a link replaced by another carrying the same key, opens nothing.
   A link the card removed or replaced while the click waited opens nothing, and so does an unanswered check; the person clicks again.
   For a frame's key, only presses on the place the key last rested under the pointer count as its clicks; a press inside a card's frame is told in the frame's own coordinates, so the place is kept in both the window's and the frame's, and the window keeps it past the gesture that lets the key go, since the bridge lets a key go at the press, before the click's own message, so a double-click on the next link along cancels nothing; with no resting place known, the newest presses stand in.
   Limit: the frame's place is matched by position only, so a press in another frame or the window at the same coordinates inside the wait counts as this link's.
   The element is marked in the document of the newest trusted release at the click, so a release another document reports between the press and the mark marks nothing and the click opens nothing.
   A drawn link counts its own click's `detail`, so only a second click on the same link cancels the first.
   Each script holds a lease the window renews every few seconds while its channel stands; a renewal walk that was overtaken by a newer one, or by the switch turning off, sends nothing more, and a renewal installs the script again where it is missing and opens the way for the reports of a frame whose binding failed.
   One renewal walk runs at a time; a newer one replaces it once it has outlived half a lease, so a stalled renderer adds at most one walk per half lease.
   If the channel drops unexpectedly, the scripts it left do nothing once the lease runs out (they neither sample nor lay out fields), and take themselves out, listeners and kept selection included, a lease later (switching off removes the script at once; retirement is only what happens to a script the window can no longer reach), turning the switch off enrols no new reader to clean up and takes the channel's own steps only within a bound, and the next press starts a fresh reader whose script replaces the old.

The page cannot forge what the script reports, because it runs in a world the page does not share.
What authorizes a copy is that attribution; an ordinary native copy handler of the page still runs once the copy is authorized, as it does for ⌘C, and runs not at all when nothing was selected by the pointer.
A field whose text a page changes while the person presses in it, or whose selection a page sets to other offsets than the pointer's, copies nothing.
A field laid out in a way the copy cannot reproduce (vertical writing, a transformed field) is refused rather than guessed.
A copy with nothing selected would still fire the page's copy event, which copies the picture in the viewer, so the copy runs only after the attribution above says the pointer selected words.

Each window holds one saved bit, taken from its preferences when it opens and kept by their subscription, so a press never reads the whole look.
Each start and stop of the reader begins a new generation, and the last switch state asked for wins: a start queued behind a close never attaches after a later stop, and each enrolment step, and each step that opens the way for a document's report, first checks its generation, so a late one sends nothing beyond the step already sent.
A frame that appears while the switch is off is only let run, a frame whose enrolment stalls is let run after a bound and is never left undrawn, and a frame that failed half way is still cleaned.
Turning the switch off from Settings first pauses every window's follower (`inf:copy-on-select:pause`): it stops accepting releases, takes the script out of the document a copy is on its way to and detaches, and only then does Settings show Off and save it.
A pause that fails keeps Settings On with the reason and resumes the follower; so does a refused save; the saved look ends the pause.
Each turn-off holds its own pause (Settings, a paired window, the window's own program, a command), and a refused one gives back only its own: another turn-off still waiting keeps copying stopped.
Every route that turns the switch off waits for the same settling before it confirms Off: the core's write of the look waits for the windows of its own program through the gate the app hands it (`copying` in the core's options), a first mate a command started waits for the window beside it, a program of its own, by asking it over the existing own-window request (`copy-on-select`, `docs/run.md`), and a window paired to another computer's first mate does the same before it answers an asked or Settings turn-off, so the first mate's readback and Activity line follow it; a refused settling keeps the switch On, resumes copying and answers with the refusal.
A command's process hands its core no gate of its own, so the window's answer is the only settling it waits for; with no window ever open, or one that said it was quitting, nothing copies and it confirms at once; a window that does not answer within three seconds, well past a copy's own bound (150 ms), refuses the turn-off with the reason and the switch stays On, and the core forgets that ask, so a late answer changes nothing.
A window that quits says so first (`inf:own-window:leaving`), so the core tells that exit from a connection that dropped unannounced: after an exit nothing copies and a turn-off is confirmed at once, and after a drop the window may still copy with the choice it last had, so a turn-off is refused with the reason until the window is back.
Each turn-off carries its own transaction id, so a resume gives back only its own stop and a stop that arrives after its resume pauses nothing; a window's next welcome gives back every stop whose resume never arrived.
Turning the switch off stops reading at once, tells every document to remove its script for a moment of at most a third of a second, and detaches the channel whatever a stalled page answers; turning it on again installs a fresh script; a channel that drops while the switch is on is taken up again at the next press.
A frame is bound once: only after it resumed, by one owned attempt per frame; an attempt that outlives its bound is retired before the next begins, and a stop retires every attempt, so a late step of a stalled binding never sends.

The same hook follows the main window, a window controlling another computer's first mate, and the Mac card overlay.
The overlay is given the switch by `startCardOverlay`.
A task's browser is a picture of another browser and is not followed.
The iPhone and iPad app is not followed either.

## The saved setting

`appearance.copyOnSelect` is kept in a settings row of its own, `copy-on-select`, only while on (`docs/saved-data-compatibility.md`).
The first mate switches it with the `copy-on-select` line (`src/shared/appearanceActions.ts`), as Settings does; each computer's window has its own.
A window controlling another computer's first mate does not take the other computer's choice and never saves it in its look; it keeps its own in a small file of its own, `copy-on-select.json`, that an older build ignores and that outlasts a restart.
The window opened beside a first mate on the same computer follows that computer's saved choice once the first mate has welcomed it.
Beside a first mate from before the change it is sent no such field, the window keeps its own choice in the same small file, marked as not yet given, and that choice goes to the first mate through `inf:settings:copy-on-select:set`, which changes only that field of the look the first mate holds, in a turn of the settings queue so a write already waiting lands first, once an update lets it keep it, even if the window was started again meanwhile.
The first mate's answer settles exactly that choice and nothing else does: another setting saved meanwhile leaves it waiting.
Writes that do not name the switch (crew grouping, the Settings save of another look, the size command, the first mate's other look lines and a paired window's `setAppearance`) leave it as saved; only an explicit true or false changes it.
A panel reads the choice as `{ on }` through `settings.current`; it cannot change it.
It is listed by the `copy-on-select` contract change, so a view without the change is not sent it.
