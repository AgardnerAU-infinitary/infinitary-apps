# The fork update rehearsal

The fork rehearses its own releases before any live computer takes one.
`scripts/fork/rehearsal.ts` stages a signed release record, checks it, and drives the package updater of an approved source against the fork's download origin.
It needs only Node, git and python3, pushes nothing and holds no upstream credential.
It runs from the tool checkout, the fork's `fleet/integration` branch, which holds `scripts/fork/` and the registers; the approved candidate source (`docs/fork-candidate.md`) is a separate checkout the commands take as an input (`--tree`), and it supplies the updater, its test harness and the package names, so the rehearsal keeps no second copy of them.
A candidate source built from upstream holds no fork scripts, so the commands are never run from it.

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
- a real package has no build evidence, in the release, with the recorded digest, naming the approved source and base, listing that package's digest and target, and recording the version and download origin the packaged updater reads (they must be the release's own), or an artifact only stands in for a package and the check does not allow it.

A last good or installed release built in a clone of its own is judged in that clone: `verify` names it with `--previous-tree` or `--installed-tree` and otherwise judges it in `--tree`; `probe` judges its two releases in `--tree-1` and `--tree-2`, names another explicit last good release's clone with `--previous-1-tree` or `--previous-2-tree`, and otherwise judges it in `--tree-2`.
A checkout that is judged for a release has to hold that release's history.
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

## The native rehearsal

`scripts/fork/native.ts` runs real packages in disposable systemd containers on a Linux computer with rootless podman.
The Linux part of the handoff below comes from it; it is not the whole rehearsal.
Before it loads any checkout's code or opens a container runtime, it checks that every checkout is an approved source, and `podman info` must report a local rootless runtime.
Every container and network a run makes carries a label with a run id of its own; the cleanup finds them by that label, so a container created but never started goes too, reports any listing, copy or removal that fails (a removal error for a container confirmed gone is kept as a diagnostic note, not a leftover), never touches Podman when the local rootless check did not pass, and removes the one folder the run claimed for its served folders, certificate and copies.
A run prints its run id first.
A run killed before its cleanup leaves its labelled resources behind; remove that run's with `podman rm -f $(podman ps -aq --filter label=inf4.owner=<run id>)` and `podman network rm inf4-net-<run id>`, never the label alone, which would take another rehearsal's.
It runs on x64 only (`--chips x64` on `verify` and `probe`; an unknown chip is refused, so a gate never selects zero packages); arm64 packages are not built or installed there.

The work folder holds: `approved.json` (the approved `source`/`upstream` pairs), `fork-default.txt` (the fork default branch tip), `clean/s1` and `clean/s2` (clean checkouts of the rehearsal's first and second release's source) and, for a real release, `clean/<source sha>` (a clean checkout of that approved source), `node/` (a Node install the guest uses), `src/r1` (a checkout with its dependencies installed, from which the guest runs the stand-in home), and `tls/`, `keys/`, `staged/` and `pkg/`, which the commands make.
The images are `localhost/inf4-ubuntu:1` and `localhost/inf4-fedora:1` (built from `scripts/fork/native/Containerfile.*`, which add systemd, `sudo` and a user `worker`) and `localhost/inf4-<distro>-ready:1` (made by `prepare`, below) and `localhost/inf4-build:1` (built from `scripts/fork/native/Containerfile.build`: the Node, Go and pnpm image the build runs in, with a package cache folder `cache/`).
The commands run in this order:

1. `build` makes a fresh checkout of each release's approved source, with Git metadata of its own that reads the shared history through a read-only object store (nothing the container runs can write to the repository the checkouts share), writes the exact fork-origin overlay into `packaging/release-source.json` and builds the x64 `.deb` and `.rpm` in the build image (`scripts/fork/native/build.sh`) into a fresh `pkg/<version>/`.
   It refuses an existing folder.
   It then writes a receipt of that build: the commit, the base, the overlay's digest, which must be the only tracked change, and each package's digest.
   Release 3 is release 1's source built again under a higher version.
   `build --official true` builds release 1's source twice with its own origin and no overlay: version 0.8.18-alpha.900, which the guest later installs, and 0.8.18-alpha.905, higher than every fork release, which only the official name serves.
   Each takes `--release 0` or `--release 4`.
2. `evidence` checks each receipt against the approved pair and the files, reads each package's own updater, the `.deb` directly and the `.rpm` through `rpm2cpio` in the Fedora image, and writes the build evidence with each package's reading beside its digest.
   Staging and `verify` compare each Linux package's own reading, on the one evidence row of that file, digest and target, with the release's version and origin; build evidence naming one file twice is refused.
   The Mac archive carries no such reading.
