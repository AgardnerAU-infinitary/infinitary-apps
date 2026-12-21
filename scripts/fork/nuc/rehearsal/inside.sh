#!/bin/bash
# Rehearses nuc-official-0.8.20.sh's profile backup, compare and rollback restore as root, on a
# profile that reproduces what a dropped task's rootless Docker left on the NUC: eight mode-000
# overlayfs work directories, two 0,0 character devices inside them, and fourteen entries owned
# by the subordinate UIDs 297110 and 297607.
# It creates the infinitary account and writes under /etc, /opt, /srv and /usr/bin, so it runs
# only inside the throwaway container run.sh starts: usage, there, inside.sh <script> <debs> <out>.
set -uo pipefail
SCRIPT="$1"; DEBS="$2"; OUT="$3"
HERE="$(cd "$(dirname "$0")" && pwd)"

ACCT=infinitary
HOMEDIR=/home/infinitary
PROFILE="$HOMEDIR/.config/infinitary"
UNITDIR="$HOMEDIR/.config/systemd/user"
UNIT=com.getinfinitary.infinitary.work.service
BACKUPS=/var/backups/infinitary-pilot-0.8.20
MARK="$BACKUPS/backup-path"
OLD_DEB=/srv/infinitary-fork/releases/v0.8.18-alpha.1001/infinitary-0.8.18-alpha.1001-linux-amd64.deb
NEW_DEB="$HOMEDIR/infinitary-official-deb/infinitary-0.8.20-linux-amd64.deb"
LAUNCHER=/opt/infinitary/resources/launcher/infinitary
SNAP_REL=moved-away/00000000-0000-4000-8000-000000000001/crewmates/0000c0de/temp/rd/data/containerd/daemon/io.containerd.snapshotter.v1.overlayfs/snapshots
SNAP="$PROFILE/$SNAP_REL"
HELD="$HOMEDIR/.config/.infinitary-pilot-hold/infinitary"
STATE=/var/lib/rehearsal
STAND_INS="$HERE/bin:/usr/sbin:/usr/bin:/sbin:/bin"
FAULTS="$HERE/fault:$STAND_INS"

[ "$(id -u)" = 0 ] || { echo "inside.sh runs as root in a throwaway container"; exit 2; }
[ "${NUC_REHEARSAL_DISPOSABLE:-}" = yes ] || { echo "inside.sh changes the system it runs on; run it through run.sh"; exit 2; }
# A computer that already has the account is a real one, never a rehearsal.
! id "$ACCT" >/dev/null 2>&1 || { echo "the $ACCT account already exists here; refusing"; exit 2; }

passed=0; failed=0
check() { # description, then a command that must succeed
  local what="$1"; shift
  if "$@"; then echo "PASS $SCENARIO: $what"; passed=$((passed + 1)); else echo "FAIL $SCENARIO: $what"; failed=$((failed + 1)); fi
}

# Independent of the script's own compare: every entry's type, mode, owner, group, nanosecond
# modification time and symlink target, device numbers, and each regular file's SHA-256.
# Any find, stat or sha256sum failure fails it, so a partial listing never compares equal.
manifest() {
  (cd "$1" && {
    find . -printf '%y %m %U %G %T@ %p -> %l\n' &&
      find . \( -type c -o -type b \) -exec stat -c 'device %t:%T %n' {} + &&
      find . -type f -exec sha256sum {} +
  }) | LC_ALL=C sort
}
# Lists a tree into $OUT/manifest-<name>.txt and compares it with the scenario's listing before cutover.
same_as_before() {
  manifest "$1" > "$OUT/manifest-$2.txt" || { echo "  could not list $1"; return 1; }
  same_manifest "$BEFORE" "$OUT/manifest-$2.txt"
}

