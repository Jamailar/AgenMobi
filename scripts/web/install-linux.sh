#!/bin/bash
# Run from the extracted, verified Linux bundle. Keep runtime state on upgrades.
set -euo pipefail
cd "$(dirname "$0")"
target=
if [[ ${1:-} = --stage ]]; then
  # Only for cross-packaging into a new directory. No host configuration.
  target=${2:?absolute staging directory required}
  [[ $target = /* && ! -e $target && ! -L $target ]] || exit 2
  mkdir "$target"
else
  [[ $EUID -eq 0 ]] || { echo 'Run sudo ./install-linux.sh' >&2; exit 1; }
  for tool in systemctl udevadm useradd runuser sha256sum; do command -v "$tool" >/dev/null; done
  bin/node --check server.mjs
  bin/node --input-type=module -e 'await import("node:sqlite")'
  adb=platform-tools/adb
  if [[ ! -x "$adb" ]]; then
    adb=/usr/bin/adb
    test -x "$adb" || { echo 'Install the distribution adb package first.' >&2; exit 1; }
  fi
  "$adb" version
fi
echo '7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0  scrcpy-server-v3.3.3' | sha256sum -c -
prefix=$target/opt/agenmobi
install -d -m 755 "$prefix"/{bin,public,licenses}
install -m 755 bin/node "$prefix/bin/node.new"
mv -f "$prefix/bin/node.new" "$prefix/bin/node"
if [[ -x platform-tools/adb ]]; then
  install -m 755 platform-tools/adb "$prefix/bin/adb.new"
  install -m 644 platform-tools/{NOTICE.txt,source.properties} "$prefix/licenses/"
else
  ln -sfn /usr/bin/adb "$prefix/bin/adb.new"
fi
mv -f "$prefix/bin/adb.new" "$prefix/bin/adb"
install -m 644 LICENSE *-LICENSE*.txt THIRD-PARTY-NOTICES.txt "$prefix/licenses/"
install -m 644 server.mjs scrcpy-server-v3.3.3 "$prefix/"
install -m 644 public/{index.html,icon.png,app.css,app.js} "$prefix/public/"
if [[ -n $target ]]; then
  install -Dm755 agenmobi-code "$target/usr/bin/agenmobi-code"
  install -Dm644 75-agenmobi-adb.rules -t "$target/usr/lib/udev/rules.d/"
  install -Dm644 agenmobi{,-adb}.service -t "$target/usr/lib/systemd/system/"
else
  install -Dm755 agenmobi-code /usr/local/bin/agenmobi-code
  install -Dm644 75-agenmobi-adb.rules -t /etc/udev/rules.d/
  install -Dm644 agenmobi{,-adb}.service -t /etc/systemd/system/
  ./configure-linux.sh
fi
