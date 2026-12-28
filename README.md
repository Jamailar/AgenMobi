<div align="center">

# AgenMobi

**Multi-Device Real-Phone Console & AI Workflow Desktop App for macOS**

**English** · [简体中文](README.zh-CN.md)

</div>

AgenMobi unifies **live device-wall previews, single-device touch & keyboard control, synchronized group control, batch maintenance, account & SIM management, built-in AI workflows, and local MCP / HTTP / A2A 1.0 open protocols** on top of a single device-identity and control-authority coordinator. The desktop UI supports **English** and **Simplified Chinese** out of the box (auto-detected from the OS locale, with instant switching in Settings).

> **License**: Open-sourced under the **MIT Non-Commercial License** for personal learning, research, education, and non-commercial use only. See [LICENSE](LICENSE) for full terms.

---

## Core Capabilities

| Module | Key Features |
| --- | --- |
| **Multi-Platform Device Connection** | Supports Android (wireless debugging QR code, 6-digit pairing code, IP connection, USB wired, auto-reconnect) and iPhone (AirPlay wireless mirroring + Bluetooth HID control, or native USB channel on iOS 27+). |
| **Device Wall & Single-Device Control** | Sidebar-free Device Wall home (Card and Table views); direct mouse click/drag, wheel/trackpad scrolling, Mac keyboard typing, two-way clipboard sync, and system shortcuts. |
| **Group Sync & Batch Actions** | Group-based leader-follower synchronized input (scales across different resolutions and safely exits if leader/member rotates); multi-select batch app launch, image push with media indexing wait, APK install, and batch screenshots. |
| **Accounts, SIMs & SMS** | Built-in ledger with 25 platform icons, automatic Android app/carrier detection, account-linked device filters, SIM inventory, USB-paired multi-device SMS inbox, and balance queries. |
| **Built-in AI & Workflows** | Per-device AI chat, Mac-side file & web material preprocessing (PDF/Word/HTML long-screenshot tiling/HEIC transcoding), visual flowchart workflow editor, confirmation plans, and recurring schedules. |
| **Open Protocol Integrations** | Built-in local stdio **MCP Server**, REST-style **Local HTTP API**, and standard **A2A 1.0** Agent Card with HTTP Push callbacks so Claude, Cursor, or external agents can operate real phones. |
| **Human-AI Safety Gate** | Equal priority for humans and AI: manual input pauses AI for ~10s; during AI execution an "AI Controlling" bar stays pinned at the top with a one-click "Take Over" button that cancels pending writes immediately. |
| **Internationalization (i18n)** | Native **English** and **简体中文** desktop UI and system file dialogs, automatically matching your system locale on launch or switchable anytime under **Settings → General → Language**. |

---

## Requirements & Quick Start

### Environment

- **OS**: macOS (Apple Silicon or Intel)
- **Node.js**: `>= 22.12.0`
- **Optional Dependencies** (install as needed):
  - **iPhone Wireless Mirroring (AirPlay)**: Pre-installed UxPlay (with `-vrtp` support) and GStreamer
  - **iPhone Native USB Channel (iOS 27+)**: `pipx install pymobiledevice3` (`>= 11.50`)
  - **AI PDF Attachment Reading**: `pdftotext` (e.g., `brew install poppler`)

### Run from Source

```sh
git clone https://github.com/Jamailar/AgenMobi.git
cd AgenMobi
npm ci
npm run prepare:assets
npm start
```

- `npm run prepare:assets` downloads and verifies the SHA-256 checksum of official `scrcpy-server v3.3.3` and prepares macOS Android Platform Tools (`adb`).
- If `adb` is already installed via Android Studio or Homebrew, AgenMobi reuses the local `adb` first at runtime to prevent competing ADB server restarts; you can also override the path anytime in **Settings → General → adb**.

### Rehearse independent streams

Open **Device Wall → Streaming → Add programs**. Choose up to four local MP4 or MOV videos and click **Rehearse all**. Each channel sends its own picture and original audio to a separate receiver on this Mac. Stop one channel or all of them. After a successful rehearsal you can replay the first 12 seconds received or play the full program under **Clips**.

Use **Clips** to append and reorder videos or add UTF-8 subtitles. Rehearsal needs no phone, login or network connection. **Test output** sends the selected content to the RTMP addresses you provide. Only use test receivers you control, without credentials or stream keys.

For development, run `npm run prepare:media` before the first rehearsal. The initial native build uses Xcode command line tools, Meson, Ninja, pkg-config and NASM for Intel. Run `npm run smoke:media` to test four local channels. Packaging automatically prepares the media tools.

### Package the macOS App

```sh
npm run package:mac
```

This builds a native `.app` bundle and `.dmg` installer under `releases/` (including FFmpeg, ffprobe, subtitle libraries, `adb` and the macOS native Bluetooth helper `AgenMobiMacMouse.app`). Drag `AgenMobi.app` into **Applications** to use it. Local builds use an ad hoc signature. Public distribution requires Developer ID signing and Apple notarization. The third-party media components retain their own licenses. See `Contents/Resources/media` in the app bundle for notices, source URLs, checksums and build instructions.

---

