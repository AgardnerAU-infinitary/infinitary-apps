# The fork candidate

The fork, `AgardnerAU-infinitary/infinitary-apps`, runs its own fixes on top of the maintainers' code.
Its default branch is never a build input: it lags upstream main, and the candidate builds from upstream main and the register alone.
The tooling that builds, rehearses and releases a candidate lives on the fork's `fleet/integration` branch, the tool checkout every command here runs from; the candidate it builds is a separate checkout and holds no fork scripts.
The patches the fork replays live in the register and on their own branches.
`scripts/fork/candidate.ts` builds and checks a candidate from the maintainers' main, and `fork/patch-register.json` lists what to replay onto it.
The script needs only Node and git.
A clean checkout gets the exact contribution and repair commits with `retrieve` before it builds.

## The register

Each patch has an id, a title, an owner, a status, an upstream pull request link (or, for a change of the fork's own, its fork branch), dependencies, and the tests that own its behaviour.
A patch's commits are the range `base..head`, both full SHAs, and are replayed in register order.
A partial adoption lists the commits that remain as an explicit `commits` list instead.
A contribution that conflicts with upstream main gets a fork-only `repair`: the repaired range, the one upstream commit it applies on, the contribution head it repairs and a branch name.
A build on any other base stops with `repair-stale`.
The contribution's own pull request and branch stay as they are.
A change of the fork's own, which has no contribution upstream, names the fork branch that holds it as `fork` instead of an upstream link; that branch's name is `fleet-fix/` and one more step of letters, digits, dots, dashes and underscores, its patch id holds only lowercase letters, digits and dashes, and a patch with `fork` has no `repair`.
Unlike a repair it is valid on any base it replays onto without a conflict.
A dependency is listed before the patch that needs it.

| Status | Meaning |
| --- | --- |
| `candidate` | Replayed onto every candidate. |
| `blocked` | Its range conflicts with the pinned upstream. Every build stops and names it until its owner repairs it; a blocked patch is never skipped. |
| `held` | No published range. It never enters a build. |
| `upstreamed` | Kept only as the removal example; never replayed. |

The register never changes a contribution branch.

## Building and the gate

Every command except `retrieve` and `retrieve-source` first fetches upstream main from the maintainers' repository into a ref of its own, reads its SHA once, deletes the ref and passes that SHA through the whole command; no shared ref is left behind.
`retrieve` fetches each contribution's `refs/pull/N/head` from upstream, and each repair branch and each branch of the fork's own changes from the fork, then checks that every range resolves.
A fork branch must still hold its patch's pinned head, and the pinned base must be an ancestor of that head, or `retrieve` stops.
A new candidate starts on exactly the fetched upstream main tip; an older ancestor is refused.
Only the checks that replay an approved candidate name an older base, and they say so.
`build` starts a scratch worktree on that SHA and cherry-picks each candidate's commits one at a time, recording the tree after each.
A blocked patch, a stale repair, a patch labelled `upstreamed` that upstream does not hold, or a conflict stops the build, names the patch, its owner and the reason, and writes no branch.
A patch's dependency must be replayed in the same build or proved upstream; a held or blocked prerequisite stops the dependent (`dependency-missing`).
A patch with an explicit `commits` list must list the whole residual upstream lacks, in series order; a shorter or empty list, or a `base..head` range with no commits, stops the build (`residual-incomplete`), and a patch upstream holds entirely is labelled `upstreamed` so its proof runs.
`--publish true` stores the result as a new local branch; an existing name is refused and nothing is pushed.
The record holds the upstream SHA, the upstream main tip it was read from, the source SHA, the tree, the omitted patches and a digest of the register.

`verify` rejects a candidate when:

- its source SHA is not the one the approval names;
- its base is not on upstream main, or is the fork default branch or older;
- it does not descend from the pinned upstream commit;
- the register changed after the build;
- the record's upstream tip is not the base it was built on;
- the record's tree, patch ranges and commit counts differ from the rebuilt candidate's;
- a commit above upstream has more than one parent;
- replaying the approved commits on that base gives a different tree after any single commit, or a different final tree, or a different omitted list.

## Rechecking before promotion

The fetched tip is read once and its SHA is passed through the whole command.

`recheck` reports how far upstream main moved since the pinned base.
It holds when a repair's base is no longer the tip, or when the new commits touch a file a patch changes or one its behaviour tests name.
Any other movement reads as `lagging`, and the candidate is rebuilt on the new tip.

## Dropping an upstreamed patch

`removal` classifies the patch's original commits one by one against upstream.
A commit is adopted when it is an ancestor of upstream or `git cherry` finds a commit with the same patch.
`merged` and `equivalent` mean every commit is adopted, `partial` leaves the rest as the residual in series order, and `retain` means none is.
A squashed or heavily rewritten adoption has no match and reads as `retain`, for its owner to settle by hand.
A patch whose behaviour test is a package check rather than a vitest file, such as `fork-fedora-upgrade-command`'s `scripts/check-linux-package.sh`, stays in every candidate until the gate can bind package proof: `behaviour` writes only vitest proof and `handoff` omits a patch only with a bound pass of every registered test file, so `handoff` refuses to omit it, and labelling it `upstreamed` by hand overrides nothing.
`build` omits an `upstreamed` patch only when the removal proof clears it.
`behaviour` then runs its tests in a clean checkout of a verified candidate that does not carry it, and writes a run bound to the candidate source, the upstream SHA, the patch and the test files.
`behaviour` runs every registered test file and keeps the files vitest reports as passed that ran at least one case and failed none; a file whose cases were all skipped is not a pass.
`handoff` accepts a candidate only when it still passes the gate, upstream main has not moved past its base, and each omitted patch has a passing bound run that covers exactly its registered test files.
A closed or approved pull request alone is not proof.
Earlier releases stay as they are.

## Handing the approved source on

A rehearsal tests the approved source itself, because a fresh replay need not give the same SHA.
After approval the source is pushed to a branch of the fork that is not a default branch, and `retrieve-source --ref refs/heads/<branch> --approved <sha>` needs no register and fetches it into a clean checkout and takes only a full `refs/heads/` branch ref, keeps its local pin only after the fetched SHA matches, and refuses a ref that names another commit or a default branch.
Its inputs come separately: `retrieve` fetches the contribution, repair and fork commits, and `build` replays them only for a new candidate.

## What proves a repair

A fork-only repair or a change of the fork's own is proved by the register's behaviour test files, the project's check on the repaired tree, and the journeys its change adds, which the branch requests by file as `docs/testing.md` describes ("What a task branch requests").
A single local journey pass shows the repair works; it does not replace that request.

## Nightly catch-up

`scripts/fork/nightly.ts run --state <folder>` keeps the fork current with upstream main and does nothing else.
It runs from the tool checkout on one computer that has Node, git, pnpm and network access to install the candidate's Playwright Chromium browser.
The Fedora package check also needs local rootless podman, the `localhost/inf4-build:1` image, Xvfb, `xvfb-run` and `xauth`.
The temporary folder needs enough free space for a full dependency install.
If the default temporary folder is too small, set `TMPDIR`, `TMP` and `TEMP` to an existing writable disk folder with enough space before starting the nightly, for example `TMPDIR=/path/to/disk/tmp TMP=/path/to/disk/tmp TEMP=/path/to/disk/tmp node scripts/fork/nightly.ts run --state <folder>`.
It never signs, notarizes, publishes, pushes or opens a pull request, and it never skips a blocked patch.
Use the same lasting state folder outside the working copy for every night.
The state folder holds `last.json` (the last candidate's record), `summary.json` (a quiet night overwrites it, so every other night's copy stays in `summaries/`), the working `register.json` and `mac-patch.json`, and a `lock` folder that stops a second run at once.
On the first run, pass `--since <sha>` with the base to measure from.

One run:

1. Reads upstream main's tip once.
   If it equals the base of the last candidate in `last.json`, it writes a `quiet` summary and ends.
2. Runs `retrieve`, then the removal proof for every patch on the tip, reading each patch's registered range.
3. Marks a patch upstream adopted (`merged` or `equivalent`) as `upstreamed` in the working register in the state folder, which is the only register it edits.
   A patch whose behaviour requires a package check stays in the candidate until package proof can bind to its removal.
4. Replays each stale repair (`pr-477-waiting-tasks` and the Mac team patch in `fork/mac-patch.json`) onto the tip in a scratch worktree, keeping the result under `refs/fork/rebuilt/<patch>/<tip>`.
   A conflict stops the run, names the patch, its owner and the files, and the nightly never resolves it.
5. Builds without publishing, then runs `verify`.
   The last candidate record is written only after the gates finish, so an interrupted run is tried again the next night.
6. Gates every patch: after the candidate's frozen install, install its Playwright Chromium shell in a browser folder under the state folder and use it for the gates.
   A browser install failure is a setup failure and leaves the last candidate record unwritten.
   Run a carried patch's registered vitest files on the candidate (a file counts only with a passing case and none failing); an adopted patch through `behaviour` on the candidate without it; the Mac patch's files on the tip with it; the Fedora package check on the candidate's own x64 packages in the Fedora container, or `not run: needs Linux containers` where there is no local rootless podman.
7. Writes `summary.json`: `status` (`quiet`, `ready` or `attention`), the tip, the newest upstream tag, commits since the last base, the proposed fork version (the tag's alpha number plus 1000), each patch's outcome, owner and gate, the Mac patch outcome and gate, the verify result, pull requests whose head moved past the register's pin, and the patch that stopped the run.

The exit code is 0 for `quiet` and `ready` and 2 for `attention`.
Exit code 1 can mean another process holds the state lock or the runner could not complete its error handling.
On exit code 1, raise the nightly card with the runner's error line and do not read `summary.json`.
A `not run` Fedora check is not a pass, so the run reads `attention`.

### The crewmate's instructions

1. Reserve the capacity the run needs, then run `node scripts/fork/nightly.ts run --state <folder>`.
   On exit code 1, raise the nightly card with the error line instead of reading `summary.json`.
   Otherwise read `summary.json`.
2. When `status` is `quiet`, end with no card.
3. Otherwise raise one card that replaces last night's card (reuse its id, `fork-nightly-catch-up`).
   It opens with the new upstream tip and version, then lists each patch with its owner, whether it replayed cleanly, was rebuilt, conflicted or was adopted upstream, and its gate result, the Mac patch, the verify result and the Fedora check.
4. When `status` is `ready`, the default button is `Go: build, sign and publish`.
   When it is `attention` because a patch conflicted or failed, the default is `Start the repair for <patch>`, naming that patch and its owner.
   When the open item is a setup failure or a check that did not run, the default is `Not now`, since no patch is known to need repair.
5. Never sign, notarize, publish, push or open a pull request.
   A Go is the captain's click and starts the release steps, which use the signing material through Secrets.
