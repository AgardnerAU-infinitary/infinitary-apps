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