## Documentation & Guides

All detailed user guides and protocol references live under `docs/` *(currently written in Chinese; bilingual UI support is built into the app)*:

| Guide | Description |
| --- | --- |
| [Device Connection Guide](docs/设备接入指南.md) | Android wireless debugging (QR code / pairing code / IP), USB connection, ADB setup, and iPhone AirPlay onboarding |
| [Device Control & Group Sync Guide](docs/设备操控与群控指南.md) | Device Wall & Table views, mouse/keyboard/clipboard control, keyboard shortcuts, group-synchronized control, and batch actions |
| [Accounts & SIM Management Guide](docs/账号与SIM卡管理指南.md) | 25-platform account ledger, Android app scanning, account-linked device control, SIM inventory, SMS inbox, and balance queries |
| [AI & Workflows Guide](docs/AI与工作流指南.md) | AI model provider setup, per-device AI chat, Mac attachment preprocessing, visual workflow builder, schedules, and human takeover |
| [Bluetooth HID & Firmware Guide](docs/蓝牙控制与固件指南.md) | Zero-hardware Mac native Bluetooth HID setup, ESP32-C3 firmware flashing, Pointer 2/3/4 protocol, and button bindings |
| [iPhone Native USB Guide](docs/iPhone-真机接入.md) | Prerequisites, connection flow, and troubleshooting for the `pymobiledevice3`-based iOS 27+ native USB channel |
| [MCP Integration Guide](docs/MCP.md) | stdio MCP Server setup for Claude Desktop / Claude Code / Cursor, coordinate conventions, tools, and error codes |
| [A2A 1.0 & Local HTTP API Guide](docs/A2A接入指南.md) | Local HTTP workflow endpoints, A2A 1.0 Agent Card / Push callbacks, and standalone CLI client usage |
| [UI Design Specification](docs/设计规范.md) | Color tokens, typography scale, component interaction patterns, and motion rules |

---

## Development & Verification Commands

```sh
npm test                 # Run all unit tests (node:test)
npm run typecheck        # Run TypeScript type checks
npm run build            # Bundle renderer assets (esbuild)
npm run smoke:group      # Smoke-test device coordinator and group sync
npm run m0:mcp:smoke     # Smoke-test MCP Bridge handshake and tool protocol
```

---

## Repository Structure

```text
AgenMobi/
├── src/
│   ├── main/             # Electron main process (devices, mirroring, control gate, AI, HTTP/A2A, SMS)
│   ├── mcp/              # stdio MCP Server and main-process IPC bridge
│   ├── renderer/         # React + TypeScript desktop UI, WebCodecs decoder, and i18n dictionaries (i18n/)
│   └── shared/           # Cross-process contracts, platform definitions, and keymaps
├── android/sms-helper/   # Companion Android helper source for SMS & balance queries
├── firmware/             # ESP32-C3 multi-device Bluetooth mouse/keyboard firmware (AgenMobiC3Mouse)
├── native-bluetooth/     # macOS CoreBluetooth virtual HID helper source and build scripts
├── scripts/              # Standalone A2A client, macOS packaging script, and smoke tests
├── m0/                   # Minimal verification shell and asset preparation script (prepare.mjs)
├── docs/                 # User manuals and protocol integration guides
├── test/                 # Unit tests and redacted UI tree fixtures
└── assets/               # Application icons and static assets
```

---

## Third-Party Acknowledgments

AgenMobi builds upon or integrates the following open-source projects (each component remains subject to its respective license):

- [scrcpy](https://github.com/Genymobile/scrcpy) (Apache-2.0) — Android video encoding and touch/clipboard protocol channel
- [Tango ADB (`@yume-chan/adb`)](https://github.com/yume-chan/ya-webadb) (MIT) — Node.js / WebCodecs ADB and scrcpy protocol implementation
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT) — MCP Server protocol implementation
- [A2A JavaScript SDK](https://github.com/a2aproject/a2a-js) (Apache-2.0) — Agent2Agent 1.0 protocol support
- [UxPlay](https://github.com/FDH2/UxPlay) (GPL-3.0, external runtime dependency) — iPhone AirPlay wireless mirroring receiver
- [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) (GPL-3.0, external runtime dependency) — Native iOS 27+ USB channel support
- [Simple Icons](https://simpleicons.org/) (CC0-1.0) — Platform brand vector icons
- [xhoantran/iphone-use](https://github.com/xhoantran/iphone-use) (MIT) — CoreBluetooth HID report descriptor reference for `native-bluetooth` (license copy in [native-bluetooth/third_party/LICENSE](native-bluetooth/third_party/LICENSE))

---

## License

This project is licensed under the **MIT Non-Commercial License**. See [LICENSE](LICENSE) for complete terms.

- **Permitted**: Free use, modification, and distribution for personal learning, technical research, education, and non-profit evaluation while retaining copyright and license notices.
- **Prohibited**: Without prior written permission from the copyright holder, you may not use this software or derivative works for any direct or indirect commercial purpose (including selling, renting, commercial SaaS hosting, paid service integration, or commercial production operations).

---

## Author

- X (Twitter): [@JambaHailar](https://x.com/JambaHailar)
