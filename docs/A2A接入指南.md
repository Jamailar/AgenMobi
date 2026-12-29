# A2A 1.0 与本地 HTTP API 接入指南

本文介绍桌面端的工作流接口。连接远程手机请使用 [MCP 远程授权](MCP.md#远程-mcp)。本地 HTTP 接口和远程 MCP 使用不同的端口和凭据。

AgenMobi 在桌面端内置了本地 HTTP 服务，同时支持 **A2A 1.0（Agent2Agent）协议** 与 **REST 风格工作流 API**。外部 AI Agent 或自动化脚本可通过这两套接口发现设备与技能、远程派发任务、接收回调事件以及读取发布前核验截图。

> 如果需要低层级的单机读屏、点击与直接操控工具，请使用 [MCP 接入说明](MCP.md)。

---

## 1. 开启本地 HTTP 服务与鉴权

1. 在桌面端左下角打开 **设置 → MCP → 本地 → 其他接入方式**。
2. 开启 **本地 HTTP 接口** 并生成 Bearer Token（默认仅监听 `127.0.0.1:47380`，Token 在本地仅保存哈希）。
3. 复制界面显示的 Agent Card 地址或接口地址交给外部客户端使用。

### 多调用方独立凭据（可选）

当多个外部调度方需要各自独立的任务空间时，可在启动 AgenMobi 前设置环境变量 `AGENMOBI_A2A_CLIENTS_JSON`，为不同调用方名称绑定各自的 64 位小写 SHA-256 Token 哈希：

```sh
export AGENMOBI_A2A_CLIENTS_JSON='{"client-a":"<64位小写SHA-256哈希>","client-b":"<另一枚token哈希>"}'
```

- 每个调用方在请求头中使用自己的原始随机 Token：`Authorization: Bearer <token>`。
- 命名凭据仅授权访问 A2A 任务及该身份下的核验截图；更换同一名称的哈希后仍可继续处理名下历史任务。

---

## 2. 本地 HTTP 工作流接口

除 A2A 协议外，本地 HTTP 服务还直接暴露了一组工作流与设备查询端点（均需携带 `Authorization: Bearer <token>`）：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/workflows` | 列出已保存的工作流及其变量、步骤和默认设备 |
| `GET /v1/platforms` | 列出内置与自定义平台 ID 及名称 |
| `GET /v1/devices` | 列出当前已登记设备、在线状态、设备说明摘要、`accounts` 与排队状态 |
| `GET /v1/devices/{deviceId}/context` | 读取单台手机的完整上下文（`note`、Markdown `context`、SIM 卡及绑定账号完整规划） |
| `PATCH /v1/devices/{deviceId}/context` | 局部更新单台手机的 `note` / `context` |
| `GET /v1/accounts?platform=&deviceId=&query=&includeContext=` | 检索平台账号列表（支持关键词匹配及 `includeContext=true`） |
| `POST /v1/accounts` | 新建平台账号与运营档案 |
| `GET /v1/accounts/{accountId}` | 读取单个账号的完整档案与运营文档 `context` |
| `PATCH /v1/accounts/{accountId}` | 局部更新账号信息或运营规划文档 |
| `DELETE /v1/accounts/{accountId}` | 删除一条账号记录 |
| `POST /v1/workflows/{workflow}/runs` | 按工作流 ID 或名称触发运行（同一手机多个任务自动按设备排队） |
| `GET /v1/runs?workflow=&deviceId=&limit=` | 查询最近的工作流运行记录 |
| `GET /v1/runs/{runId}` | 获取单次运行的状态、执行计划、步骤与结果 |
| `POST /v1/runs/{runId}/respond` | 回答 `ask_user` 提问或批准/拒绝执行计划 |
| `POST /v1/runs/{runId}/resume` | 在手机端处理完前置动作后恢复运行并重新核对画面 |
| `POST /v1/runs/{runId}/cancel` | 停止运行中的任务 |
| `GET /v1/runs/{runId}/events?afterSeq=0` | 增量读取持久事件流与回调投递状态 |
| `GET /v1/runs/{runId}/evidence` | 读取该次运行保存的核验 PNG 截图（禁止缓存） |

### 触发工作流示例

```sh
curl -X POST http://127.0.0.1:47380/v1/workflows/发小红书图文/runs \
  -H "Authorization: Bearer $AGENMOBI_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "deviceIds": ["<deviceId>"],
    "message": "请按要求整理并准备图文内容",
    "variables": { "账号": "主账号" },
    "files": ["/path/to/cover.jpg"],
    "urls": ["https://example.com/post"],
    "requestId": "41345938-048d-45f3-9b02-6bfc04431101"
  }'
