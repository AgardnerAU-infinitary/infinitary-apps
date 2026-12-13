# The fork candidate

The fork, `AgardnerAU-infinitary/infinitary-apps`, runs its own fixes on top of the maintainers' code.
Its default branch is never a build input: it lags upstream main and holds no commit of its own.
`scripts/fork/candidate.ts` builds and checks a candidate from the maintainers' main, and `fork/patch-register.json` lists what to replay onto it.
The script needs only Node and git.
A clean checkout gets the exact contribution and repair commits with `retrieve` before it builds.

## The register

Each patch has an id, a title, an owner, a status, an upstream pull request link, dependencies, and the tests that own its behaviour.
A patch's commits are the range `base..head`, both full SHAs, and are replayed in register order.
A partial adoption lists the commits that remain as an explicit `commits` list instead.
A contribution that conflicts with upstream main gets a fork-only `repair`: the repaired range, the one upstream commit it applies on, the contribution head it repairs and a branch name.
A build on any other base stops with `repair-stale`.
The contribution's own pull request and branch stay as they are.
A dependency is listed before the patch that needs it.

| Status | Meaning |
| --- | --- |
| `candidate` | Replayed onto every candidate. |
| `blocked` | Its range conflicts with the pinned upstream. Every build stops and names it until its owner repairs it; a blocked patch is never skipped. |
| `held` | No published range. It never enters a build. |
| `upstreamed` | Kept only as the removal example; never replayed. |

The register never changes a contribution branch.

## Building and the gate

Every command except `retrieve` first reads upstream main from the maintainers' repository into `refs/fork/upstream-main`.
`retrieve` fetches each contribution's `refs/pull/N/head` from upstream and each repair branch from the fork, then checks that every range resolves.
A new candidate starts on exactly the fetched upstream main tip; an older ancestor is refused.
Only the checks that replay an approved candidate name an older base, and they say so.
`build` starts a scratch worktree on that SHA and cherry-picks each candidate's commits one at a time, recording the tree after each.
A blocked patch, a stale repair, a patch labelled `upstreamed` that upstream does not hold, or a conflict stops the build, names the patch, its owner and the reason, and writes no branch.
`--publish true` stores the result as a new local branch; an existing name is refused and nothing is pushed.
The record holds the upstream SHA, the upstream main tip it was read from, the source SHA, the tree, the omitted patches and a digest of the register.

`verify` rejects a candidate when:

- its source SHA is not the one the approval names;
- its base is not on upstream main, or is the fork default branch or older;
- it does not descend from the pinned upstream commit;
- the register changed after the build;
- replaying the approved commits on that base gives a different tree after any single commit, or a different final tree, or a different omitted list.

## Rechecking before promotion

`recheck` reports how far upstream main moved since the pinned base.
It holds when a repair's base is no longer the tip, or when the new commits touch a file a patch changes or one its behaviour tests name.
Any other movement reads as `lagging`, and the candidate is rebuilt on the new tip.

## Dropping an upstreamed patch

`removal` classifies the patch's original commits one by one against upstream.
A commit is adopted when it is an ancestor of upstream or `git cherry` finds a commit with the same patch.
`merged` and `equivalent` mean every commit is adopted, `partial` leaves the rest as the residual in series order, and `retain` means none is.
A squashed or heavily rewritten adoption has no match and reads as `retain`, for its owner to settle by hand.
`build` omits an `upstreamed` patch only when the removal proof clears it.
`behaviour` then runs its tests in a clean checkout of a verified candidate that does not carry it, and writes a run bound to the candidate source, the upstream SHA, the patch and the test files.
`handoff` accepts a candidate only with one passing bound run for each omitted patch.
A closed or approved pull request alone is not proof.
Earlier releases stay as they are.
