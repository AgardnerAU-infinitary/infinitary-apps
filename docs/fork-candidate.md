# The fork candidate

The fork, `AgardnerAU-infinitary/infinitary-apps`, runs its own fixes on top of the maintainers' code.
Its default branch is never a build input: it lags upstream main and holds no commit of its own.
`scripts/fork/candidate.ts` builds and checks a candidate from the maintainers' main, and `fork/patch-register.json` lists what to replay onto it.
The script needs only Node and git, so it runs from any checkout, however far behind.

## The register

Each patch has an id, a title, an owner, a status, an upstream pull request link, dependencies, and the tests that own its behaviour.
A patch's commits are the range `base..head`, both full SHAs, and are replayed in register order.
A dependency is listed before the patch that needs it.

| Status | Meaning |
| --- | --- |
| `candidate` | Replayed onto every candidate. |
| `blocked` | Its range conflicts with the pinned upstream. Its owner repairs the contribution; the build omits it until the range applies cleanly. |
| `held` | No published range. It never enters a build. |
| `upstreamed` | Kept only as the removal example; never replayed. |

The register never changes a contribution branch.

## Building and the gate

`build` starts a scratch worktree on the exact upstream SHA and cherry-picks each candidate's range.
A conflict stops the build, names the patch, its owner and the conflicting files, and writes no branch.
`--publish true` stores the result as a new local branch; an existing name is refused and nothing is pushed.
The record holds the upstream SHA, the source SHA, the tree and a digest of the register.

`verify` rejects a candidate when:

- its source SHA is not the one the approval names;
- its base is the fork default branch or older;
- it does not descend from the pinned upstream commit, or more commits sit above upstream than the register accounts for;
- the register changed after the build;
- rebuilding the approved list on that base gives a different tree.

`recheck` reports how far upstream main moved since the pinned base and holds when the new commits touch a file a patch changes.

## Dropping an upstreamed patch

`removal` classifies each patch against a pinned upstream.
`merged` means its head is an ancestor of upstream.
`equivalent` means every commit has a matching patch in upstream, as `git cherry` reads it, which covers a rewritten or squashed adoption.
`partial` leaves the commits upstream lacks as the residual to keep.
A merged or equivalent patch is omitted from the next build only after its behaviour tests pass in a candidate built without it (`behaviour`).
A closed or approved pull request alone is not proof.
Earlier releases stay as they are.
