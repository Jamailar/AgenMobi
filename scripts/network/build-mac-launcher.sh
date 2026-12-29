#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
app="${1:?Pass absolute output .app path}"
host=${AGENMOBI_SSH_HOST:?Set AGENMOBI_SSH_HOST to a verified SSH alias}
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || exit 2
osacompile -o "$app" -e '
on run
  try
    set launcher to POSIX path of (path to resource "open-mac.sh")
    do shell script "/bin/bash " & quoted form of launcher
  on error problem
    display alert "AgenMobi" message problem as warning
  end try
end run'
cp scripts/network/open-mac.sh "$app/Contents/Resources/"
printf '%s\n' "$host" > "$app/Contents/Resources/ssh-host"
cp assets/icon/AgenMobi.icns "$app/Contents/Resources/applet.icns"
plutil -replace CFBundleIdentifier -string local.agenmobi.ssh-web "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