setup_system() {
  useradd -u 1007 -U -m -s /bin/bash "$ACCT"
  install -d -m 755 "$STATE"
  install -D -m 755 "$HERE/bin/infinitary-launcher" "$LAUNCHER"
  ln -s "$LAUNCHER" /etc/alternatives/infinitary
  ln -s /etc/alternatives/infinitary /usr/bin/infinitary
  printf 'auto\n/usr/bin/infinitary\n\n%s\n100\n\n' "$LAUNCHER" > /var/lib/dpkg/alternatives/infinitary
  install -D -m 440 /dev/null /etc/sudoers.d/infinitary-infinitary
  echo 'infinitary ALL=(root) NOPASSWD: /opt/infinitary/resources/updater/infinitary-update' > /etc/sudoers.d/infinitary-infinitary
  install -D -m 644 /dev/null /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules
  echo '// rehearsal copy of the secrets approval rule' > /etc/polkit-1/rules.d/40-infinitary-secrets-approve.rules
  install -D -m 644 "$DEBS/$(basename "$OLD_DEB")" "$OLD_DEB"
  install -D -m 644 "$DEBS/$(basename "$OLD_DEB").sha256" "$OLD_DEB.sha256"
  install -d -o "$ACCT" -g "$ACCT" "$(dirname "$NEW_DEB")"
  install -o "$ACCT" -g "$ACCT" -m 644 "$DEBS/$(basename "$NEW_DEB")" "$NEW_DEB"
  install -d -m 700 -o "$ACCT" -g "$ACCT" "$HOMEDIR/.config" "$UNITDIR"
}

write_unit() {
  # -r, since a scenario that puts a folder at the unit's name leaves it there when rollback fails.
  rm -rf "$UNITDIR/$UNIT"
  printf '[Service]\nExecStart=/opt/infinitary/infinitary --ozone-platform=x11 work run\n' > "$UNITDIR/$UNIT"
  chown "$ACCT:$ACCT" "$UNITDIR/$UNIT"
}

make_profile() {
  # Undo what an earlier scenario can leave when a script under test lets the account act: a
  # running stand-in worker, an immutable .config, or .config and the profile moved away.
  pkill -KILL -u "$ACCT" || true
  chattr -i "$HOMEDIR/.config" 2>/dev/null || true
  rm -rf "$HOMEDIR/.config-moved-at-start" "$PROFILE.moved-at-start"
  install -d -m 700 -o "$ACCT" -g "$ACCT" "$HOMEDIR/.config" "$UNITDIR"
  rm -rf "$PROFILE" "$PROFILE".after-0.8.20-* "$PROFILE.swapped" "$HOMEDIR/infinitary" "$(dirname "$HELD")" "$HOMEDIR"/infinitary-backup-* "$HOMEDIR"/infinitary-pilot-0.8.20.backup-path "$BACKUPS"
  install -d -m 700 "$PROFILE"
  mkdir -p "$PROFILE/work/tasks/task0001/evidence" "$PROFILE/empty"
  echo '{"inReach":true}' > "$PROFILE/work/home-reach.json"
  echo 'The home computer is in reach.' > "$PROFILE/work/service.log"
  printf '{"theme":"dark"}\n' > "$PROFILE/settings.json"; chmod 600 "$PROFILE/settings.json"
  echo 'read only' > "$PROFILE/work/read-only"; chmod 400 "$PROFILE/work/read-only"
  echo 'odd name' > "$PROFILE/name with spaces #1"
  ln -s tasks/task0001 "$PROFILE/work/current"
  ln -s no-such-target "$PROFILE/work/dangling"
  for n in 6 7 8 9 10 11 12 13; do mkdir -p "$SNAP/$n/fs" "$SNAP/$n/work/work"; done
  # Overlayfs whiteouts: character devices with major and minor 0.
  mknod "$SNAP/7/work/work/#229" c 0 0
  mknod "$SNAP/12/work/work/#24a" c 0 0
  local fs="$SNAP/6/fs" home="$SNAP/8/fs/home"
  mkdir -p "$fs/etc" "$fs/usr/bin" "$fs/tmp" "$fs/var/lib/app" "$home/u"
  echo 'root:x:0:0:root:/root:/bin/sh' > "$fs/etc/passwd"
  echo 'binary' > "$fs/usr/bin/su"
  echo 'rows' > "$fs/var/lib/app/db"
  ln -s usr/bin "$fs/bin"
  echo 'export PATH' > "$home/u/.profile"
  chown -R -h "$ACCT:$ACCT" "$PROFILE"
  # Fourteen entries owned by the subordinate UIDs a rootless container maps to.
  chown -h 297110:297110 "$fs/etc" "$fs/etc/passwd" "$fs/usr" "$fs/usr/bin" "$fs/usr/bin/su" "$fs/tmp" "$fs/bin"
  chown -h 297607:297607 "$fs/var" "$fs/var/lib" "$fs/var/lib/app" "$fs/var/lib/app/db"
  chown 297110:297110 "$home"
  chown 297607:297607 "$home/u"
  chown 297607:297110 "$home/u/.profile"
  # Modes after owners, since chown clears the setuid bit. As on the NUC, infinitary can read
  # every one of them; only the work directories below are closed to it.
  chmod 4755 "$fs/usr/bin/su"; chmod 1777 "$fs/tmp"; chmod 755 "$fs/var/lib/app"; chmod 644 "$fs/var/lib/app/db"
  chmod 755 "$home/u"; chmod 664 "$home/u/.profile"
  chmod 711 "$SNAP"/*/work
  chmod 000 "$SNAP"/*/work/work "$SNAP/7/work/work/#229" "$SNAP/12/work/work/#24a"
  # A fractional time, so a copy or compare that drops the nanoseconds shows.
  find "$PROFILE/moved-away" -depth -exec touch -h -d '2026-12-12 12:09:07.123456789' {} +
}

