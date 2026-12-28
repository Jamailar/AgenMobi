<div align="center">

# AgenMobi

**面向 macOS 的多设备真机控制台与 AI 手机工作流桌面应用**

[English](README.md) · **简体中文**

</div>

AgenMobi 将 **设备墙预览、单机触控与键盘输入、分组同步群控、批量维护、账号与 SIM 卡管理、内置 AI 工作流，以及本地 MCP / HTTP / A2A 1.0 开放接口** 整合在同一套设备身份与控制权调度机制之上，支持 **English / 简体中文** 双语界面（默认跟随系统语言，可在设置中随时切换）。

> **开源协议**：本项目采用 **MIT 非商用协议（MIT Non-Commercial License）** 开源，仅限个人学习、研究、教育及非商业用途。详见 [LICENSE](LICENSE)。

---

## 核心能力

| 模块 | 主要功能 |
| --- | --- |
| **多端设备接入** | 支持 Android（无线调试二维码扫码、6 位配对码、IP 连接、USB 有线、断线重连）与 iPhone（AirPlay 无线投屏 + 蓝牙 HID 控制，或 iOS 27+ 原生 USB 通道）。 |
| **设备墙与单机操控** | 无侧栏设备墙主页（支持卡片与表格双视图）；单机支持鼠标点击/拖动、滚轮触控滑动、电脑键盘直输、双向剪贴板同步与常用系统快捷键。 |
| **群控与批量维护** | 按分组发起主从实时同步操作（自动适配不同分辨率并在主控/成员旋转时安全退出）；多选设备批量打开应用、传图并等待媒体索引、安装 APK、批量截图。 |
| **账号、SIM 与短信** | 内置 25 个常用平台图标与账号台账，支持从 Android 设备自动识别账号与运营商、按账号批量联动设备，以及 USB 配对查看多机短信与查询话费余额。 |
| **内置 AI 与工作流** | 单台设备 AI 对话、Mac 端附件与网页材料预处理（PDF/Word/HTML 长图切分/HEIC 转码）、可视化流程图工作流编辑器、确认计划与定时任务调度。 |
| **开放协议接入** | 提供本机 stdio **MCP Server**、REST 风格 **本地 HTTP API** 以及标准 **A2A 1.0** Agent Card 与 HTTP Push 回调，供 Claude、Cursor 或外部 Agent 调度真机。 |
| **人机协同安全闸门** | 人与 AI 权限平等，人工操作后 AI 自动避让约 10 秒；AI 执行期间顶部常驻「AI 控制中」提示，点击「手动接管」立即撤销后续写入。 |
| **多语言支持** | 原生支持 **English** 与 **简体中文** 桌面界面与系统文件对话框，首次启动自动匹配系统语言，可在 **设置 → 通用 → 语言** 一键切换。 |

---

## 环境要求与快速开始

### 运行环境

- **操作系统**：macOS（Apple Silicon 或 Intel）
- **Node.js**：`>= 22.12.0`
- **可选依赖**（按需安装）：
  - **iPhone 无线投屏（AirPlay）**：预装支持 `-vrtp` 的 UxPlay 与 GStreamer 环境
  - **iPhone USB 原生通道（iOS 27+）**：`pipx install pymobiledevice3`（`>= 11.50`）
  - **AI 读取 PDF 附件**：安装 `pdftotext`（如 `brew install poppler`）

### 从源码启动

```sh
git clone https://github.com/Jamailar/AgenMobi.git
cd AgenMobi
npm ci
npm run prepare:assets
npm start
```

- `npm run prepare:assets` 会下载并校验官方 `scrcpy-server v3.3.3` 的 SHA-256，同时准备 macOS 版 Android Platform Tools（`adb`）。
- 若本机已通过 Android Studio 或 Homebrew 安装了 `adb`，应用在运行时会优先复用本机 `adb`，避免不同版本的 ADB server 互相抢占重启；也可随时在 **设置 → 通用 → adb** 中手动指定。

### 多路推流与本机预演

从 **设备墙 → 推流 → 添加节目** 选择最多四个本地 MP4 或 MOV 文件。点击 **全部预演** 后，每路的画面和原声都会发到本机独立的接收器。可单独停止一路，也可以全部停止。核对通过后，点击 **回看开头** 查看接收端保存的前 12 秒。在 **素材** 里可以播放完整节目。

展开 **素材** 可追加视频、调整顺序、添加 UTF-8 字幕。预演无需手机、账号或外网。**测试推流** 会将内容发往所填的 RTMP 地址。请仅使用自己控制的测试接收器，不要填写凭据或推流密钥。

源码开发时，首次预演前执行 `npm run prepare:media`。编译媒体工具需要 Xcode 命令行工具、Meson、Ninja、pkg-config，Intel 架构另需 NASM。执行 `npm run smoke:media` 可以测试四路本机收发。打包时会自动准备媒体工具。

### 打包 macOS 应用

```sh
npm run package:mac
```

构建完成后会在 `releases/` 目录生成本机架构的 `.app` 与 `.dmg` 安装镜像（内置 FFmpeg、ffprobe、字幕库、`adb` 与 Mac 原生蓝牙辅助工具 `AgenMobiMacMouse.app`）。将 `AgenMobi.app` 拖入「应用程序」即可使用。默认使用本地临时签名。公开发布需自行进行 Developer ID 签名与 Apple 公证。第三方媒体组件各自保留原有许可证。应用包的 `Contents/Resources/media` 包含声明、源码地址、校验值和构建脚本。

