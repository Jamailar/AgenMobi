#!/usr/bin/env node
import net from 'node:net';
import { parseEndpoint } from '../shared/rpc-endpoint.mjs';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { publishTools, tools, workflowTools } from '../shared/contracts.mjs';

const MAX_LINE = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const { version } = createRequire(import.meta.url)('../../package.json');

/** What an agent should do next for each error code. retryable means the same call can succeed after that step. */
export const errorHints = {
  APP_NOT_RUNNING: { retryable: true, hint: '请用户打开 AgenMobi 桌面应用后重试。' },
  CONNECTION_LOST: { retryable: true, hint: '与 AgenMobi 的连接中断，本会话占用已释放。重新 list_devices 和 get_screen。' },
  TIMEOUT: { retryable: true, hint: '操作结果未知。先 get_screen 确认画面再决定是否重试。' },
  INVALID_ARGUMENT: { retryable: false, hint: '修正参数后再调用。坐标必须落在最近一次 get_screen 返回的 width/height 内。' },
  DEVICE_NOT_FOUND: { retryable: false, hint: 'deviceId 不存在。调用 list_devices 取得正确的 deviceId。' },
  DEVICE_OFFLINE: { retryable: true, hint: '手机离线或连接已变化。稍后 list_devices 确认在线后重新 get_screen。' },
  CONTROL_DENIED: { retryable: false, hint: '用户已手动接管或当前会话已失效。请停止当前操作，不要自动重试。' },
  DEVICE_BUSY: { retryable: true, hint: '手机正在手动操作，或被其他 MCP 会话、群控或维护任务占用。稍后重试，或换一台 aiAvailable 为 true 的手机。' },
  SNAPSHOT_STALE: { retryable: true, hint: '截图或本会话的设备占用已失效。在同一 MCP 会话重新 get_screen，再使用新的 snapshotId 和坐标。' },
  DEVICE_LOCKED: { retryable: true, hint: '请用户在手机上解锁，然后重新 get_screen。' },
  SCREEN_ASLEEP: { retryable: true, hint: '屏幕正在唤醒，重新 get_screen。' },
  SCREEN_STATE_UNAVAILABLE: { retryable: true, hint: '暂时无法读取亮屏和锁屏状态，稍后重新 get_screen。' },
  SCREEN_UNAVAILABLE: { retryable: true, hint: '投屏或截图暂不可用，稍后重新 get_screen。' },
  RESULT_UNKNOWN: { retryable: true, hint: '操作可能已执行。先 get_screen 确认画面，避免重复操作。' },
  UNSUPPORTED: { retryable: false, hint: '这台设备不支持该操作（例如 iPhone 不能安装 APK）。换一种方式完成任务。' },
  NOT_FOUND: { retryable: false, hint: '指定的账号或记录不存在。用 list_accounts 或 list_devices 确认 ID。' },
  DUPLICATE: { retryable: false, hint: '同一设备上已存在相同平台和账号 ID 的记录。改用 save_account 传入对应 accountId 更新。' },
};

/** Hints for the workflow tools, whose errors mean something different from screen-level ones. */
const workflowHints = {
  INVALID_ARGUMENT: { retryable: false, hint: '修正参数后再调用：检查工作流变量是否填全，以及 deviceIds、accountIds 是否正确；没有默认设备时必须指定其中一个。' },
  NOT_FOUND: { retryable: false, hint: '用 list_workflows 查看工作流的 id 或名称，用 list_accounts 查看 accountId，用 list_workflow_runs 查看 runId。' },
  DEVICE_BUSY: { retryable: true, hint: '这台手机上已有 AI 任务。稍后重试，或换一台手机。' },
  DEVICE_OFFLINE: { retryable: true, hint: '手机离线。用 list_devices 确认在线后重试。' },
  CONTROL_DENIED: { retryable: false, hint: '这个工作流不允许外部批准。请让用户在 AgenMobi「工作流 → 记录」里批准，或只回答问题、拒绝。' },
  CREDENTIAL_MISSING: { retryable: false, hint: '用户还没有设置 AI 模型的密钥，请让用户在 AgenMobi「设置 → AI 模型」里设置。' },
  PROVIDER_NOT_FOUND: { retryable: false, hint: '用户还没有设置 AI 模型，请让用户在 AgenMobi「设置 → AI 模型」里设置。' },
  MODEL_NOT_FOUND: { retryable: false, hint: '用户还没有选择 AI 模型，请让用户在 AgenMobi「设置 → AI 模型」里设置。' },
  INTERACTION_STALE: { retryable: false, hint: '这张交互卡已失效。重新 get_workflow_run，使用当前 confirmation.id 和 revision 回应。' },
  REPLY_CONFLICT: { retryable: false, hint: '这个 replyId 已用于另一条回应。先 get_workflow_run 确认原回应结果；只有新的回应才生成新的 replyId。' },
};