reset() {
  make_profile
  write_unit
  echo 0.8.18~alpha.1001 > "$STATE/version"
  echo active > "$STATE/worker"
  rm -f "$STATE/fault-hits" "$STATE/daemon-reloads" "$STATE/on-start" "$STATE/started" "$STATE/at-open" "$STATE/at-restart"
  # Each scenario keeps its own listing, so the normal run's stays in $OUT beside its results.
  BEFORE="$OUT/manifest-before-$SCENARIO.txt"
  manifest "$PROFILE" > "$BEFORE" || { echo "FAIL $SCENARIO: could not list the fixture profile"; exit 1; }
}

run_script() { # verb, log name, then optional VAR=value for env
  local verb="$1" log="$OUT/$2.log"; shift 2
  (cd / && env PATH="$STAND_INS" "$@" bash "$SCRIPT" "$verb") > "$log" 2>&1
  RC=$?
  LOG="$log"
}

stopped_line() { grep '^STOPPED:' "$LOG"; }
names_backup() { [ -n "$1" ] && stopped_line | grep -qF "$1"; }
backup_of_log() { sed -n 's/^== .* 3\. back up to //p' "$LOG" | head -n 1; }
same_trees() { # two folders, then a name for their listings in $OUT
  manifest "$1" > "$OUT/$3-a.txt" && manifest "$2" > "$OUT/$3-b.txt" || { echo "  could not list $1 or $2"; return 1; }
  same_manifest "$OUT/$3-a.txt" "$OUT/$3-b.txt"
}
# Folders owned by root with mode 700, and a file owned by root.
root_only() { [ "$(stat -c '%u %a' "$1")" = "0 700" ] && [ "$(stat -c '%u %a' "$2")" = "0 700" ] && [ "$(stat -c %u "$3")" = 0 ]; }
same_manifest() { cmp -s "$1" "$2" || { diff "$1" "$2" | head -n 20; false; }; }
# Fails when lsattr cannot read .config's flags, so a missing .config never passes.
not_immutable() { local a; a="$(lsattr -d "$HOMEDIR/.config")" && [[ "${a%% *}" != *i* ]]; }
# What the stand-in worker saw just before it opened the profile by its path: .config immutable,
# and at that path the folder that is there now. It is kept beside the scenario's log.
opened_under_lock() {
  cp "$STATE/at-open" "$OUT/$SCENARIO-at-open.txt" &&
    grep -q '^flags [^ ]*i' "$STATE/at-open" && grep -qx "profile $(stat -c %d:%i "$PROFILE")" "$STATE/at-open"
}
worker_is() { [ "$(cat "$STATE/worker")" = "$1" ]; }
version_is() { [ "$(cat "$STATE/version")" = "$1" ]; }

describe_exit() {
  echo "  exit status $RC; STOPPED line: $(stopped_line || echo none)"
  grep -m 5 -E 'Permission denied|injected failure' "$LOG" | sed 's/^/  /'
}

fixture_reproduces_nuc() {
  local m="$BEFORE"
  [ "$(grep -c "^d 0 1007 1007 .*/work/work -> $" "$m")" = 8 ] &&
    [ "$(grep -c '^c 0 1007 1007 ' "$m")" = 2 ] &&
    [ "$(grep -c '^device 0:0 ' "$m")" = 2 ] &&
    [ "$(awk '$1 ~ /^[dfl]$/ && ($3 ~ /^(297110|297607)$/ || $4 ~ /^(297110|297607)$/)' "$m" | wc -l)" = 14 ] &&
    grep -q '^f 4755 297110 297110 ' "$m"
}

