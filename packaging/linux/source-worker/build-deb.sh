#!/bin/sh
set -eu
umask 022

if [ "$#" -ne 3 ]; then
  echo "Usage: build-deb.sh NODE_TAR_XZ PNPM_TGZ OUTPUT_DEB" >&2
  exit 2
fi
node_archive=$(realpath "$1")
pnpm_archive=$(realpath "$2")
output=$(realpath -m "$3")
node_sum=30215f90ea3cd04dfbc06e762c021393fa173a1d392974298bbc871a8e461089
pnpm_sum='QVocwll0cx51RVwUaDcb50xapft2IbUNQFbSIkUWCfEUEvI/1gLmFp8eBgRmZB95hZfhvpYaEGiINqZ7FlaUmQ=='
[ "$(sha256sum "$node_archive" | cut -d ' ' -f 1)" = "$node_sum" ] || { echo "Node archive digest does not match" >&2; exit 1; }
[ "$(openssl dgst -sha512 -binary "$pnpm_archive" | openssl base64 -A)" = "$pnpm_sum" ] || { echo "pnpm archive integrity does not match" >&2; exit 1; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT HUP INT TERM
root="$stage/root"
mkdir -p "$root/DEBIAN" "$root/opt/infinitary-source-worker/bin" "$root/opt/infinitary-source-worker/lib/pnpm" "$root/opt/infinitary-source-worker/share"
tar -xJf "$node_archive" -C "$stage" node-v24.13.1-linux-x64/bin/node node-v24.13.1-linux-x64/LICENSE
install -m 0755 "$stage/node-v24.13.1-linux-x64/bin/node" "$root/opt/infinitary-source-worker/bin/node"
install -m 0644 "$stage/node-v24.13.1-linux-x64/LICENSE" "$root/opt/infinitary-source-worker/share/node-LICENSE"
tar -xzf "$pnpm_archive" -C "$root/opt/infinitary-source-worker/lib/pnpm" --strip-components=1
install -m 0644 "$here/infinitary-source-worker.apparmor" "$root/opt/infinitary-source-worker/share/infinitary-source-worker.apparmor"
cat > "$root/opt/infinitary-source-worker/bin/pnpm" <<'SCRIPT'
#!/bin/sh
exec /opt/infinitary-source-worker/bin/node /opt/infinitary-source-worker/lib/pnpm/bin/pnpm.cjs "$@"
SCRIPT
chmod 0755 "$root/opt/infinitary-source-worker/bin/pnpm"
cat > "$root/DEBIAN/control" <<'CONTROL'
Package: infinitary-source-worker-bootstrap
Version: 1.0.0
Architecture: amd64
Maintainer: Infinitary
Depends: apparmor (>= 4.0), systemd, dbus-user-session, ca-certificates, git, python3, make, g++
Description: Build tools and sandbox policy for an Infinitary source worker
CONTROL
install -m 0755 "$here/postinst" "$root/DEBIAN/postinst"
install -m 0755 "$here/prerm" "$root/DEBIAN/prerm"
dpkg-deb --build --root-owner-group "$root" "$output"
