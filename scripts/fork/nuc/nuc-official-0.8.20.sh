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
UNITS="$HOMEDIR/.config/systemd/user"
NEW_DEB="$HOMEDIR/infinitary-official-deb/infinitary-0.8.20-linux-amd64.deb"
NEW_SHA=ca9dc8ad38f073d9e6761552d33df257059d4f7d7d416668706766113b1009fe
OLD_DEB=/srv/infinitary-fork/releases/v0.8.18-alpha.1001/infinitary-0.8.18-alpha.1001-linux-amd64.deb
OLD_SHA=20a0e4b59414ff03504b7d6c95fa9b1884e13d2201bf3d0cc54f2a112897ea3e
LAUNCHER=/opt/infinitary/resources/launcher/infinitary
# Root keeps the backup, the copies of both packages it installs, and the record of the
# backup's folder where the account cannot reach them, so nothing the account changes between a
# check and its use reaches root.
BACKUPS=/var/backups/infinitary-pilot-0.8.20
MARK="$BACKUPS/backup-path"
HOLD=.infinitary-pilot-hold

[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
us() { systemctl --user -M "$ACCT@" "$@"; }
say() { echo; echo "== $(date '+%F %T') $*"; }
fail() { echo; echo "STOPPED: $*"; echo "Nothing more was changed. Tell the crew; do not reset the profile or edit /usr/bin/infinitary."; exit 1; }
sha_ok() { echo "$2  $1" | sha256sum -c - >/dev/null 2>&1; }

# Root works in one of the account's folders only from inside it, entered when no symlink was on
# its path, and names what is in it relative to it: the account can rename or replace the names
# above it afterwards, but cannot send a root copy, move or write anywhere else.
enter() { cd -P -- "$1" 2>/dev/null && [ "$(pwd -P)" = "$1" ]; }

# Root copies, compares and restores the profile inside a folder it makes beside it, owned by root
# with mode 700. The account can neither look inside that folder nor move it to another one, so
# nothing it runs can change or replace the held profile between root's checks and their use.
hold() {
  enter "$HOMEDIR/.config" && mkdir -m 700 -- "$HOLD" && enter "$HOMEDIR/.config/$HOLD" &&
    [ "$(stat -c '%u %a' .)" = "0 700" ]
}
# Puts the held profile back at its name. mv -n renames without replacing, so it fails while
# anything, even a symlink, holds that name, and the profile stays held.
hand_back() { mv -n -T infinitary ../infinitary && [ ! -e infinitary ] && [ ! -L infinitary ]; }
# Removes the empty holding folder; the move back is done first and never repeated.
leave_hold() { cd .. && rmdir -- "$HOLD"; }
# Stops after putting whatever is held back at its name, or says where the profile is held.
held_fail() {
  if [ -e infinitary ] || [ -L infinitary ]; then
    hand_back || fail "$1 The profile is held, unchanged, at $HOMEDIR/.config/$HOLD/infinitary."
  fi
  leave_hold || set -- "$1 The empty holding folder $HOMEDIR/.config/$HOLD was not removed."
  fail "$1"
}

# The worker opens the profile by its path once systemd starts it. Root makes .config immutable,
# so nothing the account runs can rename or replace .config or the profile in it, and keeps its
# working folder in that locked .config until it lifts the flag again; the account still writes
# inside the profile. LOCKED is the locked folder's device and inode, recorded, with the EXIT
# trap armed, before the flag is set, so a run that stops at any point after it tries to set the
# flag lifts it from that folder on its way out.
LOCKED=
TAIL=
not_immutable() { local a; a="$(lsattr -d -- "$1")" && [[ "${a%% *}" != *i* ]]; }
lock_config() {
  enter "$HOMEDIR/.config" && not_immutable . && LOCKED="$(stat -c '%d:%i' .)" &&
    trap unlock_on_exit EXIT && chattr +i .
}
# Lifts only the flag this run set, on the folder it set it on.
unlock_config() {
  [ -n "$LOCKED" ] && [ "$(stat -c '%d:%i' .)" = "$LOCKED" ] && chattr -i . && not_immutable . && LOCKED=
}
unlock_on_exit() {
  [ -z "$LOCKED" ] || unlock_config ||
    echo "STOPPED: $HOMEDIR/.config is still immutable. Lift the flag with: sudo chattr -i $HOMEDIR/.config. $TAIL"
}
# True while the profile's path, with no symlink on it, leads to the verified folder ($1, its
# device and inode) inside the locked .config.
in_place() { (enter "$PROFILE" && [ "$(stat -c '%d:%i' . ..)" = "$1"$'\n'"$LOCKED" ]); }
# Reads the unit's run into ACTIVE, INVOCATION and MAIN, by name: systemctl show prints the
# properties in its own order. A restart, which the unit's Restart=always makes, is a new
# invocation. It fails unless systemctl answered with all three, so a state it could not read is
# never taken for one it read.
read_unit() {
  local out k v n=0
  ACTIVE=; INVOCATION=; MAIN=
  out="$(us show -p ActiveState -p InvocationID -p MainPID "$UNIT")" || return 1
  while IFS== read -r k v; do
    case "$k" in
      ActiveState) ACTIVE="$v"; n=$((n + 1)) ;;
      InvocationID) INVOCATION="$v"; n=$((n + 1)) ;;
      MainPID) MAIN="$v"; n=$((n + 1)) ;;
    esac
  done <<< "$out"
  [ "$n" = 3 ] && [ -n "$ACTIVE" ] && [[ "$MAIN" =~ ^[0-9]+$ ]]
}
# Prints the unit's ActiveState, and fails when systemctl gives none.
unit_state() { local s; s="$(us show -p ActiveState --value "$UNIT")" && [ -n "$s" ] && echo "$s"; }
# Sets OPENED to the invocation whose main process, or a process it started, holds a file inside
# the profile open, read before and after the look so a restart in between is not counted. While
# .config is locked, every path inside the profile is inside the verified profile.
OPENED=
worker_opened() {
  local inv p f
  read_unit && [ "$ACTIVE" = active ] && [ -n "$INVOCATION" ] && [ "$MAIN" -gt 0 ] || return 1
  inv="$INVOCATION"
  for p in $(ps -e -o pid= -o ppid= | awk -v root="$MAIN" '{ up[$1] = $2 }
      END { for (p in up) { q = p; while (q != root && (q in up) && q > 1) q = up[q]; if (q == root) print p } }'); do
    for f in /proc/"$p"/fd/*; do
      case "$(readlink "$f" 2>/dev/null)" in
        "$PROFILE"/*) read_unit && [ "$INVOCATION" = "$inv" ] && OPENED="$inv"; return ;;
      esac
    done
  done
  return 1
}
# Stops the worker after a start the script cannot accept, and says what it then reads: stopped,
# still running, or unknown when its state cannot be read.
halt() {
  local s how
  us stop "$UNIT" || true
  if s="$(unit_state)"; then
    case "$s" in inactive | failed) how="so it was stopped; it is $s" ;; *) how="and stopping it failed; it is $s" ;; esac
  else
    how="and whether it stopped is unknown, since its state could not be read"
  fi
  fail "$1, $how. $TAIL"
}
# Starts the worker on the verified profile, whose device and inode are $1; $2 ends each STOPPED
# line. The flag stays on until the worker holds a file in the profile open. Success needs that
# same invocation still active 20 seconds later and the flag off again.
start_worker() {
  TAIL="$2"
  lock_config || fail "$HOMEDIR/.config was not made immutable for the worker's start; the worker stays stopped. $2"
  in_place "$1" || fail "$PROFILE is no longer the verified profile; the worker stays stopped. $2"
  us start "$UNIT" || halt "systemd reported an error starting the worker"
  local i
  for i in $(seq 60); do worker_opened && break; sleep 1; done
  [ -n "$OPENED" ] || halt "the worker held no file in $PROFILE open within 60 seconds"
  echo "the worker has the verified profile open (invocation $OPENED)"
  unlock_config || fail "$HOMEDIR/.config is still immutable; the worker is $(unit_state || echo "in a state that could not be read"). Lift the flag with: sudo chattr -i $HOMEDIR/.config. $2"
  trap - EXIT
  cd /
  sleep 20
  read_unit || halt "the worker's state could not be read 20 seconds after its start"
  [ "$ACTIVE" = active ] || halt "the worker is not active 20 seconds after its start"
  [ "$INVOCATION" = "$OPENED" ] || halt "the worker restarted after it opened the verified profile (invocation $OPENED, now ${INVOCATION:-none}); nothing shows its new run opened that profile"
}

# Compares two trees without diff -r: GNU diff opens a character device whose copy has another
# ctime, and an overlayfs whiteout (a 0,0 device) cannot be opened, so diff -r can fail on a
# correct copy of one. The listing holds each entry's type, mode, owner, group, device numbers and
# nanosecond modification time, each symlink's target and each regular file's SHA-256.
list_tree() {
  (cd "$1" && {
    find . -exec stat --printf '%F %a %u %g %t:%T %.9Y %n\0' {} + &&
      find . -type l -printf 'symlink %p -> %l\0' &&
      find . -type f -exec sha256sum -z {} +
  }) | LC_ALL=C sort -z
}

# Callers use it after ||, where set -e is off, so every failure is returned explicitly.
same_tree() {
  local t rc
  t="$(mktemp -d)" || return 1
  if list_tree "$1" > "$t/a" && list_tree "$2" > "$t/b"; then
    cmp -s "$t/a" "$t/b"; rc=$?
    [ "$rc" = 0 ] || diff <(tr '\0' '\n' < "$t/a") <(tr '\0' '\n' < "$t/b") | head -n 20
  else
    rc=1
  fi
  rm -rf "$t"
  return "$rc"
}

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
  local s
  us stop "$UNIT" || fail "the worker did not stop"
  s="$(unit_state)" || fail "the worker's state could not be read after its stop"
  case "$s" in inactive | failed) ;; *) fail "the worker is still $s" ;; esac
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
  say "space"; df -h /home /opt /var/backups; du -sh "$PROFILE" 2>/dev/null || true
  ;;
cutover)
  say "1. check both packages"
  sha_ok "$NEW_DEB" "$NEW_SHA" || fail "the official 0.8.20 deb is missing or does not match $NEW_SHA"
  sha_ok "$OLD_DEB" "$OLD_SHA" || fail "the fork rollback deb is missing or does not match $OLD_SHA"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.18~alpha.1001" ] || fail "the installed package is not fork 0.8.18-alpha.1001"
  (enter "$PROFILE") || fail "$PROFILE is not a folder, or a symlink is on its path"
  (enter "$UNITS") || fail "$UNITS is not a folder, or a symlink is on its path"
  NEED=$(( $(du -sk "$PROFILE" | cut -f1) + 1500000 ))
  FREE=$(df -Pk /var/backups | awk 'NR==2{print $4}')
  [ "$FREE" -gt "$NEED" ] || fail "not enough space in /var/backups for the backup (need ${NEED} KiB, free ${FREE} KiB)"
  say "2. stop the worker"; stop_worker
  B="$BACKUPS/$(date +%Y%m%d-%H%M%S)-pre-official-0.8.20"
  say "3. back up to $B"
  install -d -m 700 "$BACKUPS" "$B" || fail "the backup folder was not made; the worker stays stopped. Backup: $B"
  # Root copies, compares and restores the profile: only root reads the mode-000 overlayfs
  # work directories a rootless container leaves, and keeps their 0,0 character devices and
  # the files owned by subordinate UIDs exactly.
  hold || fail "the holding folder $HOMEDIR/.config/$HOLD was not made; the worker stays stopped. Backup: $B"
  mv -T ../infinitary infinitary && [ -d infinitary ] && [ ! -L infinitary ] || held_fail "$PROFILE was not moved into the holding folder; the worker stays stopped. Backup: $B"
  cp -a infinitary "$B/config-infinitary" || held_fail "the profile copy did not finish; the worker stays stopped. Backup: $B"
  same_tree infinitary "$B/config-infinitary" || held_fail "the profile copy differs from the profile; the worker stays stopped. Backup: $B"
  KEPT="$(stat -c '%d:%i' infinitary)"
  hand_back || fail "the profile was not put back at $PROFILE; the worker stays stopped. The profile is held, unchanged, at $HOMEDIR/.config/$HOLD/infinitary. Backup: $B"
  leave_hold || fail "the empty holding folder $HOMEDIR/.config/$HOLD was not removed; the profile is back at $PROFILE; the worker stays stopped. Backup: $B"
  enter "$UNITS" || fail "$UNITS is not a folder, or a symlink is on its path; the worker stays stopped. Backup: $B"
  cp -a . "$B/systemd-user" || fail "the user units copy did not finish; the worker stays stopped. Backup: $B"
  cd /
  install -d -m 700 "$B/system" || fail "the system folder of the backup was not made; the worker stays stopped. Backup: $B"
  cp -a /etc/sudoers.d/infinitary-infinitary /var/lib/dpkg/alternatives/infinitary "$B/system/" || fail "the sudoers rule and alternatives copy did not finish; the worker stays stopped. Backup: $B"
  if [ -f /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules ]; then
    cp -a /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules "$B/system/" || fail "the polkit rule copy did not finish; the worker stays stopped. Backup: $B"
  fi
  state > "$B/system/state-before.txt" 2>&1 || fail "the state record was not written; the worker stays stopped. Backup: $B"
  # Plain cp copies the bytes a symlinked package leads to, so only root's copy is installed.
  cp "$OLD_DEB" "$OLD_DEB.sha256" "$B/" || fail "the rollback deb copy did not finish; the worker stays stopped. Backup: $B"
  cp "$NEW_DEB" "$B/" || fail "the official deb copy did not finish; the worker stays stopped. Backup: $B"
  sha_ok "$B/$(basename "$OLD_DEB")" "$OLD_SHA" || fail "the rollback deb copy does not match; the worker stays stopped. Backup: $B"
  sha_ok "$B/$(basename "$NEW_DEB")" "$NEW_SHA" || fail "the official deb copy does not match; the worker stays stopped. Backup: $B"
  echo "$B" > "$MARK" || fail "the backup path was not recorded in $MARK; the worker stays stopped. Backup: $B"
  echo "backup verified: $(du -sh "$B" | cut -f1)"
  say "4. install official 0.8.20 (no purge)"
  apt-get install -y "$B/$(basename "$NEW_DEB")" || fail "apt did not finish; the worker stays stopped. Backup: $B"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.20" ] || fail "the package is not 0.8.20 after the install"
  [ "$(readlink -f /usr/bin/infinitary)" = "$LAUNCHER" ] || fail "/usr/bin/infinitary does not lead to the launcher"
  [ "$(runuser -u "$ACCT" -- /usr/bin/infinitary --version)" = "Infinitary 0.8.20" ] || fail "the command does not report 0.8.20"
  say "5. start the worker"; start_worker "$KEPT" "Backup: $B"
  say "done"; state
  echo; echo "Cut-over finished at $(date '+%F %T'). Backup: $B. Tell the crew to run the acceptance checks."
  ;;
rollback)
  [ -s "$MARK" ] || fail "no backup is recorded in $MARK"
  B="$(cat "$MARK")"
  case "$B" in "$BACKUPS"/*-pre-official-0.8.20) ;; *) fail "the recorded backup $B is not in $BACKUPS" ;; esac
  [ -d "$B/config-infinitary" ] || fail "backup $B has no profile copy"
  sha_ok "$B/$(basename "$OLD_DEB")" "$OLD_SHA" || fail "the rollback deb in $B is missing or does not match"
  say "1. stop the worker"; stop_worker
  ASIDE_NAME="infinitary.after-0.8.20-$(date +%Y%m%d-%H%M%S)"
  ASIDE="$HOMEDIR/.config/$ASIDE_NAME"
  enter "$HOMEDIR/.config" || fail "$HOMEDIR/.config is not a folder, or a symlink is on its path; the worker stays stopped. Backup: $B"
  # -T renames the profile itself, never into a folder at the new name; -n never replaces
  # anything already there.
  say "2. keep the 0.8.20 profile aside at $ASIDE"
  mv -n -T infinitary "$ASIDE_NAME" && [ ! -e infinitary ] && [ ! -L infinitary ] ||
    fail "the 0.8.20 profile was not moved aside, or $ASIDE was already there; the worker stays stopped. Backup: $B"
  cd /
  say "3. reinstall fork 0.8.18-alpha.1001"
  apt-get install -y --allow-downgrades "$B/$(basename "$OLD_DEB")" || fail "apt did not finish; the 0.8.20 profile is at $ASIDE"
  [ "$(dpkg-query -W -f '${Version}' infinitary)" = "0.8.18~alpha.1001" ] || fail "the package is not the fork after the reinstall"
  say "4. restore the pre-cut-over profile"
  hold || fail "the holding folder $HOMEDIR/.config/$HOLD was not made; the worker stays stopped. The 0.8.20 profile is at $ASIDE. Backup: $B"
  cp -a "$B/config-infinitary" infinitary || fail "the profile restore did not finish; the worker stays stopped. The partial restore is at $HOMEDIR/.config/$HOLD/infinitary. The 0.8.20 profile is at $ASIDE. Backup: $B"
  same_tree "$B/config-infinitary" infinitary || fail "the restored profile differs from the backup; the worker stays stopped. It is held at $HOMEDIR/.config/$HOLD/infinitary. The 0.8.20 profile is at $ASIDE. Backup: $B"
  KEPT="$(stat -c '%d:%i' infinitary)"
  hand_back || fail "the restored profile was not put at $PROFILE; the worker stays stopped. It is held at $HOMEDIR/.config/$HOLD/infinitary. The 0.8.20 profile is at $ASIDE. Backup: $B"
  leave_hold || fail "the empty holding folder $HOMEDIR/.config/$HOLD was not removed; the restored profile is at $PROFILE; the worker stays stopped. The 0.8.20 profile is at $ASIDE. Backup: $B"
  enter "$UNITS" || fail "$UNITS is not a folder, or a symlink is on its path; the worker stays stopped. Backup: $B"
  if [ -L "$UNIT" ] || ! cmp -s "$B/systemd-user/$UNIT" "$UNIT"; then
    # --remove-destination replaces a symlink at the unit's name instead of writing through it;
    # -T copies to that name itself and fails on a folder there instead of copying into it.
    cp -aT --remove-destination "$B/systemd-user/$UNIT" "$UNIT" || fail "the worker unit restore did not finish; the worker stays stopped. Backup: $B"
    us daemon-reload
  fi
  cd /
  say "5. start the worker"; start_worker "$KEPT" "The 0.8.20 profile is at $ASIDE. Backup: $B"
  say "done"; state
  echo; echo "Rollback finished at $(date '+%F %T'). The 0.8.20 profile is kept at $ASIDE."
  ;;
*) echo "usage: sudo bash $0 preflight|cutover|rollback"; exit 2 ;;
esac