echo "script: $SCRIPT"
echo "script sha256: $(sha256sum "$SCRIPT" | cut -d' ' -f1)"
echo "kernel $(uname -r); $(. /etc/os-release && echo "$PRETTY_NAME"); home on $(stat -f -c %T /home), backups on $(stat -f -c %T /var/backups); $(cp --version | head -n 1); $(diff --version | head -n 1)"
setup_system

SCENARIO=fixture
reset
check "the profile holds eight mode-000 work directories, two 0,0 character devices and fourteen subordinate-UID entries" fixture_reproduces_nuc
check "infinitary cannot read a mode-000 work directory" sh -c "! runuser -u $ACCT -- ls '$SNAP/7/work/work' >/dev/null 2>&1"
check "infinitary can read every other entry of the profile" sh -c "runuser -u $ACCT -- find '$PROFILE' -path '*/work/work' -prune -o -print >/dev/null"

SCENARIO=cutover
run_script cutover cutover
describe_exit
check "cutover exits 0" test "$RC" = 0
check "cutover prints no STOPPED line" sh -c "! grep -q '^STOPPED:' '$LOG'"
B="$(cat "$MARK" 2>/dev/null)"
check "the backup path is recorded" test -n "$B"
if [ -n "$B" ] && [ -d "$B/config-infinitary" ]; then
  check "the backup has every entry with the same type, mode, owner, group, device numbers, mtime, link target and contents" same_as_before "$B/config-infinitary" backup
  check "the backup holds the user units with their owner" same_trees "$UNITDIR" "$B/systemd-user" units
  check "the backup and its record are root's alone" root_only "$BACKUPS" "$B" "$MARK"
  check "the account cannot reach the backup" sh -c "! runuser -u $ACCT -- ls '$B' >/dev/null 2>&1"
  check "the official package was installed from the backup's verified copy" sh -c "grep -qF 'from $B/infinitary-0.8.20-linux-amd64.deb' '$LOG'"
else
  check "the backup holds a profile copy" false
fi
check "cutover leaves the profile itself unchanged" same_as_before "$PROFILE" after-cutover
check "official 0.8.20 is recorded as installed" version_is 0.8.20
check "the worker is started again" worker_is active
check "the worker opened the profile at its path while .config was immutable" opened_under_lock
check ".config is not left immutable" not_immutable

SCENARIO=rollback
if [ -n "$B" ]; then
  # What 0.8.20 changed while it ran: a new profile file, a changed mode and a changed unit.
  echo 'written by 0.8.20' > "$PROFILE/work/new-in-0.8.20"; chown "$ACCT:$ACCT" "$PROFILE/work/new-in-0.8.20"
  chmod 644 "$PROFILE/settings.json"
  echo '# 0.8.20' >> "$UNITDIR/$UNIT"
  run_script rollback rollback
  describe_exit
  check "rollback exits 0" test "$RC" = 0
  check "rollback prints no STOPPED line" sh -c "! grep -q '^STOPPED:' '$LOG'"
  check "the restored profile matches the profile before cutover entry for entry" same_as_before "$PROFILE" restored
  check "the 0.8.20 profile is kept aside" sh -c "ls -d '$PROFILE'.after-0.8.20-*/work/new-in-0.8.20 >/dev/null 2>&1"
  check "the worker unit is restored from the backup" cmp -s "$B/systemd-user/$UNIT" "$UNITDIR/$UNIT"
  check "the user units are reloaded after the unit restore" test -s "$STATE/daemon-reloads"
  check "fork 0.8.18-alpha.1001 is recorded as installed" version_is 0.8.18~alpha.1001
  check "the worker is started again" worker_is active
  check "the worker opened the profile at its path while .config was immutable" opened_under_lock
  check ".config is not left immutable" not_immutable
else
  check "rollback is rehearsed on the backup cutover recorded" false
fi

