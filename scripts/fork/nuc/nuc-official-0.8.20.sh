#!/bin/bash
# Official Infinitary 0.8.20 pilot on the NUC's work computer (Ubuntu 24.04, DEB).
# Run in your own terminal on the NUC, as an administrator:
#   sudo bash nuc-official-0.8.20.sh preflight   # reads only
#   sudo bash nuc-official-0.8.20.sh cutover     # stop worker, back up, install 0.8.20, start worker
#   sudo bash nuc-official-0.8.20.sh rollback    # stop worker, keep new profile aside, reinstall fork, restore backup
# It never purges the package, never resets a profile and never edits the command link.
set -euo pipefail
ACCT=infinitary
UNIT=com.getinfinitary.infinitary.work.service
HOMEDIR="/home/$ACCT"
PROFILE="$HOMEDIR/.config/infinitary"
NEW_DEB="$HOMEDIR/infinitary-official-deb/infinitary-0.8.20-linux-amd64.deb"
NEW_SHA=ca9dc8ad38f073d9e6761552d33df257059d4f7d7d416668706766113b1009fe
OLD_DEB=/srv/infinitary-fork/releases/v0.8.18-alpha.1001/infinitary-0.8.18-alpha.1001-linux-amd64.deb
OLD_SHA=20a0e4b59414ff03504b7d6c95fa9b1884e13d2201bf3d0cc54f2a112897ea3e
LAUNCHER=/opt/infinitary/resources/launcher/infinitary
MARK="$HOMEDIR/infinitary-pilot-0.8.20.backup-path"

[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
us() { systemctl --user -M "$ACCT@" "$@"; }
say() { echo; echo "== $(date '+%F %T') $*"; }
fail() { echo; echo "STOPPED: $*"; echo "Nothing more was changed. Tell the crew; do not reset the profile or edit /usr/bin/infinitary."; exit 1; }
sha_ok() { echo "$2  $1" | sha256sum -c - >/dev/null 2>&1; }

state() {
  dpkg-query -W -f '${Package} ${Version} ${Status}\n' infinitary || true
  echo "command: $(command -v infinitary || echo none) -> $(readlink -f /usr/bin/infinitary 2>/dev/null || echo none)"
  runuser -u "$ACCT" -- /usr/bin/infinitary --version 2>&1 || true
  update-alternatives --display infinitary 2>&1 | sed -n '1,3p' || true
  grep -h '^DOWNLOAD_BASE' /opt/infinitary/resources/updater/infinitary-update 2>/dev/null || true
  echo "worker: $(us is-active "$UNIT" 2>&1 || true)"
  us show -p MainPID -p NRestarts -p ActiveEnterTimestamp "$UNIT" 2>&1 || true
  ls -l /etc/sudoers.d/infinitary-infinitary /usr/share/polkit-1/actions/app.infinitary.secrets.approve.policy 2>&1 || true
}

stop_worker() {
  us stop "$UNIT" || fail "the worker did not stop"
  ! us is-active --quiet "$UNIT" || fail "the worker is still active"
  sleep 3
  if pgrep -u "$ACCT" -f '^/opt/infinitary/' >/dev/null; then
    pgrep -a -u "$ACCT" -f '^/opt/infinitary/' || true
    fail "Infinitary programs of $ACCT are still running"
  fi
  echo "worker stopped"
}

case "${1:-}" in
preflight)
  say "packages"; sha_ok "$NEW_DEB" "$NEW_SHA" && echo "official 0.8.20 deb: verified" || echo "official 0.8.20 deb: MISSING or WRONG"
  sha_ok "$OLD_DEB" "$OLD_SHA" && echo "fork 0.8.18-alpha.1001 deb: verified" || echo "fork deb: MISSING or WRONG"
  say "installed"; state
  say "space"; df -h /home /opt; du -sh "$PROFILE" 2>/dev/null || true
  ;;