---

## 操作说明与开发文档

所有用户操作手册与开放接入文档均位于 `docs/` 目录：

| 文档 | 内容说明 |
| --- | --- |
| [设备接入指南](docs/设备接入指南.md) | Android 无线调试（扫码 / 配对码 / IP）、USB 接入、ADB 配置与 iPhone AirPlay 接入步骤 |
| [设备操控与群控指南](docs/设备操控与群控指南.md) | 设备墙与表格视图、单机鼠标/键盘/剪贴板操控、快捷键速查、分组同步群控与批量维护 |
| [账号与 SIM 卡管理指南](docs/账号与SIM卡管理指南.md) | 25 平台账号管理、Android 自动读取、按账号联动设备、SIM 卡台账、短信收件箱与查余额 |
| [AI 与工作流指南](docs/AI与工作流指南.md) | AI 模型配置、单机 AI 对话、Mac 端附件预处理、流程图工作流、定时任务与人机接管机制 |
| [蓝牙控制与固件指南](docs/蓝牙控制与固件指南.md) | Mac 原生蓝牙 HID 配置（零硬件）、ESP32-C3 固件烧录、Pointer 2/3/4 协议与按键绑定 |
| [iPhone 真机接入指南](docs/iPhone-真机接入.md) | 基于 `pymobiledevice3` 的 iOS 27+ 原生 USB 通道前置条件、连接流程与常见诊断 |
| [MCP 接入说明](docs/MCP.md) | 连接 Claude Desktop / Claude Code / Cursor 的 stdio MCP Server 配置、坐标规则、工具与错误码 |
| [A2A 1.0 与本地 HTTP 接入指南](docs/A2A接入指南.md) | 本地 HTTP 工作流接口、A2A 1.0 Agent Card / Push 回调与独立 CLI 客户端使用说明 |
| [界面设计规范](docs/设计规范.md) | 色彩令牌、排版尺度、组件交互与动效规则 |

---

## 常用开发与验证命令

```sh
npm test                 # 运行全部单元测试（node:test）
npm run typecheck        # TypeScript 类型检查
npm run build            # 打包渲染层（esbuild）
npm run smoke:group      # 设备协调器与群控烟雾测试
npm run m0:mcp:smoke     # MCP Bridge 握手与工具协议烟雾测试
```

---

## 仓库结构

```text
AgenMobi/
├── src/
│   ├── main/             # Electron 主进程（设备管理、投屏、控制权调度、AI、HTTP/A2A、SMS）
│   ├── mcp/              # stdio MCP Server 与主进程通信桥接
│   ├── renderer/         # React + TypeScript 桌面界面、WebCodecs 解码与多语言资源 (i18n/)
│   └── shared/           # 跨进程共享契约、平台定义与键盘映射
├── android/sms-helper/   # 配套 Android 短信与余额查询辅助组件源码
├── firmware/             # ESP32-C3 多机蓝牙鼠标/键盘固件 (AgenMobiC3Mouse)
├── native-bluetooth/     # macOS CoreBluetooth 虚拟 HID 辅助工具源码与构建脚本
├── scripts/              # 独立 A2A 客户端、macOS 打包脚本与烟雾测试工具
├── m0/                   # 独立最小验证壳与资源准备脚本 (prepare.mjs)
├── docs/                 # 用户操作说明与接口接入文档
├── test/                 # 单元测试与脱敏 UI 树样例
└── assets/               # 应用图标与静态资源
```

---

## 第三方致谢

AgenMobi 基于或集成了以下优秀的开源项目（各组件仍遵循其原有开源许可）：

- [scrcpy](https://github.com/Genymobile/scrcpy)（Apache-2.0）— Android 屏幕编码与触控/剪贴板协议通道
- [Tango ADB (`@yume-chan/adb`)](https://github.com/yume-chan/ya-webadb)（MIT）— Node.js / WebCodecs ADB 与 scrcpy 协议实现
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)（MIT）— MCP Server 协议实现
- [A2A JavaScript SDK](https://github.com/a2aproject/a2a-js)（Apache-2.0）— Agent2Agent 1.0 协议支持
- [UxPlay](https://github.com/FDH2/UxPlay)（GPL-3.0，外部运行依赖）— iPhone AirPlay 无线投屏接收端
- [pymobiledevice3](https://github.com/doronz88/pymobiledevice3)（GPL-3.0，外部运行依赖）— iOS 27+ 原生 USB 通道支持
- [Simple Icons](https://simpleicons.org/)（CC0-1.0）— 平台品牌矢量图标
- [xhoantran/iphone-use](https://github.com/xhoantran/iphone-use)（MIT）— `native-bluetooth` CoreBluetooth HID 报告描述符参考（许可副本见 [native-bluetooth/third_party/LICENSE](native-bluetooth/third_party/LICENSE)）

---

## 开源协议

本项目基于 **MIT 非商用协议（MIT Non-Commercial License）** 开源，完整条款请阅读 [LICENSE](LICENSE)。

- **允许**：个人学习、技术研究、教育教学与非营利性测试评估，在保留版权与协议声明的前提下免费使用、修改与分发。
- **禁止**：未经版权持有人事先书面许可，不得将本软件或其衍生作品用于任何直接或间接的商业用途（包括销售、出租、商业化 SaaS 托管、收费服务集成或商业生产运营等）。

---

## 作者

- X (Twitter)：[@JambaHailar](https://x.com/JambaHailar)
