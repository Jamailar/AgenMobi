# AgenMobi Mac Mouse helper

This macOS helper publishes HID over GATT through public CoreBluetooth APIs. The GATT configuration and report descriptor are adapted from the working foreground probe in `.m0/native-ble-probe`, originally from `xhoantran/iphone-use` under MIT (copyright 2026 NewWave AI). Its license is in `third_party/LICENSE` and included in the app bundle.

Build with `native-bluetooth/build.sh`. Output: `.m0/native-bluetooth/AgenMobiMacMouse.app`. Packaging rebuilds and copies it to `AgenMobi.app/Contents/Resources/native-bluetooth/AgenMobiMacMouse.app`. It retains the paired foreground probe bundle ID, `com.agenmobi.macmouse.probe.foreground`.

Start with LaunchServices:

    /usr/bin/open -g -a /absolute/path/to/AgenMobiMacMouse.app --args --socket /absolute/private/path/helper.sock --parent-pid 12345

The socket is mode 0600. The helper exits on `shutdown` or when the parent PID disappears. Its log is `<socket>.log`. It is a regular macOS app for Bluetooth pairing authorization, but shows no window during normal use. Permission and inbound pairing prompts still need user action.

The socket accepts one newline terminated JSON request per connection and returns one newline terminated JSON reply. `{"cmd":"status"}` returns `status.bluetooth`, `published`, `advertising`, `generation`, and `hosts`. Each host includes an explicit CBCentral `uuid`, `generation`, and `capabilities.point` / `capabilities.move_click`. Send only to a UUID and generation from the current status.

- `{"cmd":"move","uuid":"...","generation":2,"dx":10,"dy":-10}`: integer deltas from -127 through 127.
- `{"cmd":"point","uuid":"...","generation":2,"x":16384,"y":16384}`: integer coordinates from 0 through 32767.
- `{"cmd":"click","uuid":"...","generation":2}`.
- `{"cmd":"button","uuid":"...","generation":2,"down":true}` (or false).
- `{"cmd":"shutdown"}` exits safely.

Every response has `ok`; input responses also have `accepted`, with an error and fresh status on a failed send. `click` reports `downAccepted` and `releaseAccepted`. True `accepted` means CoreBluetooth queued a notification for that subscribed central, not that iOS acted. Each host has its own generation. It changes when its relative mouse report is subscribed or unsubscribed, and on Bluetooth reset; another host cannot invalidate a drag. The generation is compared inside the Bluetooth queue before a send. Accepted button state is also held there, so `move` and `point` carry the held left button until a release succeeds. A changed generation clears that host's held state.

No `system` action is exposed: the report map contains a consumer usage, but its behavior on the target iPhone has not been verified.
