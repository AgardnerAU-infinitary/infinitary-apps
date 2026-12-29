# Another user's tasks and the other computers

A task on a computer that runs as another user on the home's own Mac reads files on two computers:
its own,
with its own tools,
and the home,
as that user (`docs/files.md`,
"Another user on this Mac").
Files on every other computer are closed to it, another user on the same Mac included.

- `ls` and `get` are refused alike, in words that say to report what the task needs with `needs_firstmate`, so the first mate gets it.
- The bare command shows each of those computers as `closed to this task`, whatever its reach.
- `FileRouter.reachOf` (`src/core/files/fileRouter.ts`) is the one owner of which computers a task may read.
  The home decides it before it asks a computer for anything, so it holds whatever version that computer runs and whether or not it is in reach.

## Tests

- `src/core/files/fileRouter.test.ts`:
  the computers each task is shown as open or closed,
  and a bounded check over every pair of a task's computer and a file's,
  each reach a computer can have,
  and both commands:
  a closed computer is asked for nothing and nothing is delivered or noted,
  and every other task keeps its reach.
