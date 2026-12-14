# The fork update rehearsal

The fork rehearses its own releases before any live computer takes one.
`scripts/fork/rehearsal.ts` stages a signed release record, checks it, and drives the package updater of an approved source against the fork's download origin.
It needs only Node, git and python3, pushes nothing and holds no upstream credential.

## What the package updater trusts

The Ubuntu and Fedora updater (`packaging/linux/updater/infinitary-update`, `docs/linux-packages.md`, "Updates with no password") reads from one HTTPS origin written in when the package is built (`packaging/release-source.json`, `downloadBase`).
It installs only a newer version, only that version's package for the computer's chip and kind, and only bytes that match the SHA-256 the same origin publishes beside the package.
It checks no signature: the packages carry none, and the origin is its only trust root.
A package built with the fork's origin in `release-source.json` therefore verifies fork artifacts with no change to the updater, and reads nothing from the official origin.
The fork's build must carry that origin; the updater is reused as upstream wrote it.
The Mac app is different: it checks the publisher's Developer ID team against `packaging/release-identity.json`, so a fork Mac build needs the fork's own team there, which no rehearsal can supply without the person's signing material.

## The signed release record

The updater's origin check is not enough on its own, so the fork adds a check before anything is published to its origin.
A release record pins the release id, version, source commit, pinned upstream commit, the fork's origin, each artifact's name, platform, chip, kind, size and SHA-256, and the previous good release's id, version and record digest.
It is signed with an ed25519 key held by the fork's publisher, and `verify` trusts only the fingerprints it is given.
A throwaway key is made for each rehearsal with `keygen`; its folder stays outside the repository.

`verify` rejects a record when:

- the signature does not match, or the key is not trusted;
- the source commit is not on the approved list, is the fork default branch tip, or does not descend from the pinned upstream commit;
- the origin is the official one, or is not the fork's;
- the version is not an alpha version;
- the release id does not rise past the previous good release, or that release's record is not the pinned one or fails its own check;
- an artifact is missing, differs in size or digest, or carries the wrong name for its version, chip and kind;
- an artifact only stands in for a package, unless the check allows it;
- the release carries no artifact for a platform the check asks for.

`stage` takes a checkout of exactly the approved commit with no change, copies each artifact beside its `.sha256` line in `releases/v<version>/`, writes `release.json` and never overwrites a release.

## Update, rollback and rejection

`probe` renders the approved source's own updater with the fork origin and runs it through `tests/fixtures/updater-harness.py`, which stands in only the network, the root install, the chip and the package kind.
It checks that the newer fork release installs the package the fork published, that a changed package stops at exit 65, that a release published only on the official origin is not read (exit 6), that a redirect is an unreadable source (exit 5), and that an older or the same release is never installed (exit 3).
The updater never goes back, so a rollback is a new release: the older source is staged again under a higher release id and version, then updated to like any other.

## Limits

A stand-in package binds the exact source to the bytes the updater sees; it is not an installable package, and `verify` refuses it unless `--allow-stand-in true`.
Building the real `.deb`, `.rpm` and signed Mac archive, the real root install, and two real computers stay for the live rollout's own proof.
