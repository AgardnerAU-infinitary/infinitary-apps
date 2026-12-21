#!/bin/bash
# Runs inside.sh against one copy of nuc-official-0.8.20.sh in a throwaway privileged Ubuntu
# 24.04 container, on a colima VM this run creates for itself and deletes when it ends, so the
# privileged container never reaches another Docker engine. The container's home folder and
# /var/backups, where the script keeps its backup, are Docker volumes on the VM's own filesystem
# rather than overlayfs, which refuses to make a 0,0 character device. The container has no
# network once its image is built.
#   run.sh <script> <folder with both packages and the fork package's .sha256> <output folder>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
debs="$(cd "$2" && pwd)"
mkdir -p "$3"; out="$(cd "$3" && pwd)"
command -v colima >/dev/null || { echo "run.sh needs colima, which makes the disposable VM"; exit 2; }
vm="nuc-rehearsal-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
# What colima keeps for the VM: its settings, its Lima machine, its data disk and that disk's
# record, the last two of which a delete keeps unless it is given --data. The run claims only a
# name none of them uses, and deletes only those.
colima_home="${COLIMA_HOME:-$HOME/.colima}"
owned=("$colima_home/$vm" "$colima_home/_lima/colima-$vm" "$colima_home/_lima/_disks/colima-$vm"
  "$colima_home/_store/colima-$vm.json")
for p in "${owned[@]}"; do [ ! -e "$p" ] || { echo "$p already exists; refusing"; exit 2; }; done
! colima status -p "$vm" >/dev/null 2>&1 || { echo "a colima VM named $vm already exists; refusing"; exit 2; }
cleanup() {
  local rc=$? p left=
  colima delete -f --data -p "$vm" >/dev/null 2>&1 || left=yes
  for p in "${owned[@]}"; do [ ! -e "$p" ] || left=yes; done
  if [ -n "$left" ]; then
    echo "cleanup failed: the disposable VM $vm or its data disk is still there; delete it with: colima delete -f --data -p $vm"
    [ "$rc" != 0 ] || rc=3
  else
    echo "deleted the disposable VM $vm and its data disk"
  fi
  exit "$rc"
}
trap cleanup EXIT
echo "disposable VM: $vm"
# --activate=false leaves the person's Docker context as it was. Every docker call names the new
# VM's socket with --host, which no DOCKER_CONTEXT or current context overrides.
colima start -p "$vm" --cpus 2 --memory 3 --disk 20 --runtime docker --activate=false >/dev/null 2>&1
unset DOCKER_CONTEXT DOCKER_HOST
docker() { command docker --host "unix://$colima_home/$vm/docker.sock" "$@"; }
engine="$(docker info --format '{{.Name}}')"
[ "$engine" = "colima-$vm" ] || { echo "the Docker engine is $engine, not the disposable VM colima-$vm; refusing"; exit 2; }
echo "Docker engine: $engine"
docker build -q -t "$vm" - >/dev/null <<'IMAGE'
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
IMAGE
docker volume create "$vm" >/dev/null
docker volume create "$vm-backups" >/dev/null
{ echo "disposable VM: $vm; Docker engine: $engine"; docker run --rm --privileged --network none -e NUC_REHEARSAL_DISPOSABLE=yes \
  -v "$vm":/home -v "$vm-backups":/var/backups -v "$here":/rehearsal:ro -v "$script":/script/nuc-official-0.8.20.sh:ro \
  -v "$debs":/debs:ro -v "$out":/out "$vm" \
  bash /rehearsal/inside.sh /script/nuc-official-0.8.20.sh /debs /out 2>&1; } | tee "$out/rehearsal.log"
