# The quick check before a push

`pnpm check:quick` (`scripts/check-quick.ts`) runs before each push.
It settles the rules that take seconds and that pushes have failed their code checks on, so a second push is not spent on them.
It is not the push's proof: that stays the branch check's code checks on GitHub (`docs/testing.md`, "A push's proof").
It runs no typecheck and no test, takes no place in the heavy-run line, and a CI-mode computer runs it too.

It measures from the change's base, as `pnpm check:changed` does (`changeBase`).
First it fixes what a tool can,
one step at a time:
the catalog layout and the message files (`generate-messages.ts`),
long docs lines (`reflow-docs.ts --write`) and Biome's safe fixes on the changed files.
Then, side by side, it rewrites the generated phone files whose generator reads a changed file, and runs:
the release note check (`release-notes-change.sh`,
once the branch has a commit),
the size headroom,
the pages that grow by files,
words typed into the code instead of the catalog on the computer and the phone,
and phone files with no owning part.

It exits 1 when a rule is still broken, naming it, or when it changed a file, naming each one: commit them and push.

## Which phone generators run

Each of the six phone generators has the paths it reads in `scripts/check-quick.ts`.
The card generator is the slowest,
so it runs on the files its hosts are built from,
as it records them in `scripts/phone-card-modules.generated.json`,
with the catalog,
the card runtime,
the fonts and the frame styles.
A file its bundler reads and then drops whole, which that record leaves out, does not run it.
A generator that starts reading a new folder needs that folder added, or the branch check is the first to see its files out of date.

## How long it takes

A change that no phone generator reads took 7 seconds on a busy MacBook Pro.
A change that every phone generator reads, such as one to `package.json`, took 34 to 40 seconds on a busy MacBook Pro.
