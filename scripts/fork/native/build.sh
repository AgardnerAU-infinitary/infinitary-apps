#!/bin/bash
# build.sh - builds one release's x64 .deb and .rpm inside the rehearsal's build container
# (docs/fork-rehearsal.md, "The native rehearsal"). The host has already checked the tree out at the approved
# source and written the fork origin overlay; this only builds. The packages land in /out, which the host
# made fresh for this build.
#
# usage: build.sh <version>   (the tree is mounted at /src, the output folder at /out)
set -euo pipefail
cd /src
git config --global --add safe.directory '*'
export HOME=/cache/home
mkdir -p "$HOME"
export ELECTRON_BUILDER_CACHE=/cache/eb
pnpm install --frozen-lockfile
INFINITARY_RELEASE_VERSION="$1" pnpm build
# Sources that predate the bundled Tailscale have no such step.
[ -f scripts/build-tailscale.ts ] && node scripts/build-tailscale.ts --target=linux-x64
rm -rf dist
pnpm exec electron-builder --linux deb rpm --x64 --config electron-builder.linux.yml --publish never -c.extraMetadata.version="$1"
cp dist/infinitary-"$1"-linux-*.deb dist/infinitary-"$1"-linux-*.rpm /out/
