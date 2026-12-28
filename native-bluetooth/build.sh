#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
app_dir=".m0/native-bluetooth/AgenMobiMacMouse.app"
mkdir -p "$app_dir/Contents/MacOS" "$app_dir/Contents/Resources"
cat > "$app_dir/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.agenmobi.macmouse.probe.foreground</string>
<key>CFBundleName</key><string>AgenMobi Mac Mouse</string>
<key>CFBundleDisplayName</key><string>AgenMobi Mac Mouse</string>
<key>CFBundleExecutable</key><string>AgenMobiMacMouse</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.2</string>
<key>CFBundleVersion</key><string>2</string>
<key>NSBluetoothAlwaysUsageDescription</key><string>Connect your own iPhone as an AgenMobi Bluetooth mouse.</string>
</dict></plist>
PLIST
cp native-bluetooth/third_party/LICENSE "$app_dir/Contents/Resources/HID-MIT-LICENSE.txt"
swiftc -target "${1:-$(uname -m)}-apple-macos13.0" -O -framework AppKit -framework CoreBluetooth native-bluetooth/Sources/*.swift -o "$app_dir/Contents/MacOS/AgenMobiMacMouse"
codesign --force --sign - "$app_dir"
codesign --verify --deep --strict "$app_dir"
printf '%s\n' "$app_dir"
