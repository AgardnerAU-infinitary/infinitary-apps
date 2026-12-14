# The fork update rehearsal

The fork rehearses its own releases before any live computer takes one.
`scripts/fork/rehearsal.ts` stages a signed release record, checks it, and drives the package updater of an approved source against the fork's download origin.
It needs only Node, git and python3, pushes nothing and holds no upstream credential.
It runs from a checkout of the approved candidate source (`docs/fork-candidate.md`): that checkout supplies the updater, its test harness and the package names, so the rehearsal keeps no second copy of them.

## What the package updater verifies, and what it does not

The Ubuntu and Fedora updater (`packaging/linux/updater/infinitary-update`, `docs/linux-packages.md`, "Updates with no password") reads from one HTTPS origin written in when the package is built (`packaging/release-source.json`, `downloadBase`).
It installs only a newer version, only that version's package for the computer's chip and kind, and only bytes that match the SHA-256 the same origin publishes beside the package.
It never reads a signed release record, the publisher's key or the approved source commit: the packages carry no signature, and the origin is its only trust root.
A package built with the fork's origin therefore fetches from the fork origin and refuses bytes that differ from the checksum published there, with no change to the updater.
It does not check who published the release or which source built it.

So the supervised path is this order: `verify` the signed record and the staged files first, and only then publish them to the fork origin or let the updater run.
Nothing replaces a running copy on the strength of the updater's checks alone.

## The signed release record

A release record pins the release id, version, source commit, pinned upstream commit, the fork's origin, each artifact's name, platform, chip, kind, size and SHA-256, the commit a real package was built from, and the previous good release's id, version and record digest.
It is signed with an ed25519 key held by the fork's publisher, and `verify` trusts only the fingerprints it is given.
`keygen` makes a key in a folder of its own, outside the repository, and refuses a folder that already holds one.

The approved source and base come from the candidate handoff as exact `source:upstream` pairs, never a loose ancestor.
The candidate handoff names the later source; the earlier source of a two-release rehearsal is that source's parent, and its pair is approved separately for the rehearsal.

`stage` checks every input before it writes: an alpha version, an HTTPS fork origin, unique release-file names that match the candidate's package naming, an approved pair, a source checkout with no change, and, past release 1, a release id and version that rise past the last good record.
It then copies each artifact beside its `.sha256` line in `releases/v<version>/`, hashes the staged copy, writes `release.json`, and never overwrites a release.
A failure removes what it began.

`verify` rejects a record, without throwing, when:

- it is malformed, the signature does not match, or the key is not trusted;
- the source and base are not an approved pair, the source or base is the fork default branch tip, or the source does not descend from its pinned upstream commit;
- the origin is the official one, or is not the fork's, or the version is not an alpha version;
- release 1 is missing its genesis, or a later release drops its last good link, does not rise in id or version, or names another record, or that record fails its own check;
- a required target (the four Linux packages, plus any Mac target asked for with `--require`) has no artifact;
- an artifact is missing, differs in size or digest, carries another name than the release gives that package, or has a published `.sha256` line the record does not give;
- a real package names no build from the approved source, or an artifact only stands in for a package and the check does not allow it.

## Updater answers and recovery

`probe` first runs `verify` on both releases and refuses to go on if either fails.
It renders each release's own updater from that release's approved checkout and serves the staged package and checksum line.
For each Ubuntu and Fedora package, x64 and arm64, it checks that the newer fork release installs the package the fork published, that a changed package stops at exit 65, that a release published only on the official origin is not read (exit 6), that a redirect is an unreadable source (exit 5), that a checksum line for another file is no package (exit 6), that an updater built for the official origin does not take the fork's release (exit 6), and that an older or the same release is never installed (exit 3).
The updater never goes back, so a rollback is a new release: the older source is staged again under a higher release id and version that names the failed release as last good, then updated to like any other.

## Not covered by the stand-in rehearsal

A stand-in package binds the exact source to the bytes the updater sees; it is not installable, and `verify` refuses it unless `--allow-stand-in true`.
These need disposable targets, and a signing or privileged step needs the person's separate approval:

- building and installing real `.deb` and `.rpm` packages, a package's boot without a login, its sandboxed service restart, and recovery after a failed start;
- a signed Mac archive, which needs the fork's own team in `packaging/release-identity.json`, and launchd on a Mac;
- an older window or worker connected to a newer home in isolated profiles, with the offered update or the documented refusal recorded.