cutover)
  say "1. check both packages"
  sha_ok "$NEW_DEB" "$NEW_SHA" || fail "the official 0.8.20 deb is missing or does not match $NEW_SHA"
  sha_ok "$OLD_DEB" "$OLD_SHA" || fail "the fork rollback deb is missing or does not match $OLD_SHA"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.18~alpha.1001" ] || fail "the installed package is not fork 0.8.18-alpha.1001"
  NEED=$(( $(du -sk "$PROFILE" | cut -f1) + 1500000 ))
  FREE=$(df -Pk "$HOMEDIR" | awk 'NR==2{print $4}')
  [ "$FREE" -gt "$NEED" ] || fail "not enough space in $HOMEDIR for the backup (need ${NEED} KiB, free ${FREE} KiB)"
  say "2. stop the worker"; stop_worker
  B="$HOMEDIR/infinitary-backup-$(date +%Y%m%d-%H%M%S)-pre-official-0.8.20"
  say "3. back up to $B"
  install -d -m 700 -o "$ACCT" -g "$ACCT" "$B"
  runuser -u "$ACCT" -- cp -a "$PROFILE" "$B/config-infinitary"
  runuser -u "$ACCT" -- cp -a "$HOMEDIR/.config/systemd/user" "$B/systemd-user"
  install -d -m 700 "$B/system"
  cp -a /etc/sudoers.d/infinitary-infinitary /var/lib/dpkg/alternatives/infinitary "$B/system/"
  [ -f /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules ] && cp -a /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules "$B/system/"
  state > "$B/system/state-before.txt" 2>&1
  cp -a "$OLD_DEB" "$OLD_DEB.sha256" "$B/"
  runuser -u "$ACCT" -- diff -r --no-dereference "$PROFILE" "$B/config-infinitary" >/dev/null || fail "the profile copy differs from the profile; the worker stays stopped"
  sha_ok "$B/$(basename "$OLD_DEB")" "$OLD_SHA" || fail "the rollback deb copy does not match"
  echo "$B" > "$MARK"; chown "$ACCT:$ACCT" "$MARK"
  echo "backup verified: $(du -sh "$B" | cut -f1)"
  say "4. install official 0.8.20 (no purge)"
  apt-get install -y "$NEW_DEB" || fail "apt did not finish; the worker stays stopped. Backup: $B"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.20" ] || fail "the package is not 0.8.20 after the install"
  [ "$(readlink -f /usr/bin/infinitary)" = "$LAUNCHER" ] || fail "/usr/bin/infinitary does not lead to the launcher"
  [ "$(runuser -u "$ACCT" -- /usr/bin/infinitary --version)" = "Infinitary 0.8.20" ] || fail "the command does not report 0.8.20"
  say "5. start the worker"
  us start "$UNIT" || fail "the worker did not start; backup: $B"
  sleep 20
  us is-active --quiet "$UNIT" || fail "the worker is not active 20 seconds after its start"
  say "done"; state
  echo; echo "Cut-over finished at $(date '+%F %T'). Backup: $B. Tell the crew to run the acceptance checks."
  ;;
rollback)
  [ -s "$MARK" ] || fail "no backup is recorded in $MARK"
  B="$(cat "$MARK")"; [ -d "$B/config-infinitary" ] || fail "backup $B has no profile copy"
  sha_ok "$B/$(basename "$OLD_DEB")" "$OLD_SHA" || fail "the rollback deb in $B is missing or does not match"
  say "1. stop the worker"; stop_worker
  ASIDE="$PROFILE.after-0.8.20-$(date +%Y%m%d-%H%M%S)"
  say "2. keep the 0.8.20 profile aside at $ASIDE"; mv "$PROFILE" "$ASIDE"
  say "3. reinstall fork 0.8.18-alpha.1001"
  apt-get install -y --allow-downgrades "$B/$(basename "$OLD_DEB")" || fail "apt did not finish; the 0.8.20 profile is at $ASIDE"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.18~alpha.1001" ] || fail "the package is not the fork after the reinstall"
  say "4. restore the pre-cut-over profile"
  runuser -u "$ACCT" -- cp -a "$B/config-infinitary" "$PROFILE"
  if ! cmp -s "$B/systemd-user/$UNIT" "$HOMEDIR/.config/systemd/user/$UNIT"; then
    runuser -u "$ACCT" -- cp -a "$B/systemd-user/$UNIT" "$HOMEDIR/.config/systemd/user/$UNIT"; us daemon-reload
  fi
  say "5. start the worker"; us start "$UNIT" || fail "the worker did not start"
  sleep 20; us is-active --quiet "$UNIT" || fail "the worker is not active 20 seconds after its start"
  say "done"; state
  echo; echo "Rollback finished at $(date '+%F %T'). The 0.8.20 profile is kept at $ASIDE."
  ;;
*) echo "usage: sudo bash $0 preflight|cutover|rollback"; exit 2 ;;
esac