3. `stage` signs and stages the three releases.
   `prepare --distro ubuntu|fedora` makes each distribution's offline guest image `localhost/inf4-<distro>-ready:1`: the base image with `git` and Xvfb installed and the package's dependencies, weak ones too, downloaded into the package manager's cache but not installed (and Infinitary itself not installed).
   The image keeps `/sbin/init` as its command, which the command checks, and the run refuses a guest whose first process is not systemd.
   The rehearsal guests have no route out, so the run installs and downgrades from that cache and never refreshes a package index.
4. `run --distro ubuntu|fedora` first copies the staged releases once, and the gate, the installer and the origin all read that copy; the copy the origin serves passes the gate again before anything alters it.
   It serves the releases from a fresh folder at the fork origin's name, and the official-origin package of release 1's source (checked once against its build receipt for the approved source and base, then copied and used from one private copy) from a second fresh folder at the official name, each in its own disposable container on a per-run internal network that has no route out.
   Both servers use one certificate for the two names, made for the run and removed with it; the guest adds that CA to its own trust store alongside the distribution's.
   A run's folders are claimed exclusively and an existing one stops the run.
   Before either updater runs, the guest must read each name's own marker from its own server, be attached to this run's internal network alone, and have no IPv4 or IPv6 default route, all read before any name is looked up; nothing outside is contacted to prove it.

The stand-in home runs in the guest as a system unit, so it is up at every boot; the package's own program joins it and the user's service is read through the user manager.
Release 1 goes through `installVerified` and the real root installer; the run stops before it unless the guest has no install.
It checks, in this order:

- after the install the package manager reports the exact version and kind, the root installer has enabled linger, and the command on the path leads into the package and answers with the installed release;
- the installed updater reads the fork origin, a tampered release never reaches the installer, and the join reports the work running in the background;
- after a container restart with no login session opened, the service starts on its own and reconnects to the home, and a failed `loginctl` query counts as a failed reading, not as zero sessions; with linger turned off the same restart brings up no user manager, no service and no session.
  Each restart must succeed and change the guest's init, and the linger-off probe must itself succeed.
  The app writes its startup classification once, when the work joins, and cannot be asked again, so the report carries that setup-time classification beside the linger-off readings;
- a restart of the user service, with the packaged program and the sandbox read as service descendants in their own namespaces before and after;
- a failed start, caused by making the packaged executable unreadable (`chmod 000`) and read as systemd's exec failure (status 203, result exit-code) with a new failure line in the unit's journal; the observation keeps the reading and journal lines that matched.
  The package's restart policy retries the start, so systemd shows the unit as activating between tries and never rests in `failed`; recovery in place follows;
- an unpublished release is refused (exit 6); release 2 passes the whole real-release gate against the version the guest reports before it is published; the update installs, the same or an older release is refused (exit 3), a changed package is refused (exit 65);
- after release 2 is made unstartable, release 3 (a rollback as a forward release) passes the same gate, installs and runs.

It writes `native-<distro>.json` and the container journal as evidence.
Only the Linux part of the handoff comes from it.
The run also shows the cross-refusal natively, in both directions, from the requests each origin logged during the one updater call (a log that cannot be read fails the run; the asked origin must log the exact checksum request with a 404 and no success, and the other origin no request at all).
The fork build's updater is asked for the official-origin build's release (`build --official true`, version 0.8.18-alpha.905, higher than the installed release 1 and than every fork release, no overlay), whose real package and checksum line only the official name serves: it exits 6, the fork origin logs a 404 for it and the official server logs no request.
The official-origin build (version 0.8.18-alpha.900) is then installed by a package-manager downgrade, and the package manager's version and the installed updater's own origin and version are read before and after the refusal; asked for the fork's newest release (higher than 900), which only the fork origin serves, it exits 6, the official server logs a 404 and the fork server logs no request.
The only names reachable from the guest are the two disposable servers.
Mac and mixed-version results remain with the parent rehearsal.

## Required before the rehearsal closes

A stand-in package binds the exact source to the bytes the updater sees; it is not installable, and `verify` refuses it unless `--allow-stand-in true`.
The tooling above proves the verification and the updater's answers, not a package's life on a computer.
The rehearsal does not close, and the fork rollout does not start, until all of these results are handed over with the exact release they ran against:

- Native package results: real `.deb` and `.rpm` packages installed through `installVerified` and the existing root installer on disposable Ubuntu and Fedora targets, boot without a login, the sandboxed service restart, recovery after a failed start, and the update and the rollback as a forward release (the native rehearsal above), with the official and fork builds each refusing the other's release (the native run above, shown beside the stand-in `probe`).
  A signing or privileged step needs the person's separate approval.
