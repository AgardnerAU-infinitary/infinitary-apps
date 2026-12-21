#!/bin/bash
# Runs inside.sh against one copy of nuc-official-0.8.20.sh in a throwaway privileged Ubuntu
# 24.04 container, with its home folder on a fresh Docker volume, so the profile sits on the
# Docker host's own filesystem rather than overlayfs, which would read a 0,0 character device
# as a whiteout. Docker must reach a Linux engine; on a Mac, a disposable colima VM.
#   run.sh <script> <folder with both packages and the fork package's .sha256> <output folder>
# The container has no network once its image is built. The volume and image go when it ends.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
debs="$(cd "$2" && pwd)"
mkdir -p "$3"; out="$(cd "$3" && pwd)"
id="nuc-cutover-rehearsal-$$"
trap 'docker volume rm -f "$id" >/dev/null 2>&1 || true; docker image rm -f "$id" >/dev/null 2>&1 || true' EXIT
docker build -q -t "$id" - >/dev/null <<'IMAGE'
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
IMAGE
docker volume create "$id" >/dev/null
docker run --rm --privileged --network none -e NUC_REHEARSAL_DISPOSABLE=yes \
  -v "$id":/home -v "$here":/rehearsal:ro -v "$script":/script/nuc-official-0.8.20.sh:ro \
  -v "$debs":/debs:ro -v "$out":/out "$id" \
  bash /rehearsal/inside.sh /script/nuc-official-0.8.20.sh /debs /out 2>&1 | tee "$out/rehearsal.log"
