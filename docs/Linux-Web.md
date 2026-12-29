# Linux Web 与远程访问指南

一台 Linux 主机可以一直连接 Android 手机。浏览器负责显示视频和接收操作，Agent 使用独立的 MCP 授权。主机无需桌面环境。macOS 和 Windows 上的内置 Web 使用相同界面和授权流程。

新用户可以先看 [README 的三种连接方式](../README.zh-CN.md#远程访问与组网)。以下步骤适合负责安装和维护主机的人。

## 安装 Linux 服务

准备一台使用 systemd 和 udev 的 Linux 主机。下面以 Debian 为例。先检查 CPU 架构。

```sh
uname -m
```

| 输出 | 安装包 | 依赖 |
| --- | --- | --- |
| `x86_64` | `linux-amd64.deb` 或 `linux-x64.tar.gz` | 随包提供 ADB |
| `aarch64` | `linux-arm64.deb` 或 `linux-arm64.tar.gz` | apt 自动安装 ADB，压缩包需先执行 `sudo apt install adb` |

从 [Releases](../../../releases/latest) 下载主机对应的安装包和 `SHA256SUMS.txt`。在单独的下载目录中核对校验和，确认本机 `5037` 没有被其他用户的 ADB 进程占用。以下两种方式任选一种。升级时沿用原安装方式，避免重复的服务定义。

**Debian 安装包**　以下以 x64 为例，ARM64 将 `amd64` 换成 `arm64`。

```sh
sha256sum --ignore-missing -c SHA256SUMS.txt
sudo apt install ./AgenMobi-*-linux-amd64.deb
systemctl is-active agenmobi agenmobi-adb
sudo agenmobi-code --status
```

**压缩包**　在单独目录解压已核验的包。ARM64 将 `x64` 换成 `arm64`。

```sh
tar -xzf AgenMobi-*-linux-x64.tar.gz
cd agenmobi
sudo ./install-linux.sh
systemctl is-active agenmobi agenmobi-adb
sudo agenmobi-code --status
```

安装程序将运行文件放到 `/opt/agenmobi`。它建立专用用户和 USB 权限规则，启用 Web 服务及本机 ADB。运行时无需安装 npm。插入手机、开启 USB 调试并在手机上核对指纹、批准连接。用服务账户检查 ADB 列表。

```sh
sudo -H -u agenmobi /opt/agenmobi/bin/adb devices -l
```

设备显示 `device` 后即可预览。状态为 `unauthorized` 时解锁手机并确认提示。看到 `no permissions` 时重新插拔数据线并检查 `/etc/udev/rules.d/75-agenmobi-adb.rules`。无线配对先使用 ADB 的 mDNS 发现，Linux 也可安装 `avahi-utils` 并运行 Avahi 作为后备。二维码和配对码都要求主机与手机在可互访的网络中。

## 打开管理页

### 局域网 HTTPS

1. 从主机可信终端执行 `sudo agenmobi-code --status`，记录局域网地址与 SHA-256 指纹。
2. 在同一网段的浏览器打开该地址，核对浏览器显示的证书指纹。无法核对时请使用 SSH 或受信任的域名。
3. 执行 `sudo agenmobi-code`，在浏览器输入生成的 10 位数字。每个码只可用一次，5 分钟内有效。请避免把登录码、注册链接或证书私钥贴到聊天、工单和截图里。

Linux 安装包默认启用局域网 HTTPS。自动证书在主机上生成，私钥留在数据目录。应用会检查私有 IPv4 地址，发现新增地址或证书即将过期时更新证书。换网后请重新核对地址和指纹。浏览器按访问来源保存登录状态，换了 IP 或域名可能需要重新验证。

### 本机管理和 SSH 转发

保存和修改域名需要桌面应用或本机管理页。仅通过局域网地址登录无法修改域名。Linux 没有显示器时，按以下方式转发。`phone-host` 是你自己设置的 SSH 主机名或别名。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17866:127.0.0.1:17866 phone-host
```

保持上述终端打开。在另一个终端运行 `ssh -t phone-host sudo agenmobi-code`，访问 [本机管理页](http://127.0.0.1:17866) 并登录。在 SSH 客户端按 Ctrl+C 关闭隧道。使用公钥和可信主机指纹，组网内访问无需额外开放公网 SSH 端口。

Mac 如果已经能无交互地通过 SSH 执行远端 `agenmobi-code --ticket`，可选用下面的快捷入口。它仅绑定本机回环端口，并用一次性凭证打开 Chrome。需要输入 sudo 密码的主机请使用上面的手动流程。

```sh
AGENMOBI_SSH_HOST=phone-host bash scripts/network/open-mac.sh
```

[可选网络脚本](../scripts/network) 单独维护。自制启动器会包含你的 SSH 别名，应放在源码目录之外。桌面应用不会替你安装隧道、修改 SSH 配置或添加开机任务。

### 异地私网

推荐先用 [Tailscale 快速入门](https://tailscale.com/kb/1017/install) 把主机、浏览器所在机器和需要访问的 Agent 加入同一私网。限制网络访问策略，允许相关设备连接主机的 HTTPS 服务。需要 SSH 管理时单独放行对应的 SSH 连接。

1. 从访问端运行 `tailscale ping phone-host`。[连接类型说明](https://tailscale.com/kb/1257/connection-types) 介绍如何分辨直连和中继。浏览器标题栏显示的是实际 WebSocket 往返时间。
2. 在管理台启用 [MagicDNS 和 HTTPS](https://tailscale.com/kb/1153/enabling-https)。证书透明度日志会公开完整机器名，请避免用个人姓名或内部项目名命名。
3. 在手机主机上确认 [Serve](https://tailscale.com/kb/1242/tailscale-serve) 的现有规则和 HTTPS 入口。保留已有服务。以下示例仅适用于该主机根路径空闲的情况。

```sh
tailscale serve status
tailscale serve --bg http://127.0.0.1:17867
tailscale serve status
```

4. 在「远程访问 → 域名与登录」保存 Serve 给出的完整主机名，再配置下方的登录方式。桌面版代理目标改为 `127.0.0.1:17877`。无需开启 Funnel。使用 Serve 后，浏览器和 MCP 客户端均可使用同一私网 HTTPS 域名。

## 域名和独立网关

应用一次配置一个完整域名。这个域名可以是私网的 `.ts.net` 地址，也可以是自己的域名。局域网 IP 入口仍可独立使用。保存域名后，代理后端才开始在回环地址监听。

| 用途 | Linux 服务 | macOS / Windows 桌面 |
| --- | --- | --- |
| 局域网 HTTPS，限制网络来源 | `17865` | `17875` |
| 回环管理，禁止公开 | `17866` | `17876` |
| 回环代理，仅由同机代理或隧道连接 | `17867` | `17877` |

### 网关与应用同机

将域名的 DNS 记录指向网关。在本机保存同一域名，省略 `https://`、端口、路径和末尾的斜杠。使用同机 [Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) 时可以采用以下配置。请替换示例域名。

```caddyfile
phones.example.com {
    reverse_proxy 127.0.0.1:17867
}
```

确认网关满足 [Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) 的证书申请条件。将配置合并进现有站点，校验通过后再重载。以 Debian 的 Caddy 服务为例。

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

自定义代理须保留原始 `Host`，由代理设置 `X-Forwarded-Proto: https`，并支持 WebSocket 升级、长连接和上传。把整个站点的根路径转到同一服务，涵盖 `/api/`、`/mcp`、`/oauth/` 和 `/.well-known/`。请勿缓存登录和 API 响应。登录码只适用于本机和局域网入口。未配置登录方式时，域名入口保持锁定。

### 网关在另一台 VPS

当手机主机位于家庭网络，公网网关在 VPS 时，可让手机主机主动发起 [SSH 反向转发](https://man.openbsd.org/ssh#R)。下面假设 VPS 的 SSH 别名为 `gateway`，已核对主机指纹并允许该用户做回环转发。VPS 上的 SSH 服务应保持 [`GatewayPorts no`](https://man.openbsd.org/sshd_config#GatewayPorts)，避免把转发端口绑定到公网。

```sh
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 -R 127.0.0.1:27867:127.0.0.1:17867 gateway
```

保留这个进程。桌面主机把最后一个 `17867` 改为 `17877`。在 VPS 上用 `ss -lnt` 确认 `27867` 只绑定在 `127.0.0.1`，再把 VPS 的 Caddy 目标设为 `127.0.0.1:27867`。域名解析到 VPS。断开 SSH 后代理后端不可达，长期使用可由管理员自行配置服务管理器。

只公开受保护的 HTTPS 站点。不要公开 `5037`、明文管理端口、回环代理端口、工作流 HTTP API 或 SSH 隧道的后端端口。若使用独立 VPS，浏览器往返会经过它。需要低延迟时先比较私网直连。

## 登录和授权

- **通行密钥**　在本机页面生成首次注册链接。用自己的浏览器打开，在 5 分钟内完成注册。链接持有人可以注册管理员凭据，请妥善保管。以后可通过同一域名添加其他通行密钥。
- **密码与动态码**　设置用户名和密码后，从验证器扫描二维码并输入 6 位动态码完成启用。可以和通行密钥同时开启。
- **浏览器会话**　普通登录有效 7 天。域名通行密钥登录可选择信任浏览器 1 年。会话按来源隔离，最多保留 32 个。重启服务无需重复登录。修改安全设置或授权新 Agent 需要最近 15 分钟内验证。必要时使用「退出其他浏览器」。
- **更换域名**　保留可用的本机入口。修改域名会撤销旧域名的浏览器会话和 Agent 授权。通行密钥绑定原域名，在新域名需重新注册。更新 Agent 的 MCP 地址并重新授权。
- **Agent**　在「设置 → MCP」选择本地或远程。按手机、操作权限和期限分配授权。用 `list_devices` 核对范围。到期后重新批准。撤销会释放对应 Agent 占用的手机。详见 [MCP 接入说明](MCP.md)。

![选择登录方式和反向代理目标](images/remote-zh.png)

## 备份、升级和恢复

- `/var/lib/agenmobi/state/state.json` 保存设备、账号和任务数据，`runs/` 保存任务附件。`security/` 保存 Web 设置、认证数据库和自动生成的局域网证书。动态码使用的 `mfa.key` 需要和数据库一起保护。使用同一份数据目录才能在重启后恢复会话。
- 升级前暂停任务，执行 `sudo systemctl stop agenmobi`，将状态目录及 `/etc/agenmobi` 备份到仅管理员可读的加密存储。使用 `.deb` 时执行 `sudo apt install ./新版文件名.deb`。压缩包请在新目录解压并运行安装脚本。它会更新程序和服务定义、重启本机 ADB 及 Web 服务，保留数据目录。核对入口、设备和会话。恢复较早的数据库可能恢复已撤销的授权，恢复后请逐项检查。
- 卸载 Debian 包可执行 `sudo apt remove agenmobi`。会停止服务，保留专用用户、`/var/lib/agenmobi` 和 `/etc/agenmobi`。这些目录包含已授权的设备和凭据，请按私密资料管理。
- 从桌面迁移数据时，保留源机副本并核对设备标识。不要直接覆盖已经在使用的数据库。两台主机随后独立保存数据。不要把系统钥匙串、SSH 私钥、ADB 身份、AirPlay 密钥或部署配置复制到仓库。更换主机后在手机上重新核对 USB 授权。
- 老版本已存在 `/etc/agenmobi/server.key` 和 `server.crt` 时，安装器保留这组证书，新安装默认使用自动证书。需要指定证书时，在 `/etc/agenmobi/web.env` 设置 `AGENMOBI_TLS_KEY` 和 `AGENMOBI_TLS_CERT` 两个文件路径，保证服务用户可以读取，重启服务。手动证书需自行维护。外部网关证书独立于局域网证书。
- 上传每批最多 32 个文件，每张图片上限 32 MiB，单个视频或 APK 上限 512 MiB。临时区总上限 1 GiB。成功后释放临时文件，失败任务最多保留约 30 分钟。重启会清理临时区。

## 故障排查

| 现象 | 检查方法 |
| --- | --- |
| 局域网没有地址 | 确认 Web 开启，检查主机私有 IPv4、接入点隔离、同网段路由和防火墙。查看 `sudo agenmobi-code --status` |
| 打得开网页但没有视频 | 使用支持 WebCodecs 的 Chrome 或 Edge。核对证书和安全上下文，确认代理允许 WebSocket 升级。检查手机是否在线 |
| 代理返回 502 | 检查 Web 开关和域名是否已保存。确保代理指向正确的回环后端。若有 SSH 转发，确认隧道仍在线 |
| 代理返回 403 | 检查代理保留的 Host、HTTPS 标头、来源地址与已配置域名。应用只接受来自回环的代理连接 |
| 域名页没有登录码 | 这是预期行为。用本机入口配置通行密钥或密码与动态码 |
| Agent 看不到某台手机 | 在授权记录中核对设备、权限、有效期和访问来源。核对 Agent 使用的地址，再调用 `list_devices` |
| Web 被关闭 | Linux 本机管理页仍可通过 SSH 转发打开。桌面版回到应用的「设置 → 远程访问」重新打开 |
| 重启后要求登录 | 检查域名、协议、端口、浏览器配置文件和 Cookie 是否保持一致。检查状态目录权限、主机时钟、会话期限及是否主动退出过 |

查看服务和近期日志时，分享前请去除设备标识、主机名及其他个人信息。

```sh
systemctl status agenmobi agenmobi-adb
sudo journalctl -u agenmobi -n 50 --no-pager
```

## 从源码构建

在 macOS 或 Linux 的仓库根目录，用 Node.js 22.12 以上版本、npm、curl 和 tar 构建。`npm run package:linux -- arm64` 可以生成 ARM64 包。

```sh
npm ci
npm run package:linux -- x64
# 需要 .deb 时，在 Debian 上对单个压缩包执行
bash scripts/package-deb.sh releases/AgenMobi-*-linux-x64.tar.gz
```

如果仅想在开发机上试用，执行 `npm run build:web` 和 `npm run start:web`。默认只提供 `http://127.0.0.1:17866`。在另一个终端运行 `node dist/web/server.mjs --code`。开发模式使用 `dist/web/data`，建议用 `AGENMOBI_DATA` 指定源码目录以外的专用位置。启动、生成登录码和查看状态时应使用同一目录。设置 `AGENMOBI_LAN=1` 后才启用自动局域网 HTTPS。
