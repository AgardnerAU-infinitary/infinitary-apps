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
MARK="$HOMEDIR/infinitary-pilot-0.8.20.backup-path"
OLD_DEB=/srv/infinitary-fork/releases/v0.8.18-alpha.1001/infinitary-0.8.18-alpha.1001-linux-amd64.deb
NEW_DEB="$HOMEDIR/infinitary-official-deb/infinitary-0.8.20-linux-amd64.deb"
LAUNCHER=/opt/infinitary/resources/launcher/infinitary
SNAP_REL=moved-away/23dc2a01-8a5e-4178-885a-9cb1e3019caa/crewmates/795c2fe5/temp/rd/data/containerd/daemon/io.containerd.snapshotter.v1.overlayfs/snapshots
SNAP="$PROFILE/$SNAP_REL"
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
manifest() {
  (cd "$1" && {
    find . -printf '%y %m %U %G %T@ %p -> %l\n'
    find . \( -type c -o -type b \) -exec stat -c 'device %t:%T %n' {} +
    find . -type f -exec sha256sum {} +
  }) | LC_ALL=C sort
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
  printf '[Service]\nExecStart=/opt/infinitary/infinitary --ozone-platform=x11 work run\n' > "$UNITDIR/$UNIT"
  chown "$ACCT:$ACCT" "$UNITDIR/$UNIT"
}

make_profile() {
  rm -rf "$PROFILE" "$PROFILE".after-0.8.20-* "$HOMEDIR"/infinitary-backup-* "$MARK"
  install -d -m 700 "$PROFILE"
  mkdir -p "$PROFILE/work/tasks/f638d6de/evidence" "$PROFILE/empty"
  echo '{"inReach":true}' > "$PROFILE/work/home-reach.json"
  echo 'ag-mini-m6 is in reach.' > "$PROFILE/work/service.log"
  printf '{"theme":"dark"}\n' > "$PROFILE/settings.json"; chmod 600 "$PROFILE/settings.json"
  echo 'read only' > "$PROFILE/work/read-only"; chmod 400 "$PROFILE/work/read-only"
  echo 'odd name' > "$PROFILE/name with spaces #1"
  ln -s tasks/f638d6de "$PROFILE/work/current"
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
  find "$PROFILE/moved-away" -depth -exec touch -h -d '2026-12-12 12:09' {} +
}

