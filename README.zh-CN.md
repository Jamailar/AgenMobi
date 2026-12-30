# AgenMobi

[English](README.md) · **简体中文**　|　[下载](../../releases/latest) · [快速开始](#快速开始) · [远程访问与组网](#远程访问与组网) · [连接-agent](#连接-agent) · [文档](#文档)

**一台电脑连接多部手机，在桌面、浏览器或 AI Agent 里操作。** 在设备墙看实时画面，点开一台手机进行触控和输入，或选中多台手机同步操作。

![AgenMobi Web 同时预览四台 Android 手机，右上角显示连接延迟](docs/images/devices-zh.png)

截图来自运行中的应用。手机画面、账号、号码和余额均为演示数据。

## 选择运行方式

| 手机接在哪里 | 使用方式 | 适合做什么 |
| --- | --- | --- |
| macOS | 桌面应用，可开启 Web | Android、iPhone、AI 工作流、本地 MCP、独立推流与预演 |
| Windows x64 | 桌面应用，可开启 Web | Android、账号与 SIM、AI 工作流、本地 MCP |
| Linux x64 / ARM64 | 无桌面的 systemd 服务 | 长期开机的 Android 主机，通过浏览器或 MCP 管理 |

桌面版默认只在本机使用。开启 Web 后，同一台主机上的桌面和浏览器共享手机连接、账号和控制权。浏览器和远程 MCP 支持 Android。iPhone 接入与推流留在 Mac 桌面端。

- **设备墙**　USB 或无线调试接入。按组预览、单机控制、同步操作、批量传图和视频、安装 APK、截图。
- **设备表格**　按手机查看平台账号、SIM 和余额。点击在线手机的账号会打开对应应用并进入该手机。同一应用有多个账号时，请核对手机上的当前登录身份。
- **工作流**　在桌面端配置模型和可复用的任务。手机被 Agent 占用时可以手动接管。浏览器提供任务记录和批量任务进度。
- **网页延迟**　标题栏显示浏览器到主机的往返时间。低于 100 ms 为绿色，100–249 ms 为橙色，250 ms 起为红色。这个数字不含手机编码和画面解码时间。

![按设备查找账号，点击账号打开对应手机上的应用](docs/images/accounts-zh.png)

## 快速开始

从 [GitHub Releases](../../releases/latest) 下载与**接手机的主机**匹配的安装包。只用浏览器访问时，访问端无需安装 AgenMobi。下载后可用同一版本的 `SHA256SUMS.txt` 核对文件。

| 主机 | 下载文件名结尾 |
| --- | --- |
| Mac，Apple 芯片 / Intel | `darwin-arm64.dmg` / `darwin-x64.dmg` |
| Windows x64 | `win32-x64-setup.exe`，另有 `win32-x64.zip` 免安装版 |
| Debian，Intel 或 AMD / ARM64 | `linux-amd64.deb` / `linux-arm64.deb` |
| 其他兼容的 Linux 环境 | `linux-x64.tar.gz` / `linux-arm64.tar.gz`，需要 systemd 和 udev |

### macOS 和 Windows

1. macOS 将 DMG 中的 `AgenMobi.app` 拖入「应用程序」。Windows 运行安装程序，从开始菜单打开 AgenMobi。便携版请先完整解压，再运行 `AgenMobi.exe`。
2. 在 Android 开启开发者选项和 USB 调试。用可传输数据的线接到主机，在手机上确认调试授权。也可在「接入」中使用无线调试。
3. 手机上线后点击预览即可操作。只在这台电脑使用时，无需开启 Web。

### 无桌面的 Linux

在使用 systemd 和 udev 的 Debian 主机上，将对应的 `.deb` 放进空目录。下面以 x64 为例。ARM64 请把 `amd64` 换成 `arm64`，由 apt 安装 ADB 依赖。压缩包安装方法见 [Linux 指南](docs/Linux-Web.md#安装-linux-服务)。

```sh
sudo apt install ./AgenMobi-*-linux-amd64.deb
sudo agenmobi-code --status
sudo agenmobi-code
```

安装包包含 Node、Web 页面和 scrcpy 服务端。x64 另含 ADB。安装程序创建独立服务用户，启用开机启动，用主机自己的数据目录保存设置。最后两条命令分别显示入口与证书指纹、生成一次性登录码。[Linux 安装、升级与恢复指南](docs/Linux-Web.md)

## 远程访问与组网

**同一 Wi-Fi 用局域网。离开家或办公室后，优先使用 Tailscale 私网。** 需要给未加入私网的浏览器或 Agent 提供入口时，再配置公网域名。

AgenMobi 负责 Web 开关、局域网 HTTPS、登录、授权和会话。VPN、SSH、DNS、系统防火墙和公网证书由主机管理。应用不会替你发布公网服务。

| 主机 | 同网段 HTTPS | 本机管理入口 | 同机反向代理目标 |
| --- | --- | --- | --- |
| macOS / Windows | `17875` | `127.0.0.1:17876` | `127.0.0.1:17877` |
| Linux 服务 | `17865` | `127.0.0.1:17866` | `127.0.0.1:17867` |

### 方式一　同一局域网

1. 在桌面「设置 → 远程访问」打开 **Web 模式**。Linux 安装包默认开启。桌面端保持应用运行。
2. 复制「浏览器访问地址」里的局域网地址，点「生成登录码」。Linux 也可用快速开始里的两条 `agenmobi-code` 命令。
3. 在同一网段的另一台设备上用新版 Chrome 或 Edge 打开 HTTPS 地址。首次访问时，从主机核对证书 SHA-256 指纹。无法确认时，改用下面的私网域名或 SSH 入口。
4. 输入 10 位登录码。登录码仅可用一次，5 分钟内有效。若网络隔离、证书信任或浏览器限制导致无法播放，参见[排查步骤](docs/Linux-Web.md#故障排查)。

### 方式二　异地访问，推荐 Tailscale

1. 在手机主机和访问端[安装 Tailscale](https://tailscale.com/kb/1017/install) 并加入同一私网。把访问权限限定给需要使用的设备。在访问端运行 `tailscale ping phone-host`，将 `phone-host` 替换为主机名。
2. 在 Tailscale 管理台启用 [MagicDNS 和 HTTPS](https://tailscale.com/kb/1153/enabling-https)。签发证书时，完整主机名会出现在证书透明度日志中。请选不含个人信息的主机名。
3. 打开主机上的 Web 模式。在主机执行以下命令。桌面版把 `17867` 换成 `17877`。先确认现有 Serve 配置没有占用同一个 HTTPS 入口。

```sh
tailscale serve status
tailscale serve --bg http://127.0.0.1:17867
tailscale serve status
```

4. 从 [Serve](https://tailscale.com/kb/1242/tailscale-serve) 输出中复制完整主机名，例如 `phone-host.example.ts.net`。在主机「设置 → 远程访问 → 域名与登录」保存。只填主机名，省略协议、端口和路径。Linux 的首次配置通过下面的本机入口完成。保存前代理可能暂时返回 502。
5. 在同一页点「生成首次注册链接」，用自己的浏览器打开一次性链接并注册通行密钥。也可以设置密码和验证器动态码。之后在私网内打开 Serve 显示的 HTTPS 链接即可。只需私网访问时，保持 Funnel 关闭。

**Linux 本机入口**　在能 SSH 到主机的电脑上运行下列命令。保留该终端，打开 [本机管理页](http://127.0.0.1:17866)，输入在主机上用 `sudo agenmobi-code` 生成的登录码。首次上线前请核对 SSH 主机指纹。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17866:127.0.0.1:17866 phone-host
```

### 方式三　自己的 HTTPS 域名

将域名解析到可达的 HTTPS 网关。在本机入口保存域名，先设置登录方式。以下示例适用于与 Linux 服务同机的 [Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)。桌面主机使用 `17877`。

```caddyfile
phones.example.com {
    reverse_proxy 127.0.0.1:17867
}
```

替换示例域名，确认网关可以[取得 HTTPS 证书](https://caddyserver.com/docs/automatic-https)。如果只有通行密钥，先接通 HTTPS，再从本机生成首次注册链接。浏览器和 Agent 均使用同一域名。服务只接受一个配置的域名。更换前请阅读[换域名和独立 VPS 的做法](docs/Linux-Web.md#域名和独立网关)。

**只向外提供受保护的 HTTPS 入口。** 请勿公开 ADB、本机管理端口、反向代理后端或工作流 HTTP 接口。自建代理需保留原始 Host、传递 HTTPS 协议信息，并支持 WebSocket 和 `/mcp`、`/oauth/`、`/.well-known/` 路径。

<details>
<summary>查看域名与登录设置截图</summary>

![Linux 本机管理页中的浏览器地址、反向代理目标和登录方式](docs/images/remote-zh.png)

</details>

## 连接 Agent

| Agent 运行位置 | 在「设置 → MCP」中选择 | 接入方法 |
| --- | --- | --- |
| 与桌面应用在同一台电脑 | 本地 | 复制 stdio 配置到可信客户端。保持应用运行，Web 可关闭 |
| Linux 主机本机或通过 SSH 转发 | 本地 | 在 Linux 本机管理页复制 `http://127.0.0.1:17866/mcp`。使用 HTTP MCP 时保持 Web 开启 |
| 另一台电脑或云端 | 远程 | 复制可达且证书受信任的 HTTPS 地址，客户端选择 Streamable HTTP |

例如，在 Codex 中接入一台有域名的主机。请先替换示例域名。

```sh
codex mcp add agenmobi-remote --url https://phones.example.com/mcp
codex mcp login agenmobi-remote
```

首次连接会打开浏览器。核对客户端和回调地址，勾选手机、权限及有效期，然后允许访问。先用 `list_devices` 确认范围。支持续期的客户端会保存授权。要停止访问，在「已授权的 Agent」中撤销。仅在客户端不支持 OAuth 时使用独立令牌。

![远程 MCP 地址、Codex 命令和已授权的 Agent](docs/images/mcp-zh.png)

<details>
<summary>查看首次授权如何选择手机和权限</summary>

<img src="docs/images/authorization-zh.png" alt="为示例 Agent 选择两台手机，仅允许查看屏幕和应用" width="500">

</details>

浏览器和 Agent 分开授权。普通浏览器会话有效期为 7 天。在域名上使用通行密钥登录时可勾选「信任此浏览器 1 年」。有效会话可以跨服务重启恢复。修改安全设置和批准新 Agent 需要最近 15 分钟内完成验证。[MCP 工具与权限说明](docs/MCP.md)

### 让 Agent 把素材传到 Android

在「设置 → MCP」中，为需要传素材的 Agent 选择「控制手机」，勾选「向已选手机的相册传入图片和 MP4 视频」。已有的远程授权默认关闭传输。修改后让 Agent 重新连接。

在素材所在的电脑从 [Releases](../../releases/latest) 下载并解压 `AgenMobi-…-mcp-media.zip`。进入包含 `package.json` 的目录，也可直接进入源码目录。使用 Node.js 22.12 以上版本和已登录的 Codex CLI，无需执行 `npm install`。下面的命令沿用上例的连接名。先列出手机，再用返回的 `deviceId` 替换 `PHONE_ID`。

```sh
npm run mcp:send -- --server agenmobi-remote --list
npm run mcp:send -- --server agenmobi-remote --device PHONE_ID ./cover.png ./page-2.jpg
npm run mcp:send -- --server agenmobi-remote --device PHONE_ID ./clip.mp4
```

成功后按返回的相册名和文件名选素材。工具会核对手机上的 SHA-256 和系统媒体库记录。发布前仍需核对账号、顺序和内容。其他客户端和断点续传见[媒体传输指南](docs/MCP.md#传图片和视频)。

## 从源码运行和打包

在源码根目录使用 Node.js 22.12 或更高版本和 npm。首次准备资源需要联网和 `curl`。

```sh
npm ci
npm run prepare:assets
npm start
```

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建桌面和浏览器界面 |
| `npm run build:web` / `npm run start:web` | 构建或启动独立服务。开发模式默认仅监听本机，设置 `AGENMOBI_LAN=1` 开启局域网 HTTPS |
| `npm run package:mac -- arm64` | 在 Mac 上生成临时签名的应用和 DMG。Intel 使用 `x64` |
| `npm run package:win` | 生成 Windows x64 安装器和便携 ZIP。安装器需要 NSIS 3 的 `makensis`，仅打便携包加 `-- --portable-only` |
| `npm run package:linux -- x64` | 在 Linux 或 macOS 生成 Linux 压缩包。另支持 `arm64` |
| `bash scripts/package-deb.sh releases/AgenMobi-*-linux-x64.tar.gz` | 在 Debian 上用 `dpkg-deb` 将单个压缩包打成 `.deb` |
| `npm run typecheck`、`npm test`、`npm run smoke:group` | 类型检查、自动化测试和群控验证 |

默认输出到 `releases/`。可用 `AGENMOBI_OUTPUT_DIR` 指定其他目录。本地构建默认使用 Mac 临时签名或生成未签名的 Windows 包。[发行签名与第三方源码说明](docs/Release.md) 介绍如何使用自己的证书。

<details>
<summary>macOS 多路推流与本机预演</summary>

在设备墙打开「推流 → 添加节目」，选择最多四路 MP4 或 MOV。可分别编排素材和 UTF-8 字幕。点「全部预演」后，每路只发往本机接收器。可以回看接收端保存的前 12 秒，或在「素材」中查看完整节目。测试推流会发送到指定的 RTMP 接收器，请只使用自己控制的测试地址。

源码首次预演前运行 `npm run prepare:media`。需要 Xcode 命令行工具、Meson、Ninja、pkg-config，Intel 另需 NASM。用 `npm run smoke:media` 检查四路本机收发。打包时自动准备媒体工具。
</details>

## 文档

- [设备接入](docs/设备接入指南.md) · [操控与群控](docs/设备操控与群控指南.md) · [账号与 SIM](docs/账号与SIM卡管理指南.md)
- [Linux Web 与远程部署](docs/Linux-Web.md) · [MCP](docs/MCP.md) · [A2A 与本地 HTTP](docs/A2A接入指南.md)
- [AI 与工作流](docs/AI与工作流指南.md) · [iPhone 真机](docs/iPhone-真机接入.md) · [蓝牙控制与固件](docs/蓝牙控制与固件指南.md) · [设计规范](docs/设计规范.md)

## 许可

[MIT Non-Commercial License](LICENSE) 仅允许非商业用途。商业使用需要版权方事先书面许可。

<details>
<summary>第三方致谢与许可</summary>

- [scrcpy](https://github.com/Genymobile/scrcpy)（Apache-2.0）— Android 屏幕编码与触控/剪贴板协议通道
- [Tango ADB (`@yume-chan/adb`)](https://github.com/yume-chan/ya-webadb)（MIT）— Node.js / WebCodecs ADB 与 scrcpy 协议实现
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)（MIT）— MCP Server 协议实现
- [A2A JavaScript SDK](https://github.com/a2aproject/a2a-js)（Apache-2.0）— Agent2Agent 1.0 协议支持
- [UxPlay](https://github.com/FDH2/UxPlay)（GPL-3.0，外部运行依赖）— iPhone AirPlay 无线投屏接收端
- [pymobiledevice3](https://github.com/doronz88/pymobiledevice3)（GPL-3.0，外部运行依赖）— iOS 27+ 原生 USB 通道支持
- [Simple Icons](https://simpleicons.org/)（CC0-1.0）— 平台品牌矢量图标
- [xhoantran/iphone-use](https://github.com/xhoantran/iphone-use)（MIT）— `native-bluetooth` CoreBluetooth HID 报告描述符参考（许可副本见 [native-bluetooth/third_party/LICENSE](native-bluetooth/third_party/LICENSE)）

</details>
