#!/bin/bash
# Per-user, loopback-only SSH forwarding. launchd accepts connections on demand.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
cd "$(dirname "$0")"
host=${AGENMOBI_SSH_HOST:?Set AGENMOBI_SSH_HOST to a verified SSH alias}
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || exit 1
label=local.agenmobi.web-ssh
domain=gui/$(id -u)
directory="$HOME/Library/LaunchAgents"
file="$directory/$label.plist"
umask 077
mkdir -p "$directory"
if [[ -e "$file" ]] || launchctl print "$domain/$label" >/dev/null 2>&1; then
  echo 'AgenMobi SSH service already installed. Check the existing service first.' >&2
  exit 1
fi
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$host" \
  'curl -q --noproxy "*" -fsS --max-time 5 http://127.0.0.1:17866/ -o /dev/null'
temp=$(mktemp "$directory/.agenmobi.XXXXXX")
trap 'unlink "$temp" 2>/dev/null || true' EXIT
cat > "$temp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/ssh</string><string>-q</string><string>-T</string>
    <string>-o</string><string>BatchMode=yes</string>
    <string>-o</string><string>StrictHostKeyChecking=yes</string>
    <string>-o</string><string>ConnectTimeout=9</string>
    <string>-o</string><string>ServerAliveInterval=15</string>
    <string>-o</string><string>ServerAliveCountMax=2</string>
    <string>-W</string><string>127.0.0.1:17866</string><string>$host</string>
  </array>
  <key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>
  <key>Sockets</key>
  <dict>
    <key>Listener</key>
    <dict>
      <key>SockFamily</key><string>IPv4</string>
      <key>SockType</key><string>stream</string>
      <key>SockNodeName</key><string>127.0.0.1</string>
      <key>SockServiceName</key><string>17866</string>
    </dict>
  </dict>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
plutil -lint "$temp"
mv "$temp" "$file"
# Only retire the dedicated ControlMaster used by the standalone Web shortcut.
ssh -S "$HOME/.ssh/agenmobi-$host.sock" -O exit "$host" >/dev/null 2>&1 || true
if ! launchctl bootstrap "$domain" "$file" ||
    ! curl -q --noproxy '*' -fsS --max-time 12 http://127.0.0.1:17866/ -o /dev/null; then
  launchctl bootout "$domain/$label" >/dev/null 2>&1 || true
  unlink "$file"
  bash open-mac.sh --tunnel-only
  exit 1
fi
echo 'AgenMobi is available on demand at http://127.0.0.1:17866/'
