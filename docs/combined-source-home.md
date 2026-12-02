# Combined source home

The combined source home runs one tested, detached commit from a dedicated checkout under a user systemd service.
It does not use a locally packaged Debian build, the installed launcher's drop-in or an update-feed override.
Keep Chromium's sandbox and the reviewed AppArmor profile enabled.
The source starter supplies the exact source identity to Match; a detached checkout has no tracking branch for an in-app source update.

## Prepare a candidate

Check upstream main and merge its new commits on Tuesday, Thursday and Saturday in Perth time.
Check earlier for relevant security or reliability fixes.
In a staging checkout, fetch both upstream main and the combined branch, and record both input commits.
Merge upstream main into the combined branch without rebasing or rewriting its history.
Keep a list of fork-only fixes; submit each separately upstream where possible and remove redundant workarounds only after verifying the upstream replacement.
Resolve conflicts without discarding accepted fork changes.
If a merge or check fails, leave the home at its last tested commit and record the blocker.

Check out the resulting commit detached in staging.
Use the Node and pnpm versions declared by that commit, install with `pnpm install --frozen-lockfile`, prepare generated assets and build, then run the project gate and the relevant tests.
Record the tested commit, included upstream commit, remaining fork-only fixes and resolved Electron path.
A new Electron path needs its reviewed AppArmor profile installed and loaded before promotion; do not bypass the sandbox.

## Install and start

Rehearse the full procedure on disposable Ubuntu before changing a live home.
Get separate maintenance consent before interrupting a live home.
Wait for active writers to finish, stop the existing service and keep a fresh private versioned recovery copy of the saved data, including database WAL files.
Keep the app's own rolling `before-source-run` copy as well.
Do not copy a database while its writer remains active.

Promote only the tested commit to the dedicated runtime checkout, detached, then install its frozen dependencies and generated assets using its declared toolchain.
Copy `scripts/combined-source-home/infinitary-combined-source` to `~/.local/libexec/infinitary-combined-source` and make it executable.
Copy `scripts/combined-source-home/infinitary-combined-source.service` to `~/.config/systemd/user/infinitary-combined-source.service`.
Create a private `~/.config/infinitary-combined-source.env` containing absolute `SOURCE_DIR` and `NODE_DIR` paths and the full 40-character `SOURCE_COMMIT`.
`NODE_DIR` contains the tested `node` and `pnpm` executables.
The launcher refuses a different commit, a branch checkout, tracked edits or missing runtime and dependencies.
It runs the development preparation and then starts the source starter directly, so the service's stop signal reaches the app.

During the approved cutover, move the installed unit file and its temporary drop-in folder into a private archive, then remove the broken source boot link.
Mask the installed launcher, reload the user service manager, and enable and start only the source unit.
User linger must already be enabled for a boot without login; arrange any change to it separately.
The unit stops on exit 78 and limits other failures to three starts in five minutes.
Do not remove the stable package as part of this procedure; its removal and preservation of its Secrets approval policy are a separate administrator step.

Verify the active and enabled units, linger, journal, detached commit, advertised source identity, sandbox and AppArmor, saved work and paired computers.
Verify that Check for updates offers no install and that Match can read the expected commit.
Record the running commit, included upstream commit, remaining fork-only fixes and whether an actual boot was tested.

## Recovery

If promotion fails before migration, return to the last compatible source commit and verify it.
After migration, prefer a compatible forward repair.
Restoring an earlier saved-data copy discards subsequent work and requires a separate decision.
Never restart an older build repeatedly against incompatible data.