```

运行请求支持的可选字段：
- `deviceIds` / `accountIds`：定向指定目标手机或绑定的账号（均不填时回退到工作流「默认设备」）。
- `files`：桌面应用所在 Mac 上的绝对路径；大视频建议传本机路径或局域网链接。
- `attachments`：`[{"name": "...", "base64": "..."}]` 内联上传文件（单次请求内联文件合计建议控制在 45 MiB 以内）。
- `urls`：需要内置 AI 阅读的网页链接列表。
- `callbackUrl`：在 `run.started`、`run.needs_input`、`run.waiting_approval` 与 `run.finished` 时接收 `POST` 回调；若配置了 `AGENMOBI_CALLBACK_SIGNING_KEY`，请求头会附带 HMAC-SHA256 签名（详见 [MCP 接入说明](MCP.md#回调投递与签名)）。
- `requestId`：UUID 幂等键，重试同一请求不会重复触发执行。

---

## 3. A2A 1.0 协议接入

### 3.1 发现 Agent Card

- HTTP：`GET http://127.0.0.1:47380/.well-known/agent-card.json`（公开只读，不包含任何 Token）
- MCP 资源：`agenmobi://agent-card`

Agent Card 声明了服务端协议版本、JSON-RPC 入口 `POST http://127.0.0.1:47380/a2a`、Bearer 鉴权要求以及内置技能列表：

| 技能 ID | 用途 | 核心输入 |
| --- | --- | --- |
| `agent_chat` | 单台设备通用 AI 对话与材料处理 | `deviceId`、可选 `accountId`、自然语言指令及附件/链接 |
| `xhs_prepare_video` | 小红书视频准备（核对账号、选片、封面与文案，停在发布前） | `deviceId`、`accountId`、`xhsAccountId`、MP4 视频（raw 或 url） |
| `xhs_publish_video` | 小红书视频发布并核验结果 | `publicationId`、`deviceId`、`accountId`、`xhsAccountId`、`title`、`body`、MP4 视频 |
| `xhs_publish_images` | 小红书图文发布并核验结果 | `publicationId`、`deviceId`、`accountId`、`xhsAccountId`、`title`、`body`、1–9 张图片 |

> **执行原则**：AgenMobi 作为指令执行器严格按派单内容执行，不擅自篡改文案或猜测未提供的选项；`declaration` / `contentSource` 与 `cover` 均属于可选字段，指定时照做，未指定时保持目标 App 默认状态。

### 3.2 附件与链接传递规范

所有 A2A 技能均支持三种素材 Part（单条消息最多 20 个附件或链接）：
- `raw` Part：内联字节流，需提供 `filename` 与 `mediaType`，单条消息内联总量上限 45 MiB。
- `url` Part（HTTP/HTTPS）：支持公网、局域网与 `localhost` 链接；发布与视频准备任务单次拉取总计上限 200 MiB。
- `url` Part（`file://`）：桌面端 Mac 本地文件路径，例如 `file:///path/to/clip.mp4`。

### 3.3 交互续答与证据读取

- **澄清与人工接管**：信息不足或需用户补充时，任务进入 `TASK_STATE_INPUT_REQUIRED`。续答需复用同一 `taskId` 与 `contextId`，使用新的 `messageId`，并携带澄清卡中的 `interactionId`、`revision` 与幂等 `replyId`。
- **HTTP Push 回调**：默认仅允许本机回环回调 `http://127.0.0.1:47381` 等默认白名单地址；若使用自定义回调端口或跨主机地址，需在启动 AgenMobi 前设置白名单：
  ```sh
  export AGENMOBI_A2A_PUSH_ALLOWED_ORIGINS='http://127.0.0.1:48385'
  ```