reset() {
  make_profile
  write_unit
  echo 0.8.18~alpha.1001 > "$STATE/version"
  echo active > "$STATE/worker"
  rm -f "$STATE/fault-hits" "$STATE/daemon-reloads"
  manifest "$PROFILE" > "$OUT/manifest-before.txt"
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
same_manifest() { cmp -s "$1" "$2" || { diff "$1" "$2" | head -n 20; false; }; }
worker_is() { [ "$(cat "$STATE/worker")" = "$1" ]; }
version_is() { [ "$(cat "$STATE/version")" = "$1" ]; }

describe_exit() {
  echo "  exit status $RC; STOPPED line: $(stopped_line || echo none)"
  grep -m 5 -E 'Permission denied|injected failure' "$LOG" | sed 's/^/  /'
}

fixture_reproduces_nuc() {
  local m="$OUT/manifest-before.txt"
  [ "$(grep -c "^d 0 1007 1007 .*/work/work -> $" "$m")" = 8 ] &&
    [ "$(grep -c '^c 0 1007 1007 ' "$m")" = 2 ] &&
    [ "$(grep -c '^device 0:0 ' "$m")" = 2 ] &&
    [ "$(awk '$1 ~ /^[dfl]$/ && ($3 ~ /^(297110|297607)$/ || $4 ~ /^(297110|297607)$/)' "$m" | wc -l)" = 14 ] &&
    grep -q '^f 4755 297110 297110 ' "$m"
}

echo "script: $SCRIPT"
echo "script sha256: $(sha256sum "$SCRIPT" | cut -d' ' -f1)"
echo "kernel $(uname -r); $(. /etc/os-release && echo "$PRETTY_NAME"); home on $(stat -f -c %T /home); $(cp --version | head -n 1); $(diff --version | head -n 1)"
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
  manifest "$B/config-infinitary" > "$OUT/manifest-backup.txt"
  check "the backup has every entry with the same type, mode, owner, group, device numbers, mtime, link target and contents" same_manifest "$OUT/manifest-before.txt" "$OUT/manifest-backup.txt"
  manifest "$UNITDIR" > "$OUT/units-before.txt"; manifest "$B/systemd-user" > "$OUT/units-backup.txt"
  check "the backup holds the user units with their owner" same_manifest "$OUT/units-before.txt" "$OUT/units-backup.txt"
else
  check "the backup holds a profile copy" false
fi
manifest "$PROFILE" > "$OUT/manifest-after-cutover.txt"
check "cutover leaves the profile itself unchanged" same_manifest "$OUT/manifest-before.txt" "$OUT/manifest-after-cutover.txt"
check "official 0.8.20 is recorded as installed" version_is 0.8.20
check "the worker is started again" worker_is active

SCENARIO=rollback
if [ -z "$B" ]; then
  # The script's cutover made no backup; build one as root, as the staged script's own
  # backup would have looked, so the restore is still rehearsed.
  B="$HOMEDIR/infinitary-backup-harness-pre-official-0.8.20"
  install -d -m 700 -o "$ACCT" -g "$ACCT" "$B"
  cp -a "$PROFILE" "$B/config-infinitary"; cp -a "$UNITDIR" "$B/systemd-user"; cp -a "$OLD_DEB" "$OLD_DEB.sha256" "$B/"
  echo "$B" > "$MARK"
  echo 0.8.20 > "$STATE/version"
  echo "  cutover made no backup; the rehearsal made $B as root"
fi
# What 0.8.20 changed while it ran: a new profile file, a changed mode and a changed unit.
echo 'written by 0.8.20' > "$PROFILE/work/new-in-0.8.20"; chown "$ACCT:$ACCT" "$PROFILE/work/new-in-0.8.20"
chmod 644 "$PROFILE/settings.json"
echo '# 0.8.20' >> "$UNITDIR/$UNIT"
run_script rollback rollback
describe_exit
check "rollback exits 0" test "$RC" = 0
check "rollback prints no STOPPED line" sh -c "! grep -q '^STOPPED:' '$LOG'"
if [ -d "$PROFILE" ]; then
  manifest "$PROFILE" > "$OUT/manifest-restored.txt"
  check "the restored profile matches the profile before cutover entry for entry" same_manifest "$OUT/manifest-before.txt" "$OUT/manifest-restored.txt"
else
  check "the profile is restored" false
fi
check "the 0.8.20 profile is kept aside" sh -c "ls -d '$PROFILE'.after-0.8.20-*/work/new-in-0.8.20 >/dev/null 2>&1"
check "the worker unit is restored from the backup" cmp -s "$B/systemd-user/$UNIT" "$UNITDIR/$UNIT"
check "the user units are reloaded after the unit restore" test -s "$STATE/daemon-reloads"
check "fork 0.8.18-alpha.1001 is recorded as installed" version_is 0.8.18~alpha.1001
check "the worker is started again" worker_is active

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
cutover_fault fault-copy-loses-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=owner FAULT_PATH="$SUID" PATH="$FAULTS"
cutover_fault fault-copy-loses-mode-000 FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=mode FAULT_PATH="$W" PATH="$FAULTS"
cutover_fault fault-copy-changes-device-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=root-owner FAULT_PATH="$W/#229" PATH="$FAULTS"
rollback_fault fault-move-aside FAULT_TOOL=mv FAULT_MATCH=after-0.8.20 FAULT_KIND=exit PATH="$FAULTS"
rollback_fault fault-profile-restore FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=exit PATH="$FAULTS"
rollback_fault fault-restore-loses-owner FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=owner FAULT_PATH="$SUID" PATH="$FAULTS"
rollback_fault fault-restore-changes-device-mode FAULT_TOOL=cp FAULT_MATCH=/config-infinitary FAULT_KIND=mode FAULT_PATH="$SNAP_REL/12/work/work/#24a" PATH="$FAULTS"
rollback_fault fault-unit-restore FAULT_TOOL=cp FAULT_MATCH=work.service FAULT_KIND=exit PATH="$FAULTS"

echo "RESULT: $passed passed, $failed failed"
[ "$failed" = 0 ]
