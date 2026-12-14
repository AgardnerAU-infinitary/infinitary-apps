#!/bin/bash
# inside.sh - the phases the native fork rehearsal runs inside a disposable Ubuntu or Fedora container with
# systemd as PID 1 (docs/fork-rehearsal.md, "The native rehearsal"). It follows scripts/wsl-computer.sh's
# worker phases: the package's own program joins a stand-in home on the same container's loopback, and a
# sample reads what the package's service does. It reads facts and prints them; the driver judges them.
#
# usage: inside.sh <phase>
#   boot    root: waits for systemd and reads the worker's manager, linger and sessions
#   join    worker: joins the home whose one-use link is in /run/inf4/link
#   sample  worker: one reading of the joined service and the sandbox
set -uo pipefail
WORKER=worker
PROGRAM=/opt/infinitary/infinitary

user_session() {
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
}

installed_file() {
  find "$HOME/.config" -maxdepth 5 -path '*/work/installed.json' 2>/dev/null | head -n 1
}

field() {
  python3 -I -c '
import json, sys
value = json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print("" if value is None else value)
' "$1" "$2" 2>/dev/null
}

case "${1:-}" in
  boot)
    for _ in $(seq 120); do
      state="$(systemctl is-system-running 2>/dev/null || true)"
      [[ "$state" == running || "$state" == degraded ]] && break
      sleep 1
    done
    echo "systemd: $state"
    uid="$(id -u "$WORKER")"
    if [[ "$(loginctl show-user "$WORKER" -p Linger --value 2>/dev/null)" == yes ]]; then
      for _ in $(seq 60); do systemctl is-active --quiet "user@$uid.service" && break; sleep 1; done
    fi
    echo "user manager: $(systemctl is-active "user@$uid.service")"
    echo "linger: $(loginctl show-user "$WORKER" -p Linger --value)"
    q=$(loginctl list-sessions --no-legend 2>&1) && echo "sessions: $(echo "$q" | grep -c " $WORKER " || true)" || echo "sessions: query-failed"
    ;;
  join)
    user_session
    read -r link < /run/inf4/link
    printf 'yes\n' | "$PROGRAM" work join --background "$HOME/background.txt" "$link" > "$HOME/join.txt" 2>&1
    code=$?
    echo "join: exit $code; in the background: $(cat "$HOME/background.txt" 2>/dev/null || echo unknown)"
    exit "$code"
    ;;
  sample)
    user_session
    installed="$(installed_file)"
    label="" active="" pid="" args="" program="" unit=""
    if [[ -n "$installed" ]]; then
      label="$(field "$installed" service.label)"
      unit="$(field "$installed" service.file)"
    fi
    if [[ -n "$label" ]]; then
      active="$(systemctl --user show -p ActiveState --value "$label" 2>/dev/null)"
      pid="$(systemctl --user show -p MainPID --value "$label" 2>/dev/null)"
      [[ -n "$pid" && "$pid" != 0 && -r "/proc/$pid/cmdline" ]] && args="$(tr '\0' ' ' < "/proc/$pid/cmdline")"
      program="$(systemctl --user show -p ExecStart --value "$label" 2>/dev/null | sed -n 's/^{ path=\([^ ;]*\).*/\1/p' | head -n 1)"
    fi
    sandbox_off=no
    pgrep -u "$WORKER" -f -- '--no-sandbox' >/dev/null && sandbox_off=yes
    runs=none
    [[ "$program" == "$PROGRAM" ]] && runs=package
    [[ -n "$program" && "$program" != "$PROGRAM" ]] && runs=other
    # Chromium's sandbox, read from the running service: its child processes live in a pid namespace of their own
    # (NSpid names two ids), which a program run with --no-sandbox never makes.
    nested=0
    if [[ -n "$pid" && "$pid" != 0 ]]; then
      mapfile -t family < <(ps -u "$WORKER" -o pid=,ppid= | awk -v root="$pid" '{ parent[$1] = $2 } END { for (p in parent) { q = p; while (q != "" && q != 0) { if (q == root) { print p; break } q = parent[q] } } }')
      for p in "${family[@]}"; do
        [[ "$(awk '/^NSpid:/ { print NF - 1 }' "/proc/$p/status" 2>/dev/null)" -ge 2 ]] && nested=$((nested + 1))
      done
    fi
    echo "service ${label:-none} active=${active:-none} runs=$runs no-sandbox=$sandbox_off pid=${pid:-0} sandboxed=$nested"
    echo "args: $args"
    echo "unit: ${unit:-none}"
    echo "package: $(command -v dpkg-query >/dev/null && dpkg-query -W -f '${Version}' infinitary 2>/dev/null || rpm -q --qf '%{VERSION}-%{RELEASE}' infinitary 2>/dev/null)"
    echo "link: $(readlink -f /usr/bin/infinitary 2>/dev/null)"
    echo "helper: $(stat -c '%A %U' /opt/infinitary/chrome-sandbox 2>&1)"
    ;;
  *)
    echo "usage: inside.sh boot|join|sample" >&2
    exit 2
    ;;
esac