- **核验截图**：完成结果中的截图引用可通过 `GET /a2a/tasks/{taskId}/evidence.png` 读取（需携带同一调用方的 Bearer Token）。

---

## 4. 独立 A2A 命令行客户端 (`scripts/a2a-video-agent.mjs`)

仓库内置了一个基于 `@a2a-js/sdk` 1.3.0 的独立外部 Agent 客户端，用于通过外部大模型自动完成「发现卡片 → 派发视频任务 → 处理澄清卡 → 汇总证据」闭环，并输出防篡改 SHA-256 哈希链审计日志。

### 4.1 模型环境变量配置

```sh
# 方式一：使用 OpenAI / Anthropic / Gemini 或兼容网关直连
export A2A_AGENT_MODEL_API=responses   # 支持 responses / chat / anthropic / gemini
export A2A_AGENT_MODEL='你的模型 ID'
# 在安全环境中设置 A2A_AGENT_API_KEY（或对应平台标准 Key 环境变量）
# 如使用自建兼容网关，可额外设置 A2A_AGENT_BASE_URL

# 方式二：使用本机已登录的 Codex CLI
export A2A_AGENT_MODEL_API=codex

# 运行纯模型连通性预检（不请求 AgenMobi 或手机）
node scripts/a2a-video-agent.mjs --model-smoke
```

### 4.2 准备任务说明文件 (`brief.json`)

将以下模板中的占位值替换为实际设备 ID、账号 ID、素材路径与背景说明：

```json
{
  "objective": "请让设备代理把这段视频准备到指定小红书账号的编辑页，完成后报告结果。",
  "privateBackground": "设备 ID：<实际 deviceId>；账号 ID：<实际 accountId>。此处填写视频主题与文案方向。",
  "conditions": [
    "只准备到编辑页，禁止点击发布。",
    "初次只提交视频、设备和账号；若对方询问主题再根据上述背景补充。"
  ],
  "attachments": [
    {
      "id": "source-video",
      "path": "/path/to/actual-video.mp4",
      "mediaType": "video/mp4",
      "description": "视频内容的准确说明"
    }
  ]
}
```

### 4.3 运行、恢复与审计校验

运行客户端前，请先确保 AgenMobi 已启动并开启本地 HTTP 接口，再通过环境变量传入 Token（勿将 Token 写入命令行参数或 `brief.json`）：

```sh
export AGENMOBI_A2A_TOKEN='你的本地 Bearer Token'

# 启动完整派单流程（默认使用 HTTP Push 回调，监听 127.0.0.1:47381）
node scripts/a2a-video-agent.mjs \
  --url http://127.0.0.1:47380 \
  --brief /path/to/brief.json \
  --transcript /path/to/run.jsonl

# 如遇超时或中断，可凭 taskId 使用新的审计文件恢复跟踪
node scripts/a2a-video-agent.mjs \
  --url http://127.0.0.1:47380 \
  --brief /path/to/brief.json \
  --task-id '<实际 taskId>' \
  --transcript /path/to/resumed-run.jsonl

# 校验审计日志哈希链完整性
node scripts/a2a-video-agent.mjs --verify /path/to/run.jsonl
```

**常用选项与退出码**：
- `--transport push|sse`：默认 `push`；可选 `sse` 流式订阅。
- `--callback-host` / `--callback-port` / `--callback-url`：自定义回调监听地址与端口（需匹配服务端 `AGENMOBI_A2A_PUSH_ALLOWED_ORIGINS`）。
- `--max-attachment-mb`：客户端读取附件上限（默认 32 MiB）。
- `--timeout-seconds`（默认 1800）/ `--max-turns`（默认 12）。
- 退出码：`0` 表示远端任务 `completed`；`2` 表示需用户补充信息或任务以失败终态结束；`1` 表示传输、模型、参数或超时异常。

相关源码与单元测试：
- 单元测试：`node --test test/a2a-video-agent.test.mjs`
- 官方参考：[A2A 协议规范](https://a2a-protocol.org/v1.0.1/specification/) · [A2A JavaScript SDK](https://github.com/a2aproject/a2a-js)
