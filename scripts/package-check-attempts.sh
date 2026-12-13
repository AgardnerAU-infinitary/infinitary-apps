#!/bin/bash
# Run the deadline inside the container: timing out docker exec on the runner
# would leave the package manager running while the retry tries to take its lock.
set -euo pipefail

limit="$1"
shift
if timeout --kill-after=5s "$limit" "$@"; then
  exit 0
else
  status=$?
fi
from=""
if [[ "$1" == zypper ]]; then
  # openSUSE's download hosts, download.opensuse.org and cdn.opensuse.org,
  # send each file on to a mirror they list for it, and a listed mirror can
  # answer 404 for a file the repository's own index names. They keep sending
  # a country to the same mirror for five minutes, so a retry through them
  # meets the same 404. So zypper's retry reads every openSUSE repository from
  # downloadcontent.opensuse.org, which serves the same files itself: in the
  # repositories' own files, and in the index of a local service, such as
  # Leap's openSUSE service, which rewrites its repositories' files from that
  # index on every zypper call.
  # PACKAGE_CHECK_ROOT names another root, for tests/package-check-attempts.test.ts.
  root="${PACKAGE_CHECK_ROOT:-}"
  for file in "$root"/etc/zypp/repos.d/*.repo "$root"/usr/share/zypp/local/service/*/repo/*.xml; do
    [[ -f "$file" ]] || continue
    sed -E 's#(https?)://(download|cdn)\.opensuse\.org([/"])#\1://downloadcontent.opensuse.org\3#g' "$file" > "$file.origin"
    mv "$file.origin" "$file"
  done
  from=" from downloadcontent.opensuse.org"
fi
printf 'package check: %s exited with status %s; retrying once%s (limit %s)\n' "$1" "$status" "$from" "$limit" >&2
exec timeout --kill-after=5s "$limit" "$@"
