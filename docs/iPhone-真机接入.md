# iPhone 真机接入（iOS 27 原生通道）

AgenMobi 通过 iOS 27 起提供的 CoreDevice 原生通道（与 Xcode 27 Device Hub 相同）控制 iPhone：
画面是手机直接推出的 HEVC 视频流，触控、按键、剪贴板走 HID 服务。手机上不需要装任何 App，也不需要 WebDriverAgent。
底层用 [pymobiledevice3](https://github.com/doronz88/pymobiledevice3)，每台手机一个 `src/main/ios/bridge.py` 子进程。

## 前提

- iPhone 系统 iOS 27 或更高，**USB 有线连接**（暂不支持 Wi‑Fi）。
- 手机已打开 **开发者模式**（设置 → 隐私与安全性 → 开发者模式，需重启一次）。
- 电脑上装好 pymobiledevice3 11.50 或更高：

  ```bash
  pipx install pymobiledevice3      # 已安装则 pipx upgrade pymobiledevice3
  ```

  AgenMobi 会自动在 PATH、`~/.local/bin`、`/opt/homebrew/bin`、pipx 虚拟环境里找它。
  找不到时可以用 `AGENMOBI_PYTHON=/path/to/python` 指定装了 pymobiledevice3 的 Python。
- macOS 自带 usbmuxd，无需额外安装。

## 第一次连接会发生什么

1. 插上 USB，设备墙上出现 iPhone 卡片，状态「正在准备」或「等待授权」。
2. 手机弹出「要信任此电脑吗？」→ 点信任并输入锁屏密码。
3. 首次会自动下载并挂载开发者磁盘镜像（需要联网，可能要一两分钟）。
4. 建立隧道、启动画面流后变成「在线」，即可投屏、点按、群控和 MCP 调用。

设置页的「iPhone」一栏显示 pymobiledevice3 是否就绪。

## 支持范围

| 功能 | iPhone 上的实现 |
| --- | --- |
| 投屏 | 原生 HEVC 流，WebCodecs 解码 |
| 点按 / 滑动 / 拖动 | HID 触控 |
| HOME、音量 | HID 按键 |
| 返回 (BACK) | 从屏幕左边缘右滑（尽力而为） |
| 最近任务 (RECENTS) | 连按两次 HOME（尽力而为） |
| 输入文字（含中文） | 写入手机剪贴板后发送 ⌘V |
| 截图 / 启动 App / App 列表 | CoreDevice 服务 |
| 群控 | 与安卓混编，按比例映射坐标 |
| 安装 App、批量传图 | 暂不支持，任务里显示「UNSUPPORTED」 |

## 常见问题与诊断

- **提示未找到 `pymobiledevice3` 或版本过低**：先执行 `pipx install pymobiledevice3`（或 `pipx upgrade pymobiledevice3`），确保版本在 `11.50` 及以上；若安装在自定义虚拟环境，可通过环境变量 `AGENMOBI_PYTHON=/path/to/python` 指定 Python 解释器路径。
- **卡片长期停在「等待授权」或「正在准备」**：检查 iPhone 是否已点击「信任此电脑」并输入锁屏密码，以及是否在「设置 → 隐私与安全性 → 开发者模式」开启开发者模式并重启；首次连接需联网挂载开发者磁盘镜像，请保持网络畅通。
- **需要单独排查 USB 通道输出**：可在仓库根目录运行桥接脚本直接观察探测与设备列表输出：

```bash
python3 src/main/ios/bridge.py probe     # 检查 pymobiledevice3 版本
python3 src/main/ios/bridge.py watch     # 列出 USB 上的 iPhone
```