const instructions = [
  '目标级任务优先交给 AgenMobi A2A Agent：先读取 MCP Resource agenmobi://agent-card（实时 Agent Card，application/json），匹配卡中已声明的 skill，再按卡中地址直接通过 A2A SendMessage 委派。只支持卡中声明的能力，不要推断能处理所有任务。',
  '同机默认 Agent Card 地址为 http://127.0.0.1:47380/.well-known/agent-card.json；实际服务地址、协议和能力以实时资源卡为准。客户端不支持 MCP Resource 时可读取此 HTTP 地址。A2A 不适用时，再用 list_workflows / run_workflow 执行已有工作流；只有需要精细操作时，才使用以下直接控制工具。',
  'AgenMobi 让你操作电脑上连接的安卓真机，也可在 Mac 上控制 USB 接入的 iPhone（iOS 27 及以上）。',
  '1. 先调用 list_devices。按名称、型号、设备说明或 serial 选定一台手机，有指定平台账号或运营分工时，用 list_accounts / get_account / get_device_context 查看各手机与账号的定位、内容方向和规范要求，并可用 save_account、delete_account、update_device_context 维护这些记录。之后所有操作都传目标手机的 deviceId；deviceId 是稳定的硬件身份，不要按列表顺序猜测。多个 Agent 共用同一台手机时，可先调用 acquire_device 排队获取独占权，完成后调用 release_device 释放；只有 aiAvailable 为 true 的手机可以立即操作。',
  '2. 调用 get_screen 读屏。tap、swipe、long_press 的坐标以返回图片的像素为准（width × height，左上角为原点），不是手机原始分辨率，AgenMobi 会自动换算。',
  '3. 每个 snapshotId 只能用于一次 tap、swipe、long_press、type_text 或 press_key，并在 60 秒后过期。待用截图的设备占用持续至 expiresAt。操作后重新 get_screen 确认结果。',
  '4. type_text 和 press_key 不依赖坐标，可省略 snapshotId 连续调用，例如 tap 输入框 → type_text → press_key ENTER。',
  '5. Android 发布素材用 send_media 将本机图片或 MP4 送入独立相册。轮询 get_job 确认 succeeded，按返回的 albumName 和 filename 选素材。发帖前核对当前账号和内容，传输完成不代表已发布。',
  '6. 错误以 JSON 返回 code、message、retryable 和 hint，按 hint 处理。CONTROL_DENIED 表示用户已手动接管或会话已失效，请停止并告知用户。',
].join('\n');

async function getEndpoint() {
  if (process.env.AGENMOBI_SOCKET) return { path: process.env.AGENMOBI_SOCKET };
  try {
    return parseEndpoint(await readFile(process.env.AGENMOBI_RENDEZVOUS, 'utf8'));
  } catch {
    throw new CoordinatorError('APP_NOT_RUNNING', 'AgenMobi is unavailable');
  }
}

class CoordinatorError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class CoordinatorConnection {
  socket = null;
  connecting = null;
  pending = new Map();
  nextId = 1;
  buffer = '';