- Mixed-version results: an older window and worker connected to a newer home in isolated profiles, with the offered update, the reconnection or the documented refusal recorded.
- Mac install results: the checked universal archive installed on a disposable Mac target (a scratch install location and launchd domain, never the person's own app, keychain or sign-in), then restarted, with the installed launchd worker and the window verified, and the update to the next release.
  The archive is the real signed one (below); only the update feed's trust on the disposable Mac is arranged for the check.



## The real fork release

`scripts/fork/release.ts` builds one real release of an approved source for the fork's own origin.
Its `build` and `evidence` are the native rehearsal's own `buildRelease` and `writeEvidence` with the release's version and origin, so one build path and one receipt check serve both.
Before any path is made or container started it applies the rules staging itself applies (`assertStageRequest`: an alpha version, an https origin that is not the official one, a release id that is 1 or rises past the `--previous` last good record, an approved source on its pinned base, a clean checkout that descends from it).
A release names its source as `--pair <source>:<upstream>`, two full SHAs that must be one of the pairs in `approved.json`, and the checkout is `clean/<source>` in the work folder; no tree name stands for a release, so any approved candidate can be built.
`buildRelease` also refuses a checkout whose history lives in another repository (an alternates file), because the build container reads history through one read-only object store: repack such a checkout with `git repack -a -d` and remove the alternates file first.

The order is:

1. `keygen --keys <folder>` makes the publisher key once.
   Every link in the folder's path is resolved first, and the folder must not be, or sit under, the repository, the work folder or the release folder; `stage` applies the same rule, refuses a folder with no key, and never makes one.
2. `build`, then `evidence`, which prints the digest of the build-result file and writes it nowhere.
   The person or job running it keeps that digest.
3. `stage --evidence-sha256 <digest>` signs and stages the release only if the build-result file still has that digest, so a file replaced after `evidence` cannot vouch for itself.
4. `verify --chips x64` against the key's fingerprint, and only then is the release published to the origin.

The exact package is rehearsed natively with `INF4_REAL_ORIGIN` set to its origin and `INF4_REAL_PACKAGE_SHA256=deb:<digest>,rpm:<digest>` set to the digests kept from the verified publisher-signed release.
The guest reaches that name and port on the disposable origin, and the staged releases are 1001 to 1003 with official-origin builds at 1000 and 1005.
The first install refuses any package whose private install copy differs from the pinned digest, and the install observation records the installed and the pinned digest.
The rehearsal signs its copies with a disposable key that `stage` makes itself in a folder that is not there yet; it never reuses a key found there, and it never uses the publisher's.
The run also holds the sandbox reading to a control: a probe process carrying the sandbox flag must be seen by the reading, the installed service must stay sandboxed and the same service, and the reading must be clean again once the probe's own process ends.


## The fork's Mac release

`scripts/fork/mac.ts build` makes the Mac universal archive `Infinitary-<version>-universal.zip` of the release's source plus the fork-only Mac team patch, which `fork/mac-patch.json` registers.
That register is separate from `fork/patch-register.json`, so the patch's exact-base pin never blocks an ordinary candidate build, verify or recheck on newer upstream.
The entry is a fork-only repair pinned to its exact upstream base and fetched from its fork branch; `retrievePatchRefs` reads it like any other register.
The patch sets `packaging/release-identity.json` and `electron-builder.yml` to the certificate's own name, `ONE IDEA LATER PTY LTD (K4WRNRMX5C)`: Apple issued it in capitals and `scripts/verify-app.sh` compares the signer byte for byte.
A fork copy accepts only that team (`acceptedTeamIds`), so an official-signed build is not taken as an update, an SSH app download or a privileged helper; returning to the official app is a manual reinstall.
`scripts/release-signing-team.ts` lists the fork's team under `LOCAL_SIGNING_TEAMS`, apart from the hosted teams: the release's signing step refuses it, no hosted job resolves official credentials for it, and the installer workflow keeps the official team's identity and secrets.
The patch's own copies of the release tests assert that refusal beside the unchanged official checks.

`mac.ts preflight` runs these checks with the same flags and no credentials in its environment, and refuses to run if any are present; the injection of the signing material waits for it to pass on the guest, and `build` runs the same checks again before it reads any signing input.
In a fresh guest, which has no task launcher, the build runs its commands directly and looks for none; the host reserves the guest's whole workload.
`infinitary-secrets-axi inject` runs its program on the host and stages that program's file alone, and copies every argument that names a regular file as a non-executable input.
The injected program is therefore `scripts/fork/mac-guest.ts`, which imports only Node modules, and it takes the Tart program and the VM store as `--exec=<absolute path>`, `--exec-sha256=<its digest>`, `--tart-home=<absolute path>`, `--guest-token=<hex>` and `--script-sha256=<digest>` values, which name no file: `node scripts/fork/mac-guest.ts --exec=... --exec-sha256=... --tart-home=... --guest-token=... --script-sha256=... [--resume=yes] <guest name> <tool checkout> <tool head> <mac.ts flags>`.
The request names `node` and the launcher as its one file argument, which Secrets stages as a private copy; a test runs exactly that request through the recipient with dummy values and a stand-in Tart, and shows the staged launcher reaching only that stand-in and sending only the requested fields.
Two checkouts live in the guest: the tool checkout is this fork branch, which holds `scripts/fork/mac.ts` and the register, and `--src` is the pinned release source, which holds no fork scripts.
The request binds the Tart program by its digest and the store by its canonical path, and the launcher refuses a different program, or a store that is not a folder of the task's own user that no one else can write, before it runs anything.
It then runs Tart with that store and checks that it answers and that the guest is a running VM in the store.
Every guest command, the preflight and the build alike, is one `tart exec` session that first checks, through `cat` and `shasum`, that the account's `.fork-mac-guest` file holds `--guest-token` and that the build script's digest is `--script-sha256`, both in the approved request, and then replaces itself with `node mac.ts`; so the session that receives the values is the one that verified the guest it runs in and the script it starts, and a guest or script that changes between the preflight and the build is refused and sent nothing.
This binds the receiving session to the verified instance and file at the moment it starts; it does not stop someone who already controls the guest account from changing the script afterwards, which the guest's own isolation is for.
A Git command that fails is a refusal everywhere in the build, so an unreadable tool checkout never reads as clean.
It uses Tart's form `tart exec [-i] <name> <command...>`, with no `--` between the name and the command.
Both the credential-free `mac.ts preflight` and the `mac.ts build` that receives the secrets get `--tool-head` and `--guest-token`, so the process that holds the values checks for itself that its tool checkout is clean and at that head, along with the pinned source, the registered pair and the guest, before it prints `READY`.
Only after `READY` does the launcher write the five values to that process's standard input, never its environment or arguments.
One five-minute deadline covers the whole admission, every Tart call and the preflight included; a build that exits, stays silent past it, or prints its first complete `READY` line after it fails the launch and receives none, and only that first line decides.
The handshake line names the set the build takes: `READY full` for a new build, and `READY notary` for a resume, which is a separate launch (`--resume=yes`, then `--resume yes` to `mac.ts`) whose request and transfer hold only the three notarization values, never the Developer ID certificate or its password; a build that names another set receives nothing.
A resume checks its journal and saved archive first, takes the guest's signing lease after those checks, and cannot submit: it refuses when the journal or its submission ID is missing, and the notarizer wrapper, run with `--resume`, reads the journal once, checks that snapshot against the archive, the app, the submission ID and the submission the build admitted under its lease (`--admitted=<id>:<digest>`), and hands the shared notarizer a private copy of that exact text, so the notarizer never sees a missing journal, refuses any `notarytool submit`, and puts the copy back as the journal only while it is still that same submission, so a copy that is lost or rewritten never replaces the saved journal.
A resume is admitted on the output folder's saved `request.json`, journal and archive, which an operator keeps, and on the approved source; only the saved build checkout is no longer needed, because from the notarizer to the feed it runs in a fresh pinned clone with its own dependencies.
The lease is a kernel lock on a file in the guest account's home, taken without waiting, and every child the build starts inherits it, so the kernel drops it only when the build and its children have all stopped: a build or a recovery for any output folder is refused while the notarizer, the packager or the extraction, a keychain step or any other writer of a lost holder still runs, and an interrupted run leaves no stale owner to judge.
Every credential file, the scratch `HOME` and the scratch keychain live in one private folder in the guest account's home, for a fresh build and for a resume alike, and the build holds the lease before it makes that folder; the next run, under the lease, reads that folder and the keychain list again, reclaims only that folder and the keychain inside it (a folder that is not a private folder of this account is refused), requires the list to be empty again, and never touches the journal, an output folder or another keychain.
The folder is the ownership record: cleanup tries each credential file on its own so one that cannot be removed never keeps the others, and removes the folder itself only once the list reads empty and no file is left (it names any that are), so a failed deletion leaves the keychain and the folder for the next run to reclaim.
The preflight, and the build again under the lease before it reclaims anything, refuse an output, source, tool or Go path, and the saved archive, journal and request, that sit or resolve inside that folder, by a link above a path not yet made or not, so recovery cannot remove a saved archive or journal.
A build without `--resume yes` never reuses an existing output folder.
The build runs every child with a scratch `HOME` inside its scratch folder, and reads identities only from the scratch keychain it creates.
Before it reads any signing input the command checks that:

- the kernel reports a virtual Mac (`kern.hv_vmm_present`) and the account's user keychain search list is empty, as [guest provisioning](#prepare-the-disposable-tahoe-clone) arranges without opening the login keychain; creating and deleting a keychain changes that list, which a scratch `HOME` does not move; a physical Mac or a guest with any keychain on the list is refused, except the one scratch keychain an interrupted run of this build left, which is reclaimed under the lease, and a scratch keychain still on the list after its deletion fails the build;
- `--src` is a clean checkout at a pinned build head: `releaseBuild` in `fork/mac-patch.json` holds this release's pin and each release replaces it, so an earlier release's source is refused; it descends from that release's source, changing only the patch's pinned files, each byte for byte the registered patch's copy and present in it (the build refuses to start without it); the registered head is the upstream-based one a clean checkout retrieves, and the build head is the same pinned files on the release's source;
- `--origin` is the fork's origin and `--version` an alpha version.

The build runs in a disposable copy of that checkout, where it writes the origin overlay (`packaging/release-source.json`, `downloadBase`), so the approved checkout is never changed and no provider override is used.
The signing material reaches the host launcher as environment values from `infinitary-secrets-axi inject` and the guest build receives it on its standard input after `READY`, never in its environment or arguments; each child gets only what it needs: the download, the build, the launch gates and the worker gate get none of it, the build sees only the scratch keychain's path, and only the notarizer gets the key, its ID and the issuer.
It imports the certificate and Apple's Developer ID intermediate into a scratch keychain inside a scratch folder, names that keychain on every signing call and deletes it when it ends.
The guest's codesign finds the identity only when the keychain is on the user search list, so the build lists it for the signing steps: it reads the list again right before replacing it, leaves it unchanged if the read fails or any other keychain is listed, and the final deletion removes the entry.
The scratch `HOME` holds a `Library/Preferences` folder, because `security list-keychains -s` exits 0 and stores nothing without it, and the build reads the list back and fails if the keychain is not on it.
It signs a throwaway executable, builds the tailscale helper and the app with the release `electron-builder.yml` (which is the release's own packaging path and so runs only in the guest), then runs the repo's `verify-app.sh --signed`, `check-app-launch.sh` and `check-helper.sh` gates, notarizes, runs the Gatekeeper gate and zips the stapled app beside a `.sha256` line.
Notarization is the app's own `notarizeArtifact` with its default budgets and one upload; the journal is `notarization.json` in the output folder, and a second run with the same folder resumes that journal and zip only when its `request.json` names the same version, origin and head, runs the checked-in `scripts/fork/mac-notarize.ts` from the tool checkout, which imports the pinned source's shared notarizer, after the app is re-extracted from the submitted archive, which the retained journal's upload path, app, digest and valid submission ID must name before anything is replaced, so a retry staples exactly the submitted bytes, and never uploads again; the submitted archive is retired only after the scratch cleanup has succeeded, so a failed cleanup leaves the same output able to resume.
The submission zip is kept until the archive is finished.
Each step's output goes to `build.log` in the output folder, because a program the secrets tool runs shows none.

The first install of a fork copy on a Mac is manual: copies installed from the official build accept only the official teams in their code requirement, so they do not take the fork's archive.
The command stages the Mac channel feed (`feeds/alpha-mac.yml`) beside the archive, with `mac-feed.ts`, which loads no module from any build copy and writes the feed for the fork's origin and the final archive; `tests/fork-mac.test.ts` compares it byte for byte with the app's own `macFeed`.
The staged channel feed is the fork's normal update path: the ordinary Alpha window reads `feeds/alpha-mac.yml` from its compiled origin.
It does not write the exact-version manifest, and following a remote home's exact version is out of scope: the manifest reader requires a disk image that the fork's Mac release does not make, and the official publication checks stay as strict as they are.
The update proof places the release ZIP at its fork URL and checks it is served before the channel feed advances, and it leaves the Linux files untouched.

The three Mac scenarios (first install, worker and window, window update) run in a disposable Mac guest with a scratch install location and launchd domain, against the compiled fork origin with no provider bypass and a signer the guest does not already trust; the installed app must refuse an archive signed by a different signer.
None of the three runs on AG MBP.
Their externally visible effects are one Apple notarization submission and files under the fork origin's folder; each needs its own approval before a run.

### Prepare the disposable Tahoe clone

Run this only on a fresh clone of the Mac release base in Go step 5, before adding any sign-in or signing material.
Leave the reusable base and all other guests alone.
In the host shell, set `tart` to the absolute path of the verified executable and `store` to the absolute path of the release's Tart store.
These are the same values passed as `--exec` and `--tart-home` to `mac-guest.ts`.
Set `guest` to the name of the running clone in that store.
Use the same guest account and real account home for this step and for `mac.ts preflight`.

Tahoe can still list the stock login keychain after both `security` resets return zero.
The procedure reads search-list paths only.
If the resets do not leave an empty list, it moves the stock login keychain file aside in the disposable clone without opening it.
It refuses any other entry.

```sh
TART_HOME="${store:?set store to the Tart store for this release}" \
  "${tart:?set tart to the verified Tart executable}" exec -i \
  "${guest:?set guest to the disposable release clone}" /bin/bash -s <<'GUEST'
set -eu
fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(/usr/sbin/sysctl -n kern.hv_vmm_present)" = 1 ] || fail 'Not a virtual Mac.'
user=$(/usr/bin/id -un)
[ "$(/usr/bin/id -u)" != 0 ] || fail 'Use the guest account, not root.'
[ "$(/usr/bin/dscl . -read "/Users/$user" NFSHomeDirectory)" = "NFSHomeDirectory: $HOME" ] ||
  fail 'Use the real home of the guest account.'
keychains="$HOME/Library/Keychains"
stock="$keychains/login.keychain-db"
read_list() { /usr/bin/security list-keychains -d user 2>&1; }
stock_only() {
  [ "$(printf '%s\n' "$1" | /usr/bin/sed 's/^[[:blank:]]*//')" = "\"$stock\"" ]
}

list=$(read_list) || fail 'Could not read the user keychain search list.'
if [ -n "$list" ]; then
  stock_only "$list" || fail 'Unexpected user keychain search list. Stop without changing it.'
  /usr/bin/security list-keychains -d user -s
  /usr/bin/security default-keychain -d user -s
  list=$(read_list) || fail 'Could not read the user keychain search list after reset.'
  if [ -n "$list" ]; then
    stock_only "$list" || fail 'Unexpected entry after reset. Stop.'
    [ -d "$keychains" ] && [ -O "$keychains" ] && [ "$(cd -P "$keychains" && pwd -P)" = "$keychains" ] ||
      fail 'Not the keychain directory owned by the guest account.'
    [ -f "$stock" ] && [ -O "$stock" ] && [ ! -L "$stock" ] &&
      [ ! -e "$keychains/login.keychain" ] && [ ! -L "$keychains/login.keychain" ] ||
      fail 'Not the stock login keychain layout. Stop.'
    parked=$(/usr/bin/mktemp -d "$keychains/.fork-release-login.XXXXXX")
    /bin/mv "$stock" "$parked/login.keychain-db"
  fi
fi
list=$(read_list) || fail 'Could not verify the user keychain search list.'
[ -z "$list" ] || fail 'The user keychain search list is still not empty.'
printf '%s\n' 'The guest user keychain search list is empty.'
GUEST
```

Run credential-free `mac.ts preflight` in a new `tart exec` session before asking for signing material.
If setup or preflight fails, stop without injecting secrets.
Discard the clone after the attempt or release; do not reuse it as a base.

## A second fork release: the Go runbook

The nightly catch-up (`docs/fork-candidate.md`) builds and checks a candidate and stops; it never signs, notarizes, pushes or publishes.
A release of that candidate takes three clicks from the person: Go on the nightly card, the merge of the register pull request, and the Secrets approval that lets the Mac guest sign with the fork's Apple material.
Nothing below asks for more, and nothing runs before its click.
The order is:

1. **Rerun on the tip** (after Go).
   A Go builds the tip at Go time, not last night's candidate, because `handoff` refuses a candidate once upstream main has moved past its base.
   Keep the card's `summary.json` first, then run the nightly runner again (`scripts/fork/nightly.ts run --state <folder>`): it retrieves, rebuilds each stale repair onto the tip, builds, verifies and gates every patch.
   A carried patch's registered vitest files run on the candidate; `behaviour` is only for an adopted patch, because it refuses a patch the candidate still carries.
   If upstream has not moved since the card, the rerun ends quiet and gates nothing: the card's candidate is still on the tip, and the kept summary tells whether the card showed it ready, which decides whether to hand that record off.
   Otherwise stop if the new summary differs from the kept one: a patch that now conflicts, a repair that cannot be rebuilt, a new adoption or a failed gate.
   Save the `record` field from `<state>/last.json` as `<state>/candidate.json` before handing it off.
   The runner builds its record from the state folder's working `register.json`, not the committed register, so the gate uses that file.
   For each id in the record's omitted list run `candidate.ts behaviour --patch <id> --out <run file>`, then `candidate.ts handoff --runs <run files>`, all with `--register <state>/register.json --record <state>/candidate.json --approved <source> --fork-default <fork default tip>`.
   The approved pair is the record's `sourceSha` and `upstreamSha`, and every later step takes exactly that pair.
2. **Push the source and the branches it needs.**
   The nightly keeps each rebuilt repair and the rebuilt Mac patch in its checkout as `refs/fork/rebuilt/<patch>/<tip>`.
   Push the approved source as `fleet/release-<n>-source`, each rebuilt repair as `fleet-repair/<patch>-on-<upstream sha8>`, and the rebuilt Mac patch (registered head, on upstream) as `fleet/mac-fork-team-identity-on-<upstream sha8>`, none of them a default branch.
   Make the Mac build head, which no nightly step makes: on a branch from the source, `git checkout <registered head> -- <file>` for each file the Mac patch changes (`git diff --name-only <patch base> <registered head>`), commit, and check that each file's blob equals `git rev-parse <registered head>:<file>`.
   Push it as `fleet/release-<n>-mac-build`, a different branch from the registered head's.
   Fetch the source into a clean checkout with `retrieve-source --ref refs/heads/fleet/release-<n>-source --approved <source>`; its head must equal the source.
3. **Register, by pull request.**
   One pull request against `fleet/integration` updates `fork/patch-register.json` to the rebuilt repairs, and `fork/mac-patch.json`: the Mac patch's `base`, `head` and `repair`, and `releaseBuild`'s values for this release (the source as `base`, the build head, the registered head and the file blobs).
   `releaseBuild` holds one release's pin and each release replaces it, so release 1's source is no longer admitted; the pull request also updates the release 1 values that `tests/fork-mac.test.ts` types.
   Each rebuilt repair's `repair.branch` in the register changes to the branch pushed in step 2, because the nightly's working register keeps the old branch name and a clean checkout could not fetch the new head.
   Merge it before the Mac build, because the build reads the pin from the tool checkout.
4. **Linux build and stage, on llm-box** (rootless podman).
   Put the approved pair in the work folder's `approved.json`, beside the earlier release's pair, which `verify` checks the last good record against, and make a clean checkout at `clean/<source>`.
   Run `node scripts/fork/release.ts build|evidence|stage --work <work> --pair <source>:<upstream> --version <v> --origin <fork origin> --release-id <n>`, each with `--previous <last good record>` after the first release, because every command applies the staging rules.
   `evidence` prints the build-result digest, which the caller keeps; `stage` also takes `--keys <kept folder> --out <folder> --evidence-sha256 <digest>`.
   `keygen` makes the publisher key once and only for a real release; a check with a disposable key uses a folder of its own that nothing publishes.
   Run `verify --chips x64` against the key's fingerprint with `--previous` (and `--previous-tree` when the earlier source is not in the new checkout's history) before anything is published.
   Run `scripts/check-linux-package.sh` in the Fedora container on the staged x64 packages; the native rehearsal's real-origin run is fixed to its own versions and does not install a later release.
5. **Mac build, in a fresh disposable guest on ag-mini-m6.**
   On the Mac release host, prepare the base from the stock Tart Tahoe image by adding only Node, git, pnpm and Go.
   Keep the base free of sign-ins, signing material and guest tokens.
   Each Go clones and boots that base, then [prepares the new clone's user keychain search list](#prepare-the-disposable-tahoe-clone).
   Write a fresh random token into the clone's `.fork-mac-guest` before the Secrets request names it, so the token identifies that one guest.
   Check out the tool branch and `--src` at the pinned build head with the registered head fetched into it.
   Run `mac.ts preflight` without credentials.
   Only after it passes, inject the five values through `infinitary-secrets-axi inject` and `mac-guest.ts` as "The fork's Mac release" describes.
   That injection is the Secrets approval; notarization is one Apple submission under it, and the guest is deleted afterwards.
6. **Publish, on the NUC.**
   Copy the staged Linux release, the Mac archive and its `.sha256` file, but not `feeds/alpha-mac.yml`, to the fork origin's folder.
   Read every file back from the origin: status 200 for each, 404 for a name that is not there, and matching digests.
   The Linux digests come from the staged record, which holds only the x64 packages; the Mac archive's digest is the line in its own `.sha256` file.
   Only after that read-back passes, copy `feeds/alpha-mac.yml` and read it back too; a failed read-back stops the release and the feed does not advance.

The Apple Developer Program membership of the fork's team must be current for step 5: after it lapses, notarization fails.

## The NUC's cutover to official 0.8.20

`scripts/fork/nuc/nuc-official-0.8.20.sh` moves the NUC's work computer from the fork's 0.8.18-alpha.1001 DEB to the official 0.8.20 DEB and back.
A person runs it with sudo in their own terminal: `preflight` only reads, `cutover` stops the worker, backs up and installs, and `rollback` restores the recorded backup.
It pins both packages' SHA-256, never purges the package, never resets the profile and never edits the command link.

Root makes the profile backup, compares it and restores it.
The profile can hold what a rootless container left behind: overlayfs work directories with mode 000, overlayfs whiteouts (character devices 0,0) inside them, and files owned by the account's subordinate UIDs.
The account itself cannot read a mode-000 directory, and a copy it makes loses every other owner.
The comparison lists each entry's type, mode, owner, group, device numbers, nanosecond modification time and symlink target, and each regular file's SHA-256, instead of running `diff -r`: GNU diff opens a character device whose copy has another ctime, and a whiteout cannot be opened, so `diff -r` can fail on a correct copy of one.

The backup, the record of its folder and the copies of both packages live in `/var/backups/infinitary-pilot-0.8.20/`, owned by root with mode 700, so the account can change none of what root later reads or installs.
Both copies are regular files, even when a package is reached through a symlink.
Cutover installs the official package from its copy there after checking that copy's SHA-256, and rollback installs the fork package from its copy.
Root works in the account's folders only from inside them, entered when no symlink was on their path, and names what they hold relative to them, so renaming a folder above them afterwards sends nothing elsewhere.
Cutover moves the profile into a holding folder beside it, `.infinitary-pilot-hold`, owned by root with mode 700, copies and compares it there, and moves it back; rollback restores and compares the profile in such a folder and then moves it into place.
The account can neither look inside the holding folder nor move it elsewhere, so nothing it runs changes the profile between root's checks and their use.
Moving the profile back, or aside in rollback, never replaces anything already at the new name; when the name is taken, the script stops and says where the profile is held.
When the profile is back but the empty holding folder cannot be removed, the script stops, says the profile is back at its path, and moves nothing again.
To start the worker, the script records `.config`'s device and inode and arms the cleanup that lifts the flag from that folder, then makes it immutable with `chattr +i` and checks that the profile's path leads to the folder it backed up or restored, inside that same locked `.config`; it stops if not.
While `.config` is immutable, nothing the account runs can rename or replace `.config` or the profile in it; the account still writes inside the profile, but cannot add or remove entries directly in `.config`.
The script keeps the flag on until the worker's main process, or a process it started, holds a file inside the profile open, which shows that the worker's run, its systemd invocation, opened the verified profile; a worker that opens none within 60 seconds is stopped.
Then the script lifts the flag on the folder it set it on and checks that it is off; on a stop it lifts the flag on its way out and says so if it cannot.
It reports success only when, 20 seconds later, the same invocation is still active; a worker that is not active, or that restarted (the unit has `Restart=always`), is stopped, since nothing shows its new run opened the verified profile.
A start that systemd reports as an error is stopped the same way.
Each such stop reads the worker's state afterwards and says it stopped, is still running, or is unknown when systemd does not report a state; the script never takes a state it could not read for a stopped or running worker, including when it stops the worker before the backup.
A run killed while the flag is on leaves `.config` immutable, which `sudo chattr -i /home/infinitary/.config` undoes.
Rollback replaces a symlink at the unit file's name instead of writing through it, and stops if a folder holds that name.
Every copy, move and comparison step stops on failure with a `STOPPED:` line that names the backup folder, and leaves the worker stopped.

`scripts/fork/nuc/rehearsal/run.sh <script> <package folder> <output folder>` rehearses one copy of the script as root in a throwaway privileged Ubuntu 24.04 container with no network.
It creates a colima VM of its own for the run without making it the active Docker context, names that VM's socket on every Docker call, checks that the engine answering is that VM, and deletes the VM at the end, so the privileged container never runs on another Docker engine.
It claims only a VM name for which colima keeps no settings, machine, data disk or disk record, deletes exactly those with `colima delete --data`, since colima keeps the data disk otherwise, and fails with the command to delete them if any is left.
The package folder holds both DEBs and the fork DEB's `.sha256`, whose digests the script checks.
The container's home folder and `/var/backups` are Docker volumes on the VM's own filesystem, since overlayfs refuses to make a 0,0 device.
`inside.sh` builds a profile with eight mode-000 work directories, two 0,0 devices, fourteen entries owned by UIDs 297110 and 297607 and fractional modification times, and checks that the account cannot read the work directories but can read every other entry.
It runs `cutover` and `rollback` with stand-ins for the systemd user manager, apt-get, dpkg-query and the launcher, and compares the backup and the restored profile with the original entry by entry, by its own listing rather than the script's; a listing that fails counts as a difference.
Each scenario keeps its listing of the profile before cutover in the output folder.
It checks that the backup and its record are root's alone, that a symlink at the unit file's name is replaced and a folder there stops rollback, that a symlinked `.config` or a folder already at the set-aside name stops rollback before anything moves, that a folder made at the profile's name while root holds the profile stops cutover or rollback with the profile held and unchanged, that a failed move into the holding folder or a holding folder that cannot be removed leaves the profile at its path, that a folder swapped in at the profile's path before the worker starts stops it, that the account cannot move the profile or `.config` while the worker starts, that `.config` is immutable and the verified profile is at its path when the stand-in worker opens it, as the stand-in itself observes, that a worker which opens nothing in the profile or restarts after opening it is stopped, that a stop that fails is reported as failed, that a start systemd reports as an error is stopped, that a state systemd stops reporting is called unknown, that `chattr` reporting a failure after it set the flag stops the start with the flag lifted, that `.config` is not left immutable, and that a fork package reached through a symlink is backed up as bytes rollback can still install once the symlink's target is gone.
Then it makes each copy, move and comparison step fail in turn, through a `cp` or `mv` placed ahead of the real one on PATH, including copies of either package whose bytes come out wrong, and checks the exit status, the `STOPPED:` line's backup folder, the stopped worker and, for cutover, the unchanged package and the unchanged profile back at its path.
It prints a `PASS` or `FAIL` line for each check, the SHA-256 of the script it ran, and exits non-zero on any failure.
The rehearsal never installs either package.
