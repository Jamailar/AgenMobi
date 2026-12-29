#!/bin/bash
# Build from a trusted AgenMobi Linux archive produced by package:linux.
set -euo pipefail
umask 022
archive=$(realpath "${1:?usage: package-deb.sh AgenMobi-VERSION-linux-ARCH.tar.gz}")
if [[ $(basename "$archive") =~ ^AgenMobi-([0-9]+\.[0-9]+\.[0-9]+)-linux-(x64|arm64)\.tar\.gz$ ]]; then
  version=${BASH_REMATCH[1]}
  arch=${BASH_REMATCH[2]}
else
  echo 'Expected a versioned AgenMobi Linux archive.' >&2
  exit 2
fi
deps='systemd, udev, passwd, init-system-helpers, util-linux, libc6 (>= 2.28), libstdc++6, libgcc-s1'
if [[ $arch = x64 ]]; then arch=amd64; else deps+=', adb'; fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
tar --no-same-owner -xzf "$archive" -C "$stage"
root=$stage/pkg
cd "$stage/agenmobi"
./install-linux.sh --stage "$root"
install -d -m 755 "$root/DEBIAN"
install -m 755 configure-linux.sh "$root/DEBIAN/postinst"
cat > "$root/DEBIAN/control" <<EOF
Package: agenmobi
Version: $version
Architecture: $arch
Section: utils
Priority: optional
Maintainer: AgenMobi maintainers <noreply@github.com>
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: $deps
Description: Android device console for browsers and MCP clients
 Runs a headless Web service and a local ADB server under systemd.
 Start with sudo agenmobi-code --status.
EOF
cat > "$root/DEBIAN/prerm" <<'EOF'
#!/bin/sh
set -eu
if [ "$1" = remove ]; then
  if [ -d /run/systemd/system ]; then
    deb-systemd-invoke stop agenmobi.service agenmobi-adb.service
  fi
  systemctl disable agenmobi.service
fi
EOF
cat > "$root/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -eu
if [ "$1" = remove ]; then
  if [ -d /run/systemd/system ]; then systemctl daemon-reload; fi
  if [ -d /run/udev ]; then udevadm control --reload-rules; fi
fi
EOF
chmod 755 "$root/DEBIAN/"{prerm,postrm}
dpkg-deb --root-owner-group -Zxz -z4 --build "$root" "$(dirname "$archive")/AgenMobi-$version-linux-$arch.deb"