  async connect() {
    if (this.socket && !this.socket.destroyed) return this.socket;
    if (this.connecting) return this.connecting;
    this.connecting = getEndpoint().then(({ path, ticket }) => new Promise((resolve, reject) => {
      const socket = net.createConnection(path);
      let settled = false;
      socket.setEncoding('utf8');
      socket.on('connect', () => {
        settled = true;
        if (ticket) socket.write(ticket + '\n');
        this.socket = socket;
        this.buffer = '';
        resolve(socket);
      });
      socket.on('data', chunk => this.onData(chunk));
      socket.on('error', error => {
        if (!settled) {
          settled = true;
          reject(new CoordinatorError('APP_NOT_RUNNING', `AgenMobi is unavailable: ${error.code || error.message}`));
        }
        this.disconnect(socket, 'CONNECTION_LOST', error.message);
      });
      socket.on('close', () => this.disconnect(socket, 'CONNECTION_LOST', 'AgenMobi connection closed'));
    })).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  disconnect(socket, code, message) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.buffer = '';
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new CoordinatorError(code, message));
    }
    this.pending.clear();
  }

  onData(chunk) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_LINE) {
      this.socket?.destroy(new Error('Coordinator response exceeds size limit'));
      return;
    }
    let end;
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let response;
      try { response = JSON.parse(line); } catch {
        this.socket?.destroy(new Error('Invalid coordinator response'));
        return;
      }
      const entry = this.pending.get(response.id);
      if (!entry) continue;
      this.pending.delete(response.id);
      clearTimeout(entry.timer);
      if (response.error) entry.reject(new CoordinatorError(response.error.code || 'COORDINATOR_ERROR', response.error.message || 'Coordinator error'));
      else if (Object.hasOwn(response, 'result')) entry.resolve(response.result);
      else entry.reject(new CoordinatorError('INVALID_RESPONSE', 'Coordinator response has no result'));
    }
  }

  async request(method, params) {
    const socket = await this.connect();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CoordinatorError('TIMEOUT', `${method} timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(JSON.stringify({ id, method, params }) + '\n', error => {
        if (error && this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new CoordinatorError('CONNECTION_LOST', error.message));
        }
      });
    });
  }
}

const allTools = { ...tools, ...workflowTools, ...publishTools };

export function serveAgenMobi(names = Object.keys(allTools)) {
  const coordinator = new CoordinatorConnection();
  const mobileInstructions = names.includes('list_accounts') ? instructions : instructions.replace('有指定平台账号时，用 list_accounts 找到账号绑定的手机。', '');
  const publishInstructions = names.includes('submit_publish_task')
    ? '\n将文案、图片和要求交给内置 Agent 可用 submit_publish_task（仅 Android）。提交前请勿占用该手机，之后用 get_publish_task 查询。' : '';
  const workflowInstructions = names.includes('run_workflow')
    ? '\nA2A 不适用且用户保存了固定流程时，用 list_workflows 找到工作流，再用 run_workflow 定向交给手机上的内置 AI 执行：用 deviceIds 指定手机，或用 accountIds（list_accounts）指定账号，都不填时用工作流的默认设备；可附带本次输入、变量、本机文件和链接。之后用 get_workflow_run 查询；AI 提问或等待批准时用 respond_workflow_run 回应，携带当前 interactionId、revision 和固定 replyId 以便安全重试。按提示完成手机上的处理后用 resume_workflow_run 继续原运行。运行期间请勿再直接操作同一台手机。' : '';
  const iconBase64 = readFileSync(new URL('../../assets/icon/icon-512.png', import.meta.url), 'base64');
  const server = new McpServer({
    name: 'agenmobi',
    title: 'AgenMobi',
    version,
    icons: [{ src: `data:image/png;base64,${iconBase64}`, mimeType: 'image/png', sizes: ['512x512'] }],
  }, { instructions: mobileInstructions + workflowInstructions + publishInstructions });
  server.registerResource('agenmobi-agent-card', 'agenmobi://agent-card', {
    title: 'AgenMobi A2A Agent Card',
    description: '运行中的 AgenMobi A2A Agent 实时能力与服务地址。目标级任务先匹配已声明的 skill，再直接通过 A2A SendMessage 委派。',
    mimeType: 'application/json',
  }, async uri => {
    try {
      const card = await coordinator.request('get_a2a_agent_card', {});
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(card) }] };
    } catch (error) {
      const code = error instanceof CoordinatorError ? error.code : 'INTERNAL_ERROR';
      throw new ProtocolError(-32603, error.message, { code });
    }
  });
  for (const name of names) {
    const tool = allTools[name];
    server.registerTool(name, {
      description: tool.description, inputSchema: tool.params,
      annotations: { readOnlyHint: Boolean(tool.read), destructiveHint: Boolean(tool.destructive), openWorldHint: name === 'submit_publish_task' || name === 'run_workflow' },
    }, async params => {
      try {
        const result = await coordinator.request(name, params);
        if (name === 'get_screen') {
          const { pngBase64, ...info } = result;
          if (typeof pngBase64 !== 'string' || !info.snapshotId ||
              !Number.isInteger(info.width) || !Number.isInteger(info.height)) {
            throw new CoordinatorError('INVALID_RESPONSE', '无效的截图响应');
          }
          return { content: [
            { type: 'text', text: JSON.stringify(info) },
            { type: 'image', data: pngBase64, mimeType: 'image/png' },
          ] };
        }
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const code = error instanceof CoordinatorError ? error.code : 'INTERNAL_ERROR';
        if (code === 'INTERNAL_ERROR') console.error(error);
        const advice = (Object.hasOwn(workflowTools, name) ? workflowHints[code] : undefined) ?? errorHints[code]
          ?? { retryable: false, hint: '未预期的错误，请先 get_screen 确认画面。' };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message: error.message, ...advice }) }] };
      }
    });
  }
  serveStdio(() => server, { onerror: error => console.error(error) });
}
