# AgenMobi

**English** · [简体中文](README.zh-CN.md)　|　[Download](../../releases/latest) · [Quick start](#quick-start) · [Remote access](#remote-access) · [Connect an agent](#connect-an-agent) · [Guides](#guides)

**Connect phones to one computer. Control them from the desktop, a browser, or an AI agent.** Watch live screens side by side, open one phone for touch and keyboard input, or select a group to synchronize actions.

![Four Android screens in AgenMobi Web with connection latency in the top bar](docs/images/devices-en.png)

These screenshots show the running app with simulated phone screens, accounts, SIMs and balances.

## Choose a host

| Where the phones connect | Interface | Main features |
| --- | --- | --- |
| macOS | Desktop app with optional Web mode | Android, iPhone, AI workflows, local MCP, independent streams and local rehearsal |
| Windows x64 | Desktop app with optional Web mode | Android, accounts and SIMs, AI workflows, local MCP |
| Linux x64 or ARM64 | Headless systemd service | Always-on Android host managed from a browser or via MCP |

Desktop starts with Web mode off. Once enabled, the desktop and browser share the host’s device connections, accounts and control locks. Web and remote MCP support Android. The Mac desktop handles iPhone access and media streaming.

- **Device wall** — Connect with USB or wireless debugging. Preview groups, control one phone, synchronize input, transfer photos and videos, install APKs and capture screens.
- **Table** — Find accounts, SIMs and balances by phone. Click an account on an online phone to launch its app and open that phone. If the app holds multiple accounts, check which one is signed in.
- **Workflows** — Configure a model and reusable tasks on the desktop. Take over a phone when an agent is using it. The browser includes task history and batch progress.
- **Latency** — The browser measures round-trip time to the host. Green means under 100 ms, amber means 100–249 ms and red starts at 250 ms. Video encoding and decoding take additional time.

![Open an app on its linked device from the account table](docs/images/accounts-en.png)

## Quick start

Download the build for the **host connected to your phones** from [GitHub Releases](../../releases/latest). A browser on another device needs no installer. Compare the download with `SHA256SUMS.txt` from the same release.

| Host | Filename ending |
| --- | --- |
| Mac, Apple silicon / Intel | `darwin-arm64.dmg` / `darwin-x64.dmg` |
| Windows x64 | `win32-x64-setup.exe` or portable `win32-x64.zip` |
| Debian, Intel or AMD / ARM64 | `linux-amd64.deb` / `linux-arm64.deb` |
| Other compatible Linux hosts | `linux-x64.tar.gz` / `linux-arm64.tar.gz`, requires systemd and udev |

### macOS and Windows

1. On macOS, drag `AgenMobi.app` from the DMG to Applications. On Windows, run Setup and open AgenMobi from the Start menu. For portable use, extract the whole ZIP before running `AgenMobi.exe`.
2. Enable Developer options and USB debugging on Android. Connect the phone to the host with a data cable and accept the debugging prompt on the phone. For wireless debugging, use **Connect**.
3. Open an online phone by clicking its preview. Web mode can stay off for local desktop use.

### Headless Linux

Place one `.deb` in an empty directory on a Debian host with systemd and udev. On ARM64, change `amd64` to `arm64` and apt will install ADB. For a tarball, extract it, enter the `agenmobi` directory and run `sudo ./install-linux.sh` in place of the apt command. Install the distribution’s `adb` first for the ARM64 tarball.

```sh
sudo apt install ./AgenMobi-*-linux-amd64.deb
sudo agenmobi-code --status
sudo agenmobi-code
```

The bundle includes Node, the browser UI and the scrcpy server. The x64 build also includes ADB. Installation creates a dedicated service user and starts AgenMobi at boot. The last two commands print the entry points and certificate fingerprint, then issue a one-time login code. See the [Linux installation and recovery guide in Chinese](docs/Linux-Web.md).

## Remote access

**Use the LAN on the same network. Use a private Tailscale network when away.** A public HTTPS gateway is useful for approved browsers or agents that cannot join your private network.

AgenMobi manages the Web switch, LAN HTTPS, sign-in, sessions and agent permissions. The host manages VPNs, SSH, DNS, firewall rules and public certificates. Turning on Web mode does not publish a public endpoint.

| Host | Private HTTPS | Local admin | Same-host proxy target |
| --- | --- | --- | --- |
| macOS or Windows | `17875` | `127.0.0.1:17876` | `127.0.0.1:17877` |
| Linux service | `17865` | `127.0.0.1:17866` | `127.0.0.1:17867` |

### On the same LAN

1. Enable **Web mode** under **Settings → Remote access** on the desktop and keep the app running. The Linux installer enables it by default.
2. Copy the LAN URL under **Browser address** and choose **Get code**. On Linux you can also use the two `agenmobi-code` commands above.
3. Open that HTTPS URL in a current Chrome or Edge browser on the same subnet. Verify the certificate’s SHA-256 fingerprint against the host. If you cannot verify it, use a private HTTPS hostname or the SSH tunnel below.
4. Enter the 10-digit code. It works once and expires after five minutes.

### Across networks with Tailscale

1. [Install Tailscale](https://tailscale.com/kb/1017/install) on the host and the computer accessing it. Join the same tailnet and restrict access to intended clients. On the client, run `tailscale ping phone-host` with your host’s name.
2. Enable [MagicDNS and HTTPS](https://tailscale.com/kb/1153/enabling-https) in the Tailscale admin console. Choose a non-sensitive machine name. The full hostname will appear in certificate transparency logs.
3. Enable Web mode on the host. Check that an existing Serve configuration does not already use the HTTPS endpoint. On the host, run the following commands. **Use `17877` for desktop** in place of the Linux port.

```sh
tailscale serve status
tailscale serve --bg http://127.0.0.1:17867
tailscale serve status
```

4. Copy the full hostname from the [Serve](https://tailscale.com/kb/1242/tailscale-serve) output, such as `phone-host.example.ts.net`. Save it under **Settings → Remote access → Domain and sign-in** on the host. Omit the scheme, port and path. On Linux, use the local console below. A 502 is possible until you save the hostname.
5. Generate the first registration link on the same page. Open it in your own browser and enroll a passkey. You can also set a password and authenticator code. Use the HTTPS URL from Serve within the tailnet. Leave Funnel disabled for private access.

**Linux local console** — Run this on a computer with SSH access to the Linux host. Verify the SSH host key on first use. Keep the terminal open, visit the [local console](http://127.0.0.1:17866) and enter a code from `sudo agenmobi-code` on the host.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17866:127.0.0.1:17866 phone-host
```

### With your own domain

Point DNS at a reachable HTTPS gateway. Save the hostname in the local console and configure sign-in. For [Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) on the same machine as the Linux service, replace the example domain below. Use `17877` on a desktop host.

```caddyfile
phones.example.com {
    reverse_proxy 127.0.0.1:17867
}
```

Check that the gateway can [obtain an HTTPS certificate](https://caddyserver.com/docs/automatic-https). For passkey-only access, complete HTTPS setup before opening the first registration link. Browsers and agents share one configured domain. See the [domain change and separate VPS instructions](docs/Linux-Web.md#域名和独立网关) before switching.

**Expose only the protected HTTPS endpoint.** Keep ADB, local administration, the proxy backend and the workflow HTTP API private. A custom proxy must preserve Host, set X-Forwarded-Proto to HTTPS, forward WebSockets and route `/mcp`, `/oauth/` and `/.well-known/` to the same service.

<details>
<summary>See the remote access settings</summary>

![Browser address, reverse proxy target and sign-in on a Linux host](docs/images/remote-en.png)

</details>

## Connect an agent

| Where the agent runs | Settings → MCP | How to connect |
| --- | --- | --- |
| On the desktop host | Local | Copy the stdio configuration into a trusted client. Keep the desktop app running. Web can stay off |
| On Linux or through an SSH tunnel | Local | In the Linux local console, copy `http://127.0.0.1:17866/mcp`. HTTP MCP requires Web mode |
| On another computer or in the cloud | Remote | Copy a reachable HTTPS URL with a trusted certificate. Select Streamable HTTP |

For Codex, replace the example domain and run the following commands.

```sh
codex mcp add agenmobi-remote --url https://phones.example.com/mcp
codex mcp login agenmobi-remote
```

The first connection opens a browser. Check the client and callback URL, select the phones, permissions and duration, then approve. Start with `list_devices` to verify the scope. Clients that support refresh can reuse the grant. Revoke it under **Authorized agents** to stop access. Use a personal token only for clients without OAuth.

![Remote MCP URL, Codex commands and an authorized agent](docs/images/mcp-en.png)

<details>
<summary>Choose phones and permissions on first connection</summary>

<img src="docs/images/authorization-en.png" alt="Approving screen and app access for two sample phones" width="500">

</details>

Browser sessions and agent grants are separate. A standard browser session lasts seven days. Passkey sign-in on a domain offers **Trust this browser for 1 year**. Valid sessions survive service restarts. Changing security settings and approving new agents requires verification within the last 15 minutes. See [MCP tools and permissions](docs/MCP.md).

### Send media to Android

Under **Settings → MCP**, give the agent phone control and enable **Import images and MP4 videos into the selected phones’ galleries**. Existing HTTP grants start with media transfer disabled. Reconnect the agent after changing access.

On the computer that holds the files, extract `AgenMobi-…-mcp-media.zip` from [Releases](../../releases/latest). Open a terminal in the folder containing `package.json`. The same commands work in the source checkout. Use Node.js 22.12 or later and a signed-in Codex CLI. No `npm install` is needed for this helper. Replace `PHONE_ID` with a device ID from the first command.

```sh
npm run mcp:send -- --server agenmobi-remote --list
npm run mcp:send -- --server agenmobi-remote --device PHONE_ID ./cover.png ./page-2.jpg
npm run mcp:send -- --server agenmobi-remote --device PHONE_ID ./clip.mp4
```

Send up to 32 images or one MP4 per job. The helper checks SHA-256 on the phone and waits for Android to index the files. Use the returned album and filenames to select the correct media. Verify the active account, order and content before posting. See the [media transfer guide](docs/MCP.md#传图片和视频) for other clients and resumable uploads.

## Build from source

Run these commands in the source directory with Node.js 22.12 or newer and npm. The first asset download needs network access and `curl`.

```sh
npm ci
npm run prepare:assets
npm start
```

| Command | Purpose |
| --- | --- |
| `npm run build` | Build desktop and browser interfaces |
| `npm run build:web` / `npm run start:web` | Build or run the headless service. Development defaults to loopback. Set `AGENMOBI_LAN=1` for LAN HTTPS |
| `npm run package:mac -- arm64` | Build an ad hoc signed app and DMG on a Mac. Use `x64` for Intel |
| `npm run package:win` | Build the Windows x64 installer and ZIP. Requires NSIS 3 (`makensis`). Append `-- --portable-only` for just a ZIP |
| `npm run package:linux -- x64` | Build a Linux archive on Linux or macOS. Also accepts `arm64` |
| `bash scripts/package-deb.sh releases/AgenMobi-*-linux-x64.tar.gz` | Convert one Linux archive to a Debian package using `dpkg-deb` |
| `npm run typecheck`, `npm test`, `npm run smoke:group` | Type checks, automated tests and group control checks |

Packages go to `releases/` by default. Set `AGENMOBI_OUTPUT_DIR` to change the destination. Local builds use ad hoc signing on macOS and are unsigned on Windows by default. See [release signing and third-party sources](docs/Release.md) to use your own certificates.

<details>
<summary>Independent streams and local rehearsal on macOS</summary>

Open the media page from the device wall. Add up to four MP4 or MOV programs, arrange clips and attach UTF-8 subtitles. Rehearse all channels using local receivers. Replay the first 12 seconds of each recording or open the full clip in the media list. Test streaming sends media to the specified RTMP receiver. Use only a test destination you control.

For source builds, run `npm run prepare:media` before the first rehearsal. Install Xcode command line tools, Meson, Ninja, pkg-config and NASM for Intel. The package script prepares media tools automatically. Verify four local channels with `npm run smoke:media`.
</details>

## Guides

Detailed guides are currently in Simplified Chinese.

- [Connect devices](docs/设备接入指南.md) · [Control groups](docs/设备操控与群控指南.md) · [Accounts and SIMs](docs/账号与SIM卡管理指南.md)
- [Linux and remote access](docs/Linux-Web.md) · [MCP](docs/MCP.md) · [A2A and local HTTP](docs/A2A接入指南.md)
- [AI workflows](docs/AI与工作流指南.md) · [iPhone](docs/iPhone-真机接入.md) · [Bluetooth and firmware](docs/蓝牙控制与固件指南.md) · [Design](docs/设计规范.md)

## License

The [MIT Non-Commercial License](LICENSE) permits non-commercial use. Commercial use requires prior written permission from the copyright holder.

<details>
<summary>Third-party acknowledgments and licenses</summary>

- [scrcpy](https://github.com/Genymobile/scrcpy) (Apache-2.0) — Android video encoding and touch/clipboard protocol channel
- [Tango ADB (`@yume-chan/adb`)](https://github.com/yume-chan/ya-webadb) (MIT) — Node.js / WebCodecs ADB and scrcpy protocol implementation
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT) — MCP Server protocol implementation
- [A2A JavaScript SDK](https://github.com/a2aproject/a2a-js) (Apache-2.0) — Agent2Agent 1.0 protocol support
- [UxPlay](https://github.com/FDH2/UxPlay) (GPL-3.0, external runtime dependency) — iPhone AirPlay wireless mirroring receiver
- [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) (GPL-3.0, external runtime dependency) — Native iOS 27+ USB channel support
- [Simple Icons](https://simpleicons.org/) (CC0-1.0) — Platform brand vector icons
- [xhoantran/iphone-use](https://github.com/xhoantran/iphone-use) (MIT) — CoreBluetooth HID report descriptor reference for `native-bluetooth` (license copy in [native-bluetooth/third_party/LICENSE](native-bluetooth/third_party/LICENSE))

</details>