# A unit file the account replaced with a symlink is replaced, never written through.
SCENARIO=rollback-unit-symlink
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
echo 'root-owned file the unit symlink points at' > /etc/rehearsal-decoy
rm "$UNITDIR/$UNIT"; ln -s /etc/rehearsal-decoy "$UNITDIR/$UNIT"; chown -h "$ACCT:$ACCT" "$UNITDIR/$UNIT"
run_script rollback "$SCENARIO"
describe_exit
check "rollback exits 0" test "$RC" = 0
check "the unit is a regular file again, equal to the backup's" sh -c "[ ! -L '$UNITDIR/$UNIT' ] && cmp -s '$(cat "$MARK" 2>/dev/null)/systemd-user/$UNIT' '$UNITDIR/$UNIT'"
check "the file the symlink pointed at is unchanged" sh -c "[ \"\$(cat /etc/rehearsal-decoy)\" = 'root-owned file the unit symlink points at' ]"
rm -f /etc/rehearsal-decoy

# A folder at the unit file's name stops rollback, instead of the unit being copied into it.
SCENARIO=rollback-unit-folder
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
b="$(cat "$MARK" 2>/dev/null)"
rm "$UNITDIR/$UNIT"; mkdir "$UNITDIR/$UNIT"; chown "$ACCT:$ACCT" "$UNITDIR/$UNIT"
run_script rollback "$SCENARIO"
describe_exit
check "rollback exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "nothing is copied into the folder" sh -c "[ -z \"\$(ls -A '$UNITDIR/$UNIT')\" ]"
check "the worker stays stopped" worker_is inactive

# A .config the account replaced with a symlink stops rollback before root moves or writes there.
SCENARIO=rollback-config-symlink
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
b="$(cat "$MARK" 2>/dev/null)"
mv "$HOMEDIR/.config" "$HOMEDIR/.config-real"; ln -s .config-real "$HOMEDIR/.config"; chown -h "$ACCT:$ACCT" "$HOMEDIR/.config"
run_script rollback "$SCENARIO"
describe_exit
check "rollback exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the profile is not moved" test -d "$HOMEDIR/.config-real/infinitary"
check "the worker stays stopped" worker_is inactive
rm "$HOMEDIR/.config"; mv "$HOMEDIR/.config-real" "$HOMEDIR/.config"

# A fork package reached through a symlink is copied as bytes, so rollback still installs it after
# the file the symlink led to is gone.
SCENARIO=fork-deb-symlink
reset
mv "$OLD_DEB" "$OLD_DEB.real"; ln -s "$(basename "$OLD_DEB").real" "$OLD_DEB"
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
b="$(cat "$MARK" 2>/dev/null)"
check "the backup holds the fork package as a regular file" sh -c "[ -n '$b' ] && [ -f '$b/$(basename "$OLD_DEB")' ] && [ ! -L '$b/$(basename "$OLD_DEB")' ]"
rm "$OLD_DEB.real"
run_script rollback "$SCENARIO"
describe_exit
check "rollback exits 0" test "$RC" = 0
check "fork 0.8.18-alpha.1001 is recorded as installed" version_is 0.8.18~alpha.1001
check "rollback installed the backup's copy of the fork package" grep -qF "from $b/$(basename "$OLD_DEB")" "$LOG"
rm -f "$OLD_DEB"; install -m 644 "$DEBS/$(basename "$OLD_DEB")" "$OLD_DEB"

# A folder already at the name the 0.8.20 profile is moved aside to stops rollback, instead of the
# profile being moved into it.
SCENARIO=rollback-aside-exists
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
b="$(cat "$MARK" 2>/dev/null)"
# Rollback names the folder after the second it starts, after its three-second wait for the worker.
for s in $(seq 0 30); do
  d="$PROFILE.after-0.8.20-$(date -d "+$s seconds" +%Y%m%d-%H%M%S)"; mkdir "$d"; chown "$ACCT:$ACCT" "$d"
done
run_script rollback "$SCENARIO"
describe_exit
check "rollback exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the profile is not moved" test -f "$PROFILE/settings.json"
check "no folder in the way received the profile" sh -c "! ls -d '$PROFILE'.after-0.8.20-*/* >/dev/null 2>&1"
check "the worker stays stopped" worker_is inactive

# Each copy, move and compare step, made to fail in turn, must stop with a STOPPED line that
# names the backup and leave the worker stopped.
cutover_fault() { # name, then FAULT_ variables
  SCENARIO="$1"; shift
  reset
  run_script cutover "$SCENARIO" "$@"
  local b; b="$(backup_of_log)"
  describe_exit
  check "the injected fault was reached" test -s "$STATE/fault-hits"
  check "cutover exits 1" test "$RC" = 1
  check "the STOPPED line names the backup $b" names_backup "$b"
  check "the worker stays stopped" worker_is inactive
  check "the package is not changed" version_is 0.8.18~alpha.1001
  check "the profile is back at its path, unchanged" same_as_before "$PROFILE" "$SCENARIO-profile"
  check "no holding folder is left" test ! -e "$(dirname "$HELD")"
}
rollback_fault() {
  SCENARIO="$1"; shift
  reset
  run_script cutover "$SCENARIO-cutover"
  local b; b="$(cat "$MARK" 2>/dev/null)"
  check "the cutover before it finishes" test "$RC" = 0
  echo '# 0.8.20' >> "$UNITDIR/$UNIT"
  run_script rollback "$SCENARIO" "$@"
  describe_exit
  check "the injected fault was reached" test -s "$STATE/fault-hits"
  check "rollback exits 1" test "$RC" = 1
  check "the STOPPED line names the backup $b" names_backup "$b"
  check "the worker stays stopped" worker_is inactive
}
W="$SNAP_REL/7/work/work"
SUID="$SNAP_REL/6/fs/usr/bin/su"
cutover_fault fault-profile-copy FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-units-copy FAULT_TOOL=cp FAULT_MATCH=/systemd-user FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-sudoers-copy FAULT_TOOL=cp FAULT_MATCH=sudoers.d FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-polkit-copy FAULT_TOOL=cp FAULT_MATCH=polkit-1 FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-deb-copy FAULT_TOOL=cp FAULT_MATCH=.deb.sha256 FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-deb-copy-corrupt FAULT_TOOL=cp FAULT_MATCH=.deb.sha256 FAULT_KIND=corrupt FAULT_PATH="$(basename "$OLD_DEB")" PATH="$FAULTS"
cutover_fault fault-official-deb-copy FAULT_TOOL=cp FAULT_MATCH=infinitary-official-deb/ FAULT_KIND=exit PATH="$FAULTS"
cutover_fault fault-official-deb-copy-corrupt FAULT_TOOL=cp FAULT_MATCH=infinitary-official-deb/ FAULT_KIND=corrupt FAULT_PATH="$(basename "$NEW_DEB")" PATH="$FAULTS"
cutover_fault fault-copy-loses-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=owner FAULT_PATH="$SUID" PATH="$FAULTS"
cutover_fault fault-copy-loses-mode-000 FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=mode FAULT_PATH="$W" PATH="$FAULTS"
cutover_fault fault-copy-drops-nanoseconds FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=whole-second FAULT_PATH="$SNAP_REL/7/work/work/#229" PATH="$FAULTS"
cutover_fault fault-copy-changes-device-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=root-owner FAULT_PATH="$W/#229" PATH="$FAULTS"
rollback_fault fault-move-aside FAULT_TOOL=mv FAULT_MATCH=after-0.8.20 FAULT_KIND=exit PATH="$FAULTS"
rollback_fault fault-profile-restore FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=exit PATH="$FAULTS"
rollback_fault fault-restore-loses-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=owner FAULT_PATH="$SUID" PATH="$FAULTS"
rollback_fault fault-restore-changes-device-mode FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=mode FAULT_PATH="$SNAP_REL/12/work/work/#24a" PATH="$FAULTS"
rollback_fault fault-unit-restore FAULT_TOOL=cp FAULT_MATCH=work.service FAULT_KIND=exit PATH="$FAULTS"


# The account takes the profile's name while root holds the profile: root stops, replaces nothing
# and says where the unchanged profile is held.
SCENARIO=fault-handback-name-taken
reset
run_script cutover "$SCENARIO" FAULT_TOOL=mv FAULT_MATCH=../infinitary FAULT_KIND=occupy PATH="$FAULTS"
b="$(backup_of_log)"
describe_exit
check "the injected fault was reached" test -s "$STATE/fault-hits"
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line names where the profile is held" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'held, unchanged, at $HELD'"
check "the held profile is unchanged" same_as_before "$HELD" "$SCENARIO-held"
check "the folder at the profile's name is left empty" sh -c "[ -d '$PROFILE' ] && [ -z \"\$(ls -A '$PROFILE')\" ]"
check "the worker stays stopped" worker_is inactive
check "the package is not changed" version_is 0.8.18~alpha.1001

SCENARIO=fault-restore-handback-name-taken
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
b="$(cat "$MARK" 2>/dev/null)"
run_script rollback "$SCENARIO" FAULT_TOOL=mv FAULT_MATCH=../infinitary FAULT_KIND=occupy PATH="$FAULTS"
describe_exit
check "the injected fault was reached" test -s "$STATE/fault-hits"
check "rollback exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the restored profile is held, equal to the profile before cutover" same_as_before "$HELD" "$SCENARIO-held"
check "the folder at the profile's name is left empty" sh -c "[ -d '$PROFILE' ] && [ -z \"\$(ls -A '$PROFILE')\" ]"
check "the worker stays stopped" worker_is inactive

# The account swaps another folder in at the profile's path after root put the verified profile
# back: the worker is not started on it.
SCENARIO=fault-profile-swapped-before-start
reset
run_script cutover "$SCENARIO" FAULT_TOOL=cp FAULT_MATCH=sudoers.d FAULT_KIND=swap-profile FAULT_PATH="$PROFILE" PATH="$FAULTS"
b="$(backup_of_log)"
describe_exit
check "the injected fault was reached" test -s "$STATE/fault-hits"
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the worker stays stopped" worker_is inactive
check "the backed-up profile is the one moved aside, unchanged" same_as_before "$PROFILE.swapped" "$SCENARIO-swapped"
check ".config is not left immutable" not_immutable

rollback_fault fault-restored-profile-swapped-before-start FAULT_TOOL=cp FAULT_MATCH=work.service FAULT_KIND=swap-profile FAULT_PATH="$PROFILE" PATH="$FAULTS"
check "the restored profile is the one moved aside, unchanged" same_as_before "$PROFILE.swapped" "$SCENARIO-swapped"
check ".config is not left immutable" not_immutable

# The account's move into the holding folder fails: cutover stops and leaves the profile where it was.
cutover_fault fault-hold-move-in FAULT_TOOL=mv FAULT_MATCH=../infinitary FAULT_KIND=exit PATH="$FAULTS"

# The holding folder is not removed after the profile went back: the script stops, says the
# profile is back, and never moves it a second time.
SCENARIO=fault-hold-cleanup
reset
run_script cutover "$SCENARIO" FAULT_TOOL=rmdir FAULT_MATCH=.infinitary-pilot-hold FAULT_KIND=exit PATH="$FAULTS"
b="$(backup_of_log)"
describe_exit
check "the injected fault was reached" test -s "$STATE/fault-hits"
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says the profile is back at its path" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'the profile is back at $PROFILE'"
check "the profile is at its path, unchanged" same_as_before "$PROFILE" "$SCENARIO-profile"
check "the profile is not moved a second time" test ! -e "$HOMEDIR/infinitary"
check "the worker stays stopped" worker_is inactive
check "the package is not changed" version_is 0.8.18~alpha.1001

rollback_fault fault-restore-hold-cleanup FAULT_TOOL=rmdir FAULT_MATCH=.infinitary-pilot-hold FAULT_KIND=exit PATH="$FAULTS"
check "the STOPPED line says the restored profile is at its path" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'the restored profile is at $PROFILE'"
check "the restored profile is at its path, equal to the profile before cutover" same_as_before "$PROFILE" "$SCENARIO-profile"
check "the profile is not moved a second time" test ! -e "$HOMEDIR/infinitary"

# While the worker starts, the account tries to move the profile and .config away: both are
# refused, so the worker opens the verified profile, and .config is writable again afterwards.
ON_START="runuser -u $ACCT -- mv -T '$PROFILE' '$PROFILE.moved-at-start'; echo \"profile move: \$?\"; runuser -u $ACCT -- mv -T '$HOMEDIR/.config' '$HOMEDIR/.config-moved-at-start'; echo \"config move: \$?\""
started_on_verified_profile() {
  check "the account's moves ran while the worker started" test -s "$STATE/on-start"
  cp "$STATE/on-start" "$OUT/$SCENARIO-on-start.txt"
  check "the account's move of the profile during the start is refused" grep -qx 'profile move: 1' "$STATE/on-start"
  check "the account's move of .config during the start is refused" grep -qx 'config move: 1' "$STATE/on-start"
  check "both moves are refused as not permitted" test "$(grep -c 'Operation not permitted' "$STATE/on-start")" = 2
  check "the profile at its path is the verified one, unchanged" same_as_before "$PROFILE" "$SCENARIO-profile"
  check "the worker opened the profile at its path while .config was immutable" opened_under_lock
  check ".config is not left immutable" not_immutable
}
SCENARIO=cutover-start-pinned
reset
run_script cutover "$SCENARIO" REHEARSAL_ON_START="$ON_START"
describe_exit
check "cutover exits 0" test "$RC" = 0
started_on_verified_profile

SCENARIO=rollback-start-pinned
reset
run_script cutover "$SCENARIO-cutover"
check "the cutover before it finishes" test "$RC" = 0
run_script rollback "$SCENARIO" REHEARSAL_ON_START="$ON_START"
describe_exit
check "rollback exits 0" test "$RC" = 0
started_on_verified_profile

# A worker that never opens a file in the profile is stopped, since nothing shows it opened the
# verified one, and .config is unlocked.
SCENARIO=cutover-worker-opens-nothing
reset
run_script cutover "$SCENARIO" REHEARSAL_WORKER_OPENS=no
b="$(backup_of_log)"
describe_exit
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says the worker was stopped" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'so it was stopped; it is inactive'"
check "the worker is stopped" worker_is inactive
check "no process of the account is left" sh -c "! pgrep -u $ACCT >/dev/null"
check ".config is not left immutable" not_immutable

# A worker that restarts after it opened the profile is a new run that nothing shows opened the
# verified profile, so the script stops it.
SCENARIO=cutover-worker-restarts
reset
run_script cutover "$SCENARIO" REHEARSAL_WORKER_RESTARTS=yes
b="$(backup_of_log)"
describe_exit
check "the worker restarted after it opened the profile" test -s "$STATE/at-restart"
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says the worker restarted and was stopped" sh -c "grep '^STOPPED:' '$LOG' | grep -F 'restarted after it opened the verified profile' | grep -qF 'so it was stopped; it is inactive'"
check "the worker is stopped" worker_is inactive
check "no process of the account is left" sh -c "! pgrep -u $ACCT >/dev/null"

# A stop that fails after a start is reported as failed, with the worker's actual state.
SCENARIO=cutover-stop-fails
reset
run_script cutover "$SCENARIO" REHEARSAL_WORKER_OPENS=no REHEARSAL_STOP_FAILS_AFTER_START=yes
b="$(backup_of_log)"
describe_exit
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says stopping the worker failed and that it is active" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'and stopping it failed; it is active'"
check ".config is not left immutable" not_immutable

# systemd reports an error for a start that did start the worker: the script stops it with the
# same checked stop and says what it read.
SCENARIO=cutover-start-reports-error
reset
run_script cutover "$SCENARIO" REHEARSAL_START_FAILS=yes
b="$(backup_of_log)"
describe_exit
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says the start reported an error and the worker was stopped" sh -c "grep '^STOPPED:' '$LOG' | grep -F 'reported an error starting the worker' | grep -qF 'so it was stopped; it is inactive'"
check "the worker is stopped" worker_is inactive
check "no process of the account is left" sh -c "! pgrep -u $ACCT >/dev/null"
check ".config is not left immutable" not_immutable

# systemctl stops answering ten seconds after the start: the final read and the state after the
# stop are unknown, and the script says so rather than reporting the worker running or stopped.
SCENARIO=cutover-state-unreadable
reset
run_script cutover "$SCENARIO" REHEARSAL_SHOW_FAILS_AFTER=10
b="$(backup_of_log)"
describe_exit
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says the state could not be read and whether the worker stopped is unknown" sh -c "grep '^STOPPED:' '$LOG' | grep -F 'state could not be read 20 seconds after its start' | grep -qF 'whether it stopped is unknown'"
check ".config is not left immutable" not_immutable

# chattr sets the flag and still reports a failure: the script stops, and lifts the flag it set.
SCENARIO=fault-lock-reports-failure
reset
run_script cutover "$SCENARIO" FAULT_TOOL=chattr FAULT_MATCH=+i FAULT_KIND=done-but-fails PATH="$FAULTS"
b="$(backup_of_log)"
describe_exit
check "the injected fault was reached" test -s "$STATE/fault-hits"
check "cutover exits 1" test "$RC" = 1
check "the STOPPED line names the backup $b" names_backup "$b"
check "the STOPPED line says .config was not made immutable" sh -c "grep '^STOPPED:' '$LOG' | grep -qF 'was not made immutable'"
check "the worker stays stopped" worker_is inactive
check ".config is not left immutable" not_immutable

echo "RESULT: $passed passed, $failed failed"
[ "$failed" = 0 ]
