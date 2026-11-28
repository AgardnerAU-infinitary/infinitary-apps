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

1. While the switch is on, the window attaches Chromium's debugging channel to itself and loads a small script into an isolated world of every frame, a card's frame included, before the page's own scripts run.
   Only frames are enrolled; any other target the channel offers is let go.
   The script arms at the person's own left press (`isTrusted`), keeps where the pointer went down and came up, takes the selection as it stood at the first press of a click sequence, and counts the selection events the gesture makes through a second or third click.
2. A left release takes its press once, waits a moment and asks for the document that press armed.
   Only that document answers, and only if it holds focus itself, which is where native Copy acts; the first answer decides, and asking consumes its arming.
   The answer says whether the person's pointer made the selection: in a page, the words are exactly the span between where the pointer went down and came up (a drag), or lie in the block under a double-click or triple-click; in a field, the field is the one under the pointer.
   Words a card's own script selected, or changed while the pointer was down, are not that span, so they never copy.
   It copies when that holds and the gesture changed the selected range or field (compared as a range, not as text), or a second or third click selected the same words again, the selection holds words, and either a second or third click ended the gesture or the pointer moved a few pixels.
3. The release belongs to its own gesture (`Gesture`): a newer press, a key, the window losing focus, the switch turning off, the focused frame navigating or the window closing ends it.
   Just before the copy the same document is asked once more whether it still holds that press and focus, and the window, the switch and the gesture are checked again.
   A read that takes over half a second is dropped.
4. The copy is `webContents.copy()`, the Edit menu's copy.

The page cannot forge what the script reports, because it runs in a world the page does not share.
`webContents.copy()` alone is not enough: with nothing selected it still fires the page's copy event, which copies the picture in the viewer.

Each window holds one saved bit, taken from its preferences when it opens and kept by their subscription, so a press never reads the whole look.
Turning the switch off stops reading at once, tells every document to remove its script for a moment of at most a third of a second, and detaches the channel whatever a stalled page answers; turning it on again installs a fresh script; a channel that drops while the switch is on is taken up again at the next press.

The same hook follows the main window, a window controlling another computer's first mate, and the Mac card overlay.
The overlay is given the switch by `startCardOverlay`.
A task's browser is a picture of another browser and is not followed.
The iPhone and iPad app is not followed either.

## The saved setting

`appearance.copyOnSelect` is kept in a settings row of its own, `copy-on-select`, only while on (`docs/saved-data-compatibility.md`).
The first mate switches it with the `copy-on-select` line (`src/shared/appearanceActions.ts`), as Settings does; each computer's window has its own.
A window controlling another computer's first mate does not take the other computer's choice and never saves it in its look; it keeps its own in a small file of its own, `copy-on-select.json`, that an older build ignores and that outlasts a restart.
The window opened beside a first mate on the same computer follows that computer's saved choice once the first mate has welcomed it.
Beside a first mate from before the change it is sent no such field, the window keeps its own choice in the same small file, marked as not yet given, and that choice goes to the first mate, as that one field on top of the settings read just then, once an update lets it keep it, even if the window was started again meanwhile.
A panel reads the choice as `{ on }` through `settings.current`; it cannot change it.
It is listed by the `copy-on-select` contract change, so a view without the change is not sent it.
