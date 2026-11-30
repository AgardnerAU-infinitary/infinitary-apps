# Copy on select

Settings → Appearance has a Copy on select switch, off by default.
With it on, letting go of the pointer after selecting words copies them as ⌘C or Ctrl+C would, formatting included, and shows nothing.

## What copies

- A drag across words that changed what is selected.
- A double-click on a word and a triple-click on a paragraph.
- Words selected inside a field the person types in.
  Pasting over such a selection puts the same words back.

A card's or panel's own words are not copied automatically: a frame that can select text itself gets regular Copy (⌘C or Ctrl+C), since the window cannot tell its selection from the person's.
Never copied: a click with nothing selected, a drag that leaves the earlier selection as it was (a panel, a card's edge or a file chip moved), a password field, and a selection made with the keyboard.
A double-click on the picture viewer's picture selects no words, so it copies nothing and runs no copy handler.

## How it works

`followCopyOnSelect` (`src/main/copyOnSelect.ts`) listens to each window's `before-mouse-event`, which hears only the person's own presses, so a card's script cannot start a copy.
Card bodies run in sandboxed frames the window never reads, so the frame bridge, its hash and the frame's content policy stay as they are.

1. While the switch is on, the window attaches Chromium's debugging channel to itself and loads a small script into an isolated world of its own top document before the page's own scripts run, replacing any copy a failed removal left behind.
   The script installs only in the top document, and no frame is attached, so a card's or panel's frame is never read; a target that attaches anyway is only let run and let go.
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
   With the switch on, a click on a key the window draws (a card's title, a record) opens the task after a double-click's wait, and a double-click on the same link opens nothing and copies the key; clicks on two links to one task do not cancel each other.
   Enter on such a key opens at once, and with the switch off a click opens at once.
   The wait is as long as this computer's own double-click setting allows (read by the window's main process from the system: the Mac's mouse preference, Windows' `DoubleClickSpeed`, GNOME's `double-click`; half a second where it says none) and a moment more for the second press to arrive, learned from the window at its first click and refreshed at each (`inf:copy-on-select:input`).
   At dispatch the open checks the application view and card shown, that this window holds focus, and that the link is still drawn with the same key.
   A drawn link counts its own click's `detail`, so only a second click on the same link cancels the first.
   A key in a card's or record's frame opens as before: a click opens at once and a double-click copies nothing, since that frame gets regular Copy.
   Each script holds a lease the window renews every few seconds while its channel stands; a renewal walk that was overtaken by a newer one, or by the switch turning off, sends nothing more, and a renewal installs the script again where it is missing; the way for the document's report is opened once, when the channel opens, and a root that cannot be given it is given up on.
   One renewal walk runs at a time; a newer one replaces it once it has outlived half a lease, so a stalled renderer adds at most one walk per half lease.
   If the channel drops unexpectedly, the scripts it left do nothing once the lease runs out (they neither sample nor lay out fields), and take themselves out, listeners and kept selection included, a lease later (switching off removes the script at once; retirement is only what happens to a script the window can no longer reach), turning the switch off enrols no new reader to clean up and takes the channel's own steps only within a bound, and the window looks again every half second while the switch is on, takes the debugger up as soon as no other owner holds it (never competing with one), and starts a fresh reader whose script replaces the old, so the next drag already has its press baseline; a press starts the same recovery if that look has not yet.

The page cannot forge what the script reports, because it runs in a world the page does not share.
What authorizes a copy is that attribution; an ordinary native copy handler of the page still runs once the copy is authorized, as it does for ⌘C, and runs not at all when nothing was selected by the pointer.
A field whose text a page changes while the person presses in it, or whose selection a page sets to other offsets than the pointer's, copies nothing.
A field laid out in a way the copy cannot reproduce (vertical writing, a transformed field) is refused rather than guessed.
A copy with nothing selected would still fire the page's copy event, which copies the picture in the viewer, so the copy runs only after the attribution above says the pointer selected words.

Each window holds one saved bit, taken from its preferences when it opens and kept by their subscription, so a press never reads the whole look.
Each start and stop of the reader begins a new generation, and the last switch state asked for wins: a start queued behind a close never attaches after a later stop, and each enrolment step, and each step that opens the way for a document's report, first checks its generation, so a late one sends nothing beyond the step already sent.
Turning the switch off from Settings first pauses every window's follower (`inf:copy-on-select:pause`): it stops accepting releases, takes the script out of the document a copy is on its way to and detaches, and only then does Settings show Off and save it.
A pause that fails keeps Settings On with the reason and resumes the follower; so does a refused save.
A save publishes its result before its writer gives back its own pause, and publishing a look alone gives back none.
Each turn-off holds its own pause (Settings, a paired window, the window's own program, a command), and a refused one gives back only its own: another turn-off still waiting keeps copying stopped.
Settings and a paired window take their switch choices one at a time, from the pause to the end of the save, and an On waits behind a turn-off still saving, so the choice made last is the one that stays.
A Settings page that closes, crashes or reloads before it hands its save over gives its pause back; a save already handed over keeps its own stop to its end: the core's, or, beside a first mate from before the setting that cannot hold one, the window's own.
Every route that turns the switch off waits for the same settling before it confirms Off: the core's write of the look waits for the windows of its own program through the gate the app hands it (`copying` in the core's options), a first mate a command started waits for the window beside it, a program of its own, by asking it over the existing own-window request (`copy-on-select`, `docs/run.md`), and a window paired to another computer's first mate does the same before it answers an asked or Settings turn-off, so the first mate's readback and Activity line follow it; a refused settling keeps the switch On, resumes copying and answers with the refusal.
A command's process hands its core no gate of its own, so the window's answer is the only settling it waits for; with no window ever registered, or with one that said it was quitting, nothing copies and it confirms at once, because a window copies nothing from the moment it opens until its first welcome applies the first mate's current look, and pauses its own copies the moment a welcomed connection to its command closes, even one dialed again at once, and holds that pause until a welcome applies the first mate's current look (a command's unregistered window is never taken to be absent: it stopped itself); a window that does not answer within three seconds, well past a copy's own bound (150 ms), refuses the turn-off with the reason and the switch stays On, and the core forgets that ask, so a late answer changes nothing.
A command that restarted cannot tell a window it has not yet heard from from no window: such a window has already paused its own copies when its connection closed, so only a Copy it dispatched before that pause, bounded by its 150 ms life, can still land after Off is confirmed.
A window that quits says so first (`inf:own-window:leaving`), so the core tells that exit from a connection that dropped unannounced: after an exit nothing copies and a turn-off is confirmed at once, and after a drop the window may still copy with the choice it last had, so a turn-off is refused with the reason until the window is back.
Each turn-off carries its own transaction id, and the core keeps only the live one, since the write is serialized; a resume gives back only its own stop and a stop that arrives after its resume pauses nothing.
A window that opens while a lifecycle hold (link, leave or quit) is in force starts under it; a turn-off belongs to its own save: a window that opens during the save starts under it, and it ends at that save's own success or refusal, with or without windows, whatever another Off snapshot says.
A window stays paused from its construction until its first welcome applies the first mate's look; the welcome gives back the stops that came before it and never a newer one.
A window's next welcome gives back the stops it held before that connection, but only after the first mate's current look is applied, so none brings back a stale On, and never a stop the new connection issued since.
A window that quits first stops its own copies, then says it is leaving, and the quit waits for both, so a confirmed exit means nothing copies.
A window that leaves for another first mate settles its copies the same way before the command stops and keeps that pause, and the stops its command left, until the next mode's look is applied (which also gives back the lost-connection hold of the command it left), so its cached On never copies in between and the mode that follows keeps its own saved choice.
A welcome reads the look again for as long as a push came while it read, so an older On never replaces a newer Off.
The script is read, renewed and cleaned in a target's own document only; a frame inside it is never enrolled.
Turning the switch off stops reading at once, tells every document to remove its script for a moment of at most a third of a second, and detaches the channel whatever a stalled page answers; turning it on again installs a fresh script; a channel that drops while the switch is on is taken up again as soon as the debugger is free, and at the next press if that has not happened yet.

The same hook follows the main window, a window controlling another computer's first mate, and the card overlay on a Mac and on a Windows x64 PC.
The overlay is given the switch by `startCardOverlay`; a Windows PC on Arm has no overlay yet (`docs/card-overlay.md`).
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
