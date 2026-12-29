# MCP 接入说明

先确认 Agent 在哪里运行。直接控制手机选择 MCP。调用本机工作流、派发 A2A 任务时，另见 [A2A 与本地 HTTP 指南](A2A接入指南.md)。

## 远程 MCP

1. 在手机主机开启 Web 模式，按[组网教程](../README.zh-CN.md#远程访问与组网)准备客户端可以访问的 HTTPS 地址。先用客户端所在网络的浏览器确认可以登录。
2. 打开「设置 → MCP → 远程」。复制完整的 `/mcp` 地址到 Agent，传输类型选 **Streamable HTTP**。远程客户端必须能验证 HTTPS 证书。云端 Agent 还需能访问该网络。仅在自己的笔记本上安装 VPN 无法使云端执行环境加入私网。
3. 首次连接会打开浏览器。确认是自己刚刚发起的请求，核对客户端名和回调地址，登录后再勾选手机。默认没有选中手机。为每个客户端独立选择权限和有效期。
4. 先调用 `list_devices`。只使用这次授权可见的 `deviceId`。支持 OAuth 刷新的客户端可以在授权期限内续期。关闭浏览器后 Agent 仍可使用有效授权。

以 Codex 为例，请将域名替换成设置页显示的地址。

```sh
codex mcp add agenmobi-remote --url https://phones.example.com/mcp
codex mcp login agenmobi-remote
```

<img src="images/authorization-zh.png" alt="限制示例 Agent 可访问的手机和权限" width="500">

### 权限和有效期

| 设置 | 范围 |
| --- | --- |
| 设备列表 | 仅列出被授权的 Android 手机 |
| 查看屏幕和应用 | 增加应用列表、截图、页面控件树。画面可能含个人信息 |
| 控制手机 | 增加独占控制、点击、长按、滑动、输入、按键与打开应用 |
| 读取账号、设备档案和 SIM 卡信息 | 独立于屏幕权限。与控制权限同时授予后可按账号启动应用 |
| 编辑档案 | 需先允许读取。可编辑设备资料、SIM 和账号记录，包括删除账号 |

- 授权期可选 1、30、90、365 天。OAuth 支持客户端动态注册、授权码与 PKCE S256、访问令牌和续期令牌轮换。访问令牌最长 1 小时，续期不能超过批准的总期限。发现旧续期令牌被重复使用时会撤销该授权。
- 客户端不支持 OAuth 时，展开「独立令牌」，指定名字、手机和权限。生成的值仅显示一次，应存入客户端密钥管理器并通过 `Authorization: Bearer` 发送。不要放进 URL、聊天记录或公开配置文件。
- 在「已授权的 Agent」中检查手机范围、权限和期限。点「撤销」会使该授权失效并释放对应的控制权。手动接管手机只会中断当前操作。退出浏览器也不会撤销独立的 Agent 授权。
- 所有 Agent 的近期操作保留最近 500 条元数据，网页展示最新 50 条。包括时间、名称、操作、设备和结果，不保存工具参数、截图、动态码或令牌。
- 远程工具按权限动态提供。工作流、A2A、本机文件访问和 Mac 专有能力仍在桌面端。用客户端的 `tools/list` 查看实际清单。

### Linux 主机本地接入

在 Linux 的本机管理页选择「MCP → 本地」，使用 `http://127.0.0.1:17866/mcp`。也可在建立了同端口 SSH 转发的电脑上使用。这个地址在其他电脑上指向各自的本机。首次连接同样需要浏览器授权。关闭 Web 模式后，HTTP MCP 暂停，Linux 的本机管理页仍可用于恢复。

## 桌面本地 MCP

在 **macOS 或 Windows 桌面应用** 的「设置 → MCP → 本地」点击「复制配置」，粘贴到可信客户端。使用 stdio 时保持桌面应用运行，Web 模式可以关闭。本地 MCP 具有桌面端的操作能力，请只将配置交给可信的本机程序。示例为 macOS 开发环境，实际路径以本机复制结果为准。

```json
{
  "mcpServers": {
    "agenmobi": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/Applications/AgenMobi.app/Contents/Resources/app/src/mcp/index.mjs"],
      "env": { "AGENMOBI_RENDEZVOUS": "/Users/<username>/Library/Application Support/AgenMobi/mcp-socket" }
    }
  }
}
```

应用优先使用找到的 Node 可执行文件，未安装 Node 时可以使用应用内运行时。请完整保留复制出的 `command`、`args` 和 `env`。本机路径和环境变量由当前系统生成，升级或移动应用后可以重新复制。Windows 使用命名管道，macOS 使用本地 Unix 套接字。

下文记录桌面本地工具。Mac 可连接 Android 和 iPhone，Windows 连接 Android。远程 HTTP MCP 只提供上表范围内的子集。

## 推荐流程

1. `list_devices` / `list_accounts`：查看每台手机的用途简介、挂载账号摘要与占用状态；用 `get_device_context` 或 `get_account` 读取手机与账号的完整运营规划、内容方向与发布规范，确定目标 `deviceId` 和目标账号。外部 AI 也可用 `save_account`、`delete_account`、`update_device_context` 直接维护这些记录。
2. 多 Agent 共用同一台手机时，可先调用 `acquire_device` 排队获取独占控制权（按先来先服务排队，直到获得设备或超时），操作结束后调用 `release_device` 立即释放，让下一个 Agent 接手。
3. `get_screen`：取得截图、`snapshotId` 和坐标空间 `width × height`。
4. `tap` / `swipe` / `long_press`：坐标取自这张截图。每个 `snapshotId` 只能用一次。
5. 需要输入时：`tap` 输入框 → `type_text` → `press_key ENTER`。后两步可以不传 `snapshotId`。
6. 再次 `get_screen` 确认结果，然后进行下一步。

## 设备寻址

- `deviceId` 是 AgenMobi 为这台手机分配的持久 ID，绑定到硬件指纹。手机断线重连、换 IP、USB 和无线切换都不会改变它，桌面应用重启后也不变。
- 按账号找手机时，先用 `list_accounts` 查询绑定的 `deviceId`，再用 `list_devices` 确认可用状态。
- 不要按列表顺序选手机。`list_devices` 返回 `name`（用户可改名）、`manufacturer`、`model`、`platform`、`osVersion`、`connection`（`usb` 或 `wifi`）和当前 `serial`，用来让用户确认目标。
- 每个 MCP 会话第一次 `get_screen` 或 `launch_app` 时占用该手机，`controlledBy` 会显示 `this_session`。其他会话在此期间收到 `DEVICE_BUSY`。有待用截图时，占用持续至截图的 `expiresAt`；截图消费后按 30 秒空闲超时释放。会话断开、设备连接变化或用户点击「手动接管」时立即释放。手动操作后约 10 秒内，AI 会等待。
- 不同手机可以由同一会话或不同会话并行操作，每台手机内部的操作按顺序执行。

## 坐标与截图

- 坐标单位是 `get_screen` 返回图片的像素，原点在左上角，有效范围是 `0 ≤ x < width`、`0 ≤ y < height`。AgenMobi 按像素中心换算到手机的实际分辨率和当前方向，Agent 不需要自己缩放。
- 默认把截图长边缩到 1568 像素以内、总像素不超过 115 万。大多数视觉模型会自动缩小更大的图片，那样模型看到的坐标会和真实像素对不上。需要看清小字时可传 `maxSize`（256–4096），此时只按长边限制缩放。
- 返回的 `screenWidth`、`screenHeight` 是手机原始截图分辨率，`scale` 是图片宽度与原始宽度之比，`rotation` 是当前方向（0、90、180、270）。
- 截图在 60 秒后过期（见 `expiresAt`）。旋转、其他操作改变画面、用户接管、断线都会让截图失效。
- 坐标越界返回 `INVALID_ARGUMENT`，消息里写明有效范围，此时截图仍然有效，可以改正坐标后重试。

## 工具

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `list_devices` | 无 | 返回 `{ devices: [...] }`，含身份、状态、设备简介 `note`、挂载账号摘要 `accounts`、`aiAvailable`、`unavailableReason` 与 `queuedWaiters`。 |
| `list_accounts` | 可选 `platform`、`deviceId`、`query`、`includeContext` | 列出平台账号和绑定的设备，支持关键词检索与一次返回完整 `context`。安卓账号可返回应用包名；iPhone 的 Bundle ID 用 `list_apps` 查询。 |
| `get_device_context` | `deviceId` | 读取指定手机的完整上下文档案（`note`、Markdown `context`、SIM 卡与所有绑定账号的完整规划）。 |
| `update_device_context` | `deviceId`，可选 `note`、`context` | 局部更新指定手机的定位简介与自由格式详细上下文（支持 Markdown）。 |
| `get_account` | `accountId` | 读取单个账号的完整档案，包括自由格式的运营规划、内容方向与规范文档 `context`。 |
| `save_account` | 可选 `accountId`、`platform`、`handle`、`name`、`deviceId`、`simSlot`、`note`、`context` | 新增（省略 `accountId`）或局部更新（传入 `accountId`）平台账号及运营档案。 |
| `delete_account` | `accountId` | 删除 AgenMobi 里的一条账号记录（不影响手机上的 App 登录态）。 |
| `acquire_device` | `deviceId`，可选 `timeoutMs`（默认 20000，最大 25000） | 排队获取并独占指定手机的 MCP 控制权（多 Agent FIFO 排队，人工接管时立即返回 `CONTROL_DENIED`）。 |
| `release_device` | `deviceId` | 立即释放当前 MCP 会话对指定手机的独占权，唤醒队列中的下一个 Agent。 |
| `get_screen` | `deviceId`，可选 `maxSize` | 返回 PNG 图片和 JSON 元数据。 |
| `tap` | `deviceId`、`snapshotId`、`x`、`y` | 点击一次。 |
| `long_press` | `deviceId`、`snapshotId`、`x`、`y`，可选 `durationMs`（300–3000，默认 800） | 原地按住。 |
| `swipe` | `deviceId`、`snapshotId`、`fromX`、`fromY`、`toX`、`toY`，可选 `durationMs`（80–3000，默认 300） | 手指从起点滑到终点。向上滑看下方内容。 |
| `type_text` | `deviceId`、`text`，可选 `snapshotId` | 粘贴到当前聚焦的输入框，支持中文，不自动回车。 |
| `press_key` | `deviceId`、`key`，可选 `snapshotId` | `HOME`、`BACK`、`ENTER`、`RECENTS`、`DELETE`（删除光标前一个字符）。 |
| `launch_app` | `deviceId`、`packageName` | 打开应用并占用该手机。 |
| `list_apps` | `deviceId` | 可从桌面启动的应用包名，`userApp` 表示用户安装。 |

### 工作流

用户在 AgenMobi 里保存的工作流（说明 + 按顺序的步骤）可以从外部触发，交给手机上的内置 AI 执行。外部 Agent 不需要自己读屏点击。

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `list_workflows` | 无 | 返回 `{ workflows: [...] }`：`id`、`name`、`description`、`instructions`、`steps`、`variables`、`approval`、`externalApproval`、`defaultDevices`。 |
| `run_workflow` | `workflow`（id 或名称），可选 `deviceIds`、`accountIds`、`message`、`variables`、`files`（本机绝对路径）、`urls`、`requestId`、`callbackUrl` | 定向运行。目标依次取 `deviceIds`、`accountIds` 所在的手机、工作流的默认设备。立即返回 `{ runs: [{ runId, deviceId, status }], failed }`。`message` 附在工作流说明后，文件和链接作为材料交给 AI。重复的 `requestId` 返回已有的运行。 |
| `get_workflow_run` | `runId` | 状态、`message`、`plan`、`steps`、`answers`，视频任务另有 `result`。带 `confirmation` 表示等待：`question` 缺少信息，`plan` 等待批准，`action` 需要用户先处理手机。 |
| `respond_workflow_run` | `runId`，`answer` 或 `approved`；可带 `interactionId`、`revision`、`replyId` | `answer` 可以是文本或 `{topic,title,body}`。新持久交互卡应同时携带三个回应身份字段，重试复用 `replyId`。计划的外部批准要求工作流开启「允许外部调用方批准」。 |
| `resume_workflow_run` | `runId` | 完成 `action` 卡要求的手机操作后，恢复同一次运行并重新核对当前页面。问题和计划仍须先回应。 |
| `list_workflow_run_events` | `runId`，可选 `afterSeq` | 返回持久事件和 `delivery` 投递状态；可按序号增量读取。 |
| `list_workflow_runs` | 可选 `workflow`、`deviceId`、`limit` | 最近的工作流运行，最新的在前。 |
| `cancel_workflow_run` | `runId` | 停止运行。已经操作过手机的运行可能需要核对。 |

运行期间不要再用 `tap` 等工具直接操作同一台手机。同样的功能也可以通过本地 HTTP 接口调用，见 [A2A 与本地 HTTP API 接入指南](A2A接入指南.md#2-本地-http-工作流接口)。

### 一个账号、一段视频：外部提交到发布前

此流程使用 `builtin-xhs-video-prepare`。先在 AgenMobi 登记小红书账号并绑定手机。MCP 调用 `list_accounts`，HTTP 调用 `GET /v1/devices` 并读取对应设备的 `accounts`，都能取得 `accountId` 和 `deviceId`。每次传一个已登记账号、一台匹配的手机和一个 MP4。AgenMobi 会在手机上核对实际登录账号。`files` 接受运行桌面 App 的 Mac 上的绝对路径，HTTP 也可以用 `attachments: [{"name":"clip.mp4","base64":"…"}]` 直接传文件内容。

如果该内置工作流已从本机列表移除，可通过 A2A 调用 `xhs_prepare_video`。详见 [A2A 与本地 HTTP API 接入指南](A2A接入指南.md)。

MCP 调用 `run_workflow`：

```json
{
  "workflow": "builtin-xhs-video-prepare",
  "deviceIds": ["替换为目标 deviceId"],
  "accountIds": ["替换为已登记 accountId"],
  "files": ["/path/to/video.mp4"],
  "requestId": "41345938-048d-45f3-9b02-6bfc04431101",
  "callbackUrl": "http://127.0.0.1:8899/agenmobi/events"
}
```

HTTP 使用同一请求体，去掉 `workflow` 字段，将工作流放在路径中。从「设置 → MCP → 本地 → 其他接入方式」生成 token；接收回调的服务需要先在 `8899` 端口运行。

```sh
curl --fail-with-body http://127.0.0.1:47380/v1/workflows/builtin-xhs-video-prepare/runs \
  -H "Authorization: Bearer $AGENMOBI_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @video-run.json
```

保存返回的 `runs[0].runId`。请求重试使用相同 `requestId` 和相同账号、素材、输入及回调地址；相同编号对应不同内容会返回冲突。中途补充内容或恢复时继续使用这个 `runId`，不再提交新任务。

`variables.主题` 是本次视频的实际内容说明；提供 `标题` 和 `正文` 时沿用指定文案。缺少主题且文件名无法说明内容时，任务会保存为 `blocked` 并发出 `run.needs_input`，不猜测视频内容。读取 `get_workflow_run` 或 `GET /v1/runs/{runId}`，取当前 `confirmation.id` 和 `confirmation.revision`。

例如通过 MCP `respond_workflow_run` 补充，或向 `POST /v1/runs/{runId}/respond` 发送相同内容（HTTP 可去掉 `runId`）：

```json
{
  "runId": "替换为原 runId",
  "interactionId": "替换为当前 confirmation.id",
  "revision": 1,
  "replyId": "41345938-048d-45f3-9b02-6bfc04431102",
  "answer": {
    "topic": "周末在家准备早餐，煮粥并烤面包",
    "title": "慢慢准备一顿早餐",
    "body": "今天的早餐是热粥和烤面包。"
  }
}
```

`topic`、`title`、`body` 至少填写一项。仅提供实际主题就足够继续。视频准备按 20 字核对标题，显式指定的标题过长时会请求缩短。正文输入最多 4096 字，写入后会从手机表单回读。回应重试保持完整内容和 `replyId` 不变。旧卡或旧修订号返回 `INTERACTION_STALE`，同一个回应编号用于不同答案返回 `REPLY_CONFLICT`，两者的 HTTP 状态均为 409。

| 当前交互 | 下一步 |
| --- | --- |
| `question` | 提供实际主题，或直接提供标题和正文。 |
| `plan` | 核对计划后用 `approved: true`；工作流未允许外部批准时，在桌面应用内批准。 |
| `action` | 按卡片说明解锁、切换账号或关闭遮挡等，然后调用 `resume_workflow_run({runId})`，或 `POST /v1/runs/{runId}/resume`（空请求体）。桌面按钮为「已处理，继续核对」。 |

持久卡在应用重启后仍可查询和回应。恢复沿用原运行及已保存的材料，会重新检查手机画面；确认用户已处理问题不代表跳过账号、视频或页面核对。

成功的业务终点是**视频、封面和文案已核对，停在发布前编辑页**。结果为 `status: "succeeded"`、`result.effect: "video_prepared"`、`result.stage: "ready_before_publish"`、`result.published: false`。回调中的完成表示本次准备结束，不表示已发布；失败、取消、结果不明也会发出结束事件，应检查 `run.status` 和 `run.result`。

任务保存了最终编辑页截图时，可通过本机 HTTP 接口读取该次运行的 PNG 证据，供完成回执核验。接口使用相同 Bearer token，返回 `image/png` 二进制并禁止缓存；它读取已保存的截图，不会重新操作手机。

```sh
curl --fail-with-body "http://127.0.0.1:47380/v1/runs/$RUN_ID/evidence" \
  -H "Authorization: Bearer $AGENMOBI_TOKEN" \
  --output final-editor.png
```

### 回调投递与签名

回调 POST 保留 `{event, run}`，并增加 `eventId`、`seq`、`createdAt`。事件包括 `run.started`、`run.needs_input`、`run.waiting_approval` 和 `run.finished`。同一运行的 `seq` 单调递增，按顺序投递；HTTP 非 2xx、超时或连接失败会重试，桌面应用重启后补投。投递采用至少一次语义，接收端按 `eventId` 去重，并在可靠保存后返回 2xx。不要把回调接收成功当成任务业务成功。

无回调地址也会保存事件；通过 `list_workflow_run_events({runId, afterSeq: 0})` 或 `GET /v1/runs/{runId}/events?afterSeq=0` 可读事件和 `delivery.status`（`pending`、`delivered`、`skipped`），用于断线补读或核对投递状态。

可选地在启动 AgenMobi 的环境中设置 `AGENMOBI_CALLBACK_SIGNING_KEY`，接收端保存相同密钥。设置后请求携带：

- `x-agenmobi-event-id`：稳定事件编号；未配置签名时也会发送。
- `x-agenmobi-timestamp`：此次投递的 Unix 秒时间戳。
- `x-agenmobi-signature`：`v1=` 加 `HMAC-SHA256(key, timestamp + "." + rawBody)` 的十六进制结果。

接收端使用收到的**原始请求体**验签，以恒定时间比较签名，并检查时间戳窗口（例如前后五分钟）；每次重试重新生成时间戳，`eventId` 保持不变。密钥不写入事件或状态文件。未配置密钥时仍可使用既有本机回调。

`type_text` 和 `press_key` 不传 `snapshotId` 时，要求本会话已经通过 `get_screen` 或 `launch_app` 占用这台手机；传了就按截图规则校验。

## 错误

出错时工具返回 `isError: true`，文本是 JSON：

```json
{ "code": "SNAPSHOT_STALE", "message": "画面已变化，请重新读屏", "retryable": true, "hint": "截图已失效……重新 get_screen 后用新的 snapshotId 和新坐标。" }
```

| code | 含义 | Agent 应该 |
| --- | --- | --- |
| `APP_NOT_RUNNING` | 桌面应用没开 | 请用户打开 AgenMobi |
| `CONNECTION_LOST` | 与桌面应用的连接断开，占用已释放 | 重新 `list_devices`、`get_screen` |
| `DEVICE_NOT_FOUND` | `deviceId` 不存在 | 重新 `list_devices` |
| `DEVICE_OFFLINE` | 手机离线或连接变化 | 稍后确认在线后重新读屏 |
| `CONTROL_DENIED` | 用户已手动接管或会话已失效 | 停止并告知用户，不要自动重试 |
| `DEVICE_BUSY` | 正在手动操作，或被其他会话、群控或任务占用 | 稍后重试或换一台 |
| `SNAPSHOT_STALE` | 截图已失效或当前会话已失去设备占用 | 在同一会话重新 `get_screen` |
| `DEVICE_LOCKED` | 锁屏需要密码 | 请用户解锁后重新读屏 |
| `SCREEN_ASLEEP`、`SCREEN_STATE_UNAVAILABLE`、`SCREEN_UNAVAILABLE` | 屏幕或投屏暂不可用 | 稍后重新读屏 |
| `INVALID_ARGUMENT` | 参数或坐标无效 | 按消息修正 |
| `TIMEOUT`、`RESULT_UNKNOWN` | 结果未知 | 先读屏确认，避免重复操作 |

## 本地验证

```sh
npm run smoke:group      # 协调器：寻址、坐标换算、占用、失效规则
npm run m0:mcp:smoke     # Bridge：MCP 握手、工具列表、图片结果、错误格式
```
