# The fork candidate

The fork, `AgardnerAU-infinitary/infinitary-apps`, runs its own fixes on top of the maintainers' code.
Its default branch is never a build input: it lags upstream main and holds no commit of its own.
`scripts/fork/candidate.ts` builds and checks a candidate from the maintainers' main, and `fork/patch-register.json` lists what to replay onto it.
The script needs only Node and git, so it runs from any checkout, however far behind.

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

Every command first reads upstream main from the maintainers' repository into `refs/fork/upstream-main`.
A base, a recheck or a removal claim counts only when it is that history; a base on any other history is refused.
`build` starts a scratch worktree on the exact upstream SHA and cherry-picks each candidate's commits.
A blocked patch, a stale repair or a conflict stops the build, names the patch, its owner and the conflicting files, and writes no branch.
`--publish true` stores the result as a new local branch; an existing name is refused and nothing is pushed.
The record holds the upstream SHA, the upstream main tip it was read from, the source SHA, the tree and a digest of the register.

`verify` rejects a candidate when:

- its source SHA is not the one the approval names;
- its base is not on upstream main, or is the fork default branch or older;
- it does not descend from the pinned upstream commit;
- the commits above upstream are not the register's approved commits, counted and compared by subject in order from the register's own ranges, never from the record;
- the register changed after the build;
- rebuilding the approved list on that base gives a different tree.

`recheck` reports how far upstream main moved since the pinned base and holds when the new commits touch a file a patch changes.

## Dropping an upstreamed patch

`removal` classifies each patch against a pinned upstream.
`merged` means its head is an ancestor of upstream.
`equivalent` means every commit has a commit upstream with the same patch, as `git cherry` reads it.
A squashed or heavily rewritten adoption has no such match and reads as `retain`, for its owner to settle by hand.
`partial` leaves the commits upstream lacks as the residual; the register then replays them as the patch's `commits`.
A merged or equivalent patch is omitted from the next build only after `behaviour` passes its tests in a clean checkout of a verified candidate that does not carry it; the run names the candidate, its base and the patch.
`behaviour` refuses a candidate that fails the gate or still carries the patch, and a patch the removal proof does not clear.
A closed or approved pull request alone is not proof.
Earlier releases stay as they are.
