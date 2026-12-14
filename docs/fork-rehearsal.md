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

So the supervised path is this order: `verify` the signed record and the staged files first, and only then publish them to the fork origin.
An approved install does not let the updater download the package again.
`installVerified` runs the whole real-release `verify` (never a stand-in, never the link-only check) with the release's own staged file pair, for a target the release requires and over the release the target reports as installed (or an explicit fresh state), since the root installer does not order versions itself, copies the package into a private folder, hashes the copy against the recorded digest, and hands that copy, that digest and the package kind to the existing root installer.
It reports success only when the installer confirms the install; a refusal or a throw is a failure.
A package that fails any check never reaches the installer.
Wiring the real root installer to it is the real Linux part (below).

## The signed release record

A release record pins the release id, version, source commit, pinned upstream commit, the fork's origin, each artifact's name, platform, chip, kind, size and SHA-256, for a real package the source, base and digest of its build evidence, and the previous good release's id, version and record digest.
It is signed with an ed25519 key held by the fork's publisher, and `verify` trusts only the fingerprints it is given.
`keygen` makes a key in a folder of its own, outside the repository, and refuses a folder that already holds one.

The approved source and base come from the candidate handoff as exact `source:upstream` pairs, never a loose ancestor.
The candidate handoff names the later source; the earlier source of a two-release rehearsal is that source's parent, and its pair is approved separately for the rehearsal.

`stage` checks every input before it writes: an alpha version, an HTTPS fork origin, unique release-file names that match the candidate's package naming, an approved pair, a source checkout with no change, and, past release 1, a release id and version that rise past the last good record.
A real package also needs the build's result file (`--build-evidence`), which names the approved source and base and lists the digest and target of every real package, and its digest (`--build-evidence-sha256`) taken from the build job's own output, not from the folder that holds the file; the stage matches each staged copy to that result before signing, copies the result into the release, and the record pins its digest; `verify` rereads it and checks its source, base, digests and targets.
`stage` also refuses a last good or installed record that is malformed or not signed by the release key.
Nothing is loaded from the checkout until it is proved clean and at an approved source, and the release folder is claimed by one call that never touches an existing one.
It then copies each artifact beside its `.sha256` line in `releases/v<version>/`, hashes the staged copy, writes `release.json`, and never overwrites a release.
A failure removes what it began.

`verify` rejects a record, without throwing, when:

- it is malformed (a checkpoint too), the signature does not match, or the key is not trusted;
- the source and base are not an approved pair, the source or base is the fork default branch tip, or the source does not descend from its pinned upstream commit;
- the origin is the official one, or is not the fork's, or the version is not an alpha version;
- release 1 is missing its genesis, or a later release drops its last good link, does not rise in id or version, or names another record, or that record fails its own check, or the installed record (`--installed`) is malformed, foreign or unverifiable, or the release does not outrank it; a checkpoint is checked for its signature, key, source and origin, with the names it was verified under, not those of the release under test;
- a required target has no artifact: the four Linux packages (x64 and arm64, deb and rpm), plus any target asked for with `--require`; the only other target is the Mac universal archive `Infinitary-<version>-universal.zip`, and no other chip or kind is accepted;
- an artifact is not a regular file, differs in size or digest, carries another name than the release gives that package, or has a published `.sha256` line the record does not give;
- a real package has no build evidence, in the release, with the recorded digest, naming the approved source and base and listing that package's digest and target, or an artifact only stands in for a package and the check does not allow it.

A record file the command line is told to read (`--previous`, `--installed`, `--previous-1`, `--previous-2`) that is missing, unreadable, broken or `null` is a refusal, never the same as leaving the flag out.
An origin the URL parser rejects is a malformed record, not a crash.

## Updater answers and recovery

`probe` first runs `verify` on both releases and refuses to go on if either fails.
It verifies each release with the package names of its own checkout, renders each release's own updater from that checkout, and serves each staged package to the project's harness by file.
The harness copy answers only the exact package address the case names (any other address is a 404, so a same-origin wrong path fails), and its install recorder hashes in chunks.
The updater's own download is upstream's code and is not changed here.
The harness is patched in a scratch copy, and the probe stops if the harness no longer has a line it patches.
The CLI refuses a checkout that is not the source of the release it is given.
For each Ubuntu and Fedora package, x64 and arm64, it checks that the newer fork release installs the package the fork published, that the root installer is handed the package's own digest and kind, that a changed package stops at exit 65, that a release published only on the official origin is not read (exit 6), that a redirect is an unreadable source (exit 5), that a checksum line for another file is no package (exit 6), that an updater built for the official origin does not take the fork's release (exit 6), and that an older or the same release is never installed (exit 3).
The updater never goes back, so a rollback is a new release: the older source is staged again under a higher release id and version, then updated to like any other.
Its last good link names the release that was independently verified as good, never the failed one; `--installed` names the failed release it must still outrank in id and version, so the updater accepts it.

## Required before the rehearsal closes

A stand-in package binds the exact source to the bytes the updater sees; it is not installable, and `verify` refuses it unless `--allow-stand-in true`.
The tooling above proves the verification and the updater's answers, not a package's life on a computer.
The rehearsal does not close, and the fork rollout does not start, until all of these results are handed over with the exact release they ran against:

- Native package results: real `.deb` and `.rpm` packages installed through `installVerified` and the existing root installer on disposable Ubuntu and Fedora targets, the official and fork builds each refusing the other's release, boot without a login, the sandboxed service restart, and recovery after a failed start.
  A signing or privileged step needs the person's separate approval.
- Mixed-version results: an older window and worker connected to a newer home in isolated profiles, with the offered update, the reconnection or the documented refusal recorded.
- Mac install results: the checked universal archive installed on a disposable Mac target (a scratch install location and launchd domain, never the person's own app, keychain or sign-in), then restarted, with the installed launchd worker and the window verified, and the update to the next release.
  Only the signature check is a stand-in; real signing with the fork's own team (`packaging/release-identity.json`) is left to the rollout.


