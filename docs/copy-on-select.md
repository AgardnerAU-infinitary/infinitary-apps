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

1. A left press reads each frame's count of selections the person's gestures made, and records the point and click count.
   A second or third click takes the previous click's release as its baseline, because it selects as it lands.
2. The release reads them again, with the words selected in the focused frame.
   It copies when the focused frame made a new selection since the press, so the same words selected again count and an old selection a focus move left behind does not, the selection holds words, and either a second or third click ended the gesture or the pointer moved a few pixels.
3. The copy is `webContents.copy()`, the Edit menu's copy.

The main frame is read by a script in an isolated world that counts only trusted selection events; a card's body is a sandboxed frame Electron gives no isolated world, so it is read in its own world.
The script returns a field's selected text or the document's selection, and nothing for a password field.
`webContents.copy()` alone is not enough: with nothing selected it still fires the page's copy event, which copies the picture in the viewer.

The same hook follows the main window, a window controlling another computer's first mate, and the Mac card overlay.
The overlay is given the switch by `startCardOverlay`.
A task's browser is a picture of another browser and is not followed.
The iPhone and iPad app is not followed either.

## The saved setting

`appearance.copyOnSelect` is kept in a settings row of its own, `copy-on-select`, only while on (`docs/saved-data-compatibility.md`).
The first mate switches it with the `copy-on-select` line (`src/shared/appearanceActions.ts`), as Settings does; each computer's window has its own.
A window controlling another computer's first mate does not take the other computer's choice, never saves it in its look, and holds its own for that run.
It is listed by the `copy-on-select` contract change, so a view without the change is not sent it.
