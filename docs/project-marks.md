# A project's mark

A project may have a mark: a color, an emoji or both, chosen by the person so its cards are told apart from other projects' at a glance.
Nothing in the app acts on a mark, and a project with none looks as it always did.

## What it draws

- **Color.**
  A small rounded box behind the project's letters alone, `CAP` in `CAP-839`.
  It is one of eight named colors (`PROJECT_COLORS`,
  `src/shared/projectMarks.ts`),
  each a tint of its hue in `src/renderer/src/design/core/projectMark.css`;
  the letters keep `--fg-1`,
  which reads at least 4.5:1 on every tint in both themes.
- **Emoji.**
  One emoji beside the key, left of it, right of it or on both sides; a new one starts on the right.
  It stands outside the key's links, and a screen reader passes over it, so the key is read as it is without a mark.
  A key runs left to right in every language, so left and right mean the same side in all of them.

## Where it draws

`useProjectMark` (`src/renderer/src/app/useProjectMark.ts`) reads each project's mark from the board,
by project and never by the key's letters,
since a task moved to another project keeps its old key.
These places draw it:

- a card's head, on its task's key, and on the project parts of a first mate card's head;
- a task record's head;
- a row of the Cards list;
- a past card's strip,
  however long ago its task closed:
  a task the board no longer lists is read by its exact key (`taskKeyIndex`),
  again after a repository changes projects,
  and its mark drawn only when that is the task the card was about;
- the heading of the project's page in Settings.

A key among words, in Activity, on the Tasks panel or on the board draws none, and neither do the iPhone, iPad and Android apps.

## Choosing it

The project's page in Settings → Projects has a Color row and an Emoji row (`src/renderer/src/settings/ProjectMarks.tsx`), and each choice saves as it is made.
The emoji's form takes one typed emoji or a press on one of a few common ones, and refuses anything that is not exactly one emoji (`oneEmoji`), saving nothing.
A choice shows in its row at once, over the mark the board carries.
The answer names the first board that carries the change (`seq`), and the row holds the choice until that board or a later one is read, so a board built before the change never takes it back.
The heading and every key draw the board's mark alone, so they never show a choice that was not saved.
The row holds only the part chosen, so a change another window makes to the other part shows beside it.
Both rows work from the keyboard: the arrows move along the colors and the sides, Enter saves the emoji typed, and Escape puts its form away without leaving the page.

The first mate changes a mark when asked, through the catalog line `project-mark` (`src/shared/markAction.ts`), and a panel granted that line may too.
Settings, the first mate and a panel send the same request, `inf:projects:mark`: a part it names is set, a part given as null is taken away, and a part it leaves out stays.
Taking the emoji away takes its side with it.

Find a setting lists the rows of a project of one repository as "{project}, color and emoji" and lands on its colors; a project of several is found by its Whole project tab, which holds them.
A paired browser too narrow for the wide window's Settings (`docs/browser-door.md`,
"On a phone's screen") draws the same two rows at the foot of each repository's page,
under the project's name when it holds several repositories.
They follow the repository when another window moves it to another project,
and they wait while the first mate's computer takes no changes.

Scratch and the personal workspace take no mark, since neither has these rows.

## Keeping it

The mark is three columns on the project's own row (`docs/saved-data/project-marks.md`), written by `ProjectStore` alone.
It is the project's, not a computer's, so every window on the same first mate shows it.
A window on a newer version than the first mate's computer says to update that computer instead of sending a change it cannot keep (`src/main/view/olderHomeRefusal.ts`).
The task export carries it: a project an import brings in arrives with its mark, and one already on the computer keeps the mark it has there, or none.
