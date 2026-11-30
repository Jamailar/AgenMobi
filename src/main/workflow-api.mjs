import http from 'node:http';
import { once } from 'node:events';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { accountSaveFields, deviceContextFields, id as idSchema, tools as mcpTools, workflowRunFields, workflowTools } from '../shared/contracts.mjs';

export const WORKFLOW_API_PORT = 47380;
const MAX_BODY = 256 * 1024;
/** Run requests may carry files inline as base64. */
const MAX_RUN_BODY = 60 * 1024 * 1024;

export const hashToken = token => createHash('sha256').update(String(token)).digest('hex');
export const newToken = () => `am_${randomBytes(24).toString('base64url')}`;

/** Optional named A2A callers share one endpoint and have separate task histories. */
export function parseA2aClients(json) {
  if (!json?.trim()) return [];
  let entries;
  try {
    const value = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    entries = Object.entries(value);
    if (entries.some(([name, hash]) => !/^[a-zA-Z0-9_-]{1,80}$/.test(name) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) throw new Error();
    if (new Set(entries.map(([, hash]) => hash)).size !== entries.length) throw new Error();
  } catch { throw new Error('AGENMOBI_A2A_CLIENTS_JSON 需要不同的调用方名称与对应的 SHA-256 token 哈希'); }
  return entries.map(([name, hash]) => ({ principal: `client:${name}`, hash }));
}

const attachment = z.object({ name: z.string().trim().min(1).max(200), base64: z.string().min(1).regex(/^[A-Za-z0-9+/=\s]+$/) }).strict();
const runBody = z.object({ ...(({ workflow, ...rest }) => rest)(workflowRunFields),
  attachments: z.array(attachment).max(20).optional().describe('直接上传的文件，base64 编码，合计不超过约 45 MB') }).strict();
const respondBody = workflowTools.respond_workflow_run.params;
const deviceContextBody = z.object(deviceContextFields).strict()
  .refine(value => value.note !== undefined || value.context !== undefined, '请至少提供 note 或 context');
const accountCreateBody = z.object(accountSaveFields).strict()
  .refine(value => Boolean(value.platform) && Boolean(value.handle), '新建账号时必须提供 platform 和 handle');
const accountPatchBody = z.object(accountSaveFields).strict()
  .refine(value => Object.keys(value).length > 0, '请至少提供一个需要修改的字段');
const issues = error => error.issues.map(issue => `${issue.path.join('.') || '请求'}：${issue.message}`).join('；');
const statusFor = { INVALID_ARGUMENT: 400, INVALID_URL: 400, NOT_FOUND: 404, DEVICE_NOT_FOUND: 404, DEVICE_BUSY: 409, DUPLICATE: 409, CONTROL_DENIED: 403,
  DEVICE_OFFLINE: 409, MODEL_NOT_CONFIGURED: 409, APP_CLOSING: 503, INTERACTION_STALE: 409, REPLY_CONFLICT: 409 };

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function readJson(request, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new HttpError(413, 'TOO_LARGE', `请求体最多 ${Math.round(limit / 1024 / 1024) || 0.25} MB；大文件请传本机路径`)); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!size) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'INVALID_JSON', '请求体不是有效的 JSON')); }
    });
    request.on('error', reject);
  });
}

/**
 * A small local HTTP API so scripts and automation tools can trigger workflows:
 *   GET  /v1/workflows                 list workflows
 *   GET  /v1/devices                   list devices
 *   POST /v1/workflows/{id|name}/runs  start a run (JSON body, see workflowRunFields)
 *   GET  /v1/runs?workflow=&deviceId=  recent runs
 *   GET  /v1/runs/{runId}              status and result
 *   POST /v1/runs/{runId}/respond      answer a question or approve/reject ({ answer } | { approved })
 *   POST /v1/runs/{runId}/resume       continue after completing the requested action on the phone
 *   GET  /v1/runs/{runId}/events       durable notifications, optionally ?afterSeq=...
 *   GET  /v1/runs/{runId}/evidence     saved final-page PNG evidence
 *   POST /v1/runs/{runId}/cancel       stop a run
 * The public A2A discovery card contains no device or account data. Operations require a bearer token.
 */
export function createWorkflowApi({ tokenHash, handlers, createAgent, a2aClients = [], port = WORKFLOW_API_PORT, host = '127.0.0.1' }) {
  let server;
  let agent;
  const urlFor = value => `http://${host}:${value}`;

  function principalFor(request, a2a) {
    const primary = tokenHash();
    const header = request.headers.authorization ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) return;
    const given = Buffer.from(hashToken(match[1]), 'hex');
    function matches(hex) {
      const wanted = Buffer.from(hex || '', 'hex');
      return given.length === wanted.length && timingSafeEqual(given, wanted);
    }
    if (matches(primary)) return 'local-bearer';
    if (a2a) return a2aClients.find(client => matches(client.hash))?.principal;
  }

  async function route(request, signal) {
    // Guard against DNS rebinding: only answer requests addressed to this machine.
    const hostHeader = String(request.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHeader)) throw new HttpError(403, 'FORBIDDEN', '只接受本机请求');
    const url = new URL(request.url, 'http://localhost');
    const evidenceTask = request.method === 'GET' && agent ? /^\/a2a\/tasks\/([a-f0-9-]{36})\/evidence\.png$/i.exec(url.pathname)?.[1] : undefined;
    const a2a = evidenceTask || agent?.ownsPath(url.pathname);
    if (a2a && request.method === 'GET' && url.pathname === '/.well-known/agent-card.json') return [200, agent.card];
    const principal = principalFor(request, a2a);
    if (!principal) throw new HttpError(401, 'UNAUTHORIZED', '缺少或无效的 token，请在 AgenMobi「设置 → 外部客户端」里生成');
    if (evidenceTask) {
      const evidence = await agent.readEvidence(evidenceTask, principal);
      return [200, evidence.data, evidence.mediaType];
    }
    if (a2a && request.method === 'POST' && url.pathname === '/a2a') {
      const mediaType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
      if (mediaType && mediaType !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'JSON-RPC 请求需要 application/json');
      let body;
      try { body = await readJson(request, MAX_RUN_BODY); }
      catch (error) {
        if (error.code === 'INVALID_JSON') return [400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }];
        throw error;
      }
      return [200, await agent.handle(body, request.headers, signal, principal)];
    }
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const method = request.method;
    if (parts[0] !== 'v1') throw new HttpError(404, 'NOT_FOUND', '没有这个接口');
    if (method === 'GET' && parts.length === 2 && parts[1] === 'workflows') return [200, await handlers.listWorkflows()];
    if (method === 'GET' && parts.length === 2 && parts[1] === 'platforms') return [200, { platforms: await handlers.listPlatforms() }];
    if (method === 'GET' && parts.length === 2 && parts[1] === 'devices') return [200, await handlers.listDevices()];
    if (parts[1] === 'devices' && parts.length === 4 && parts[3] === 'context') {
      if (!idSchema.safeParse(parts[2]).success) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
      if (method === 'GET') return [200, await handlers.getDeviceContext(parts[2])];
      if (method === 'PATCH') {
        const parsed = deviceContextBody.safeParse(await readJson(request));
        if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
        return [200, await handlers.updateDeviceContext({ deviceId: parts[2], ...parsed.data })];
      }
    }
    if (parts[1] === 'accounts') {
      if (method === 'GET' && parts.length === 2) {
        const includeParam = url.searchParams.get('includeContext');
        const parsed = mcpTools.list_accounts.params.safeParse({
          ...(url.searchParams.get('platform') ? { platform: url.searchParams.get('platform') } : {}),
          ...(url.searchParams.get('deviceId') ? { deviceId: url.searchParams.get('deviceId') } : {}),
          ...(url.searchParams.get('query') ? { query: url.searchParams.get('query') } : {}),
          ...(includeParam === 'true' || includeParam === '1' ? { includeContext: true } : {}),
        });
        if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
        return [200, { accounts: await handlers.listAccounts(parsed.data) }];
      }
      if (method === 'POST' && parts.length === 2) {
        const parsed = accountCreateBody.safeParse(await readJson(request));
        if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
        return [201, await handlers.createAccount(parsed.data)];
      }
      if (parts.length === 3) {
        if (!idSchema.safeParse(parts[2]).success) throw new HttpError(404, 'NOT_FOUND', '账号不存在');
        if (method === 'GET') return [200, await handlers.getAccount(parts[2])];
        if (method === 'PATCH') {
          const parsed = accountPatchBody.safeParse(await readJson(request));
          if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
          return [200, await handlers.updateAccount(parts[2], parsed.data)];
        }
        if (method === 'DELETE') return [200, await handlers.deleteAccount(parts[2])];
      }
    }
    if (method === 'POST' && parts.length === 4 && parts[1] === 'workflows' && parts[3] === 'runs') {
      const parsed = runBody.safeParse(await readJson(request, MAX_RUN_BODY));
      if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
      return [202, await handlers.run({ workflow: parts[2], ...parsed.data })];
    }
    if (method === 'GET' && parts.length === 2 && parts[1] === 'runs') {
      const limit = Number(url.searchParams.get('limit') || 20);
      const parsed = workflowTools.list_workflow_runs.params.safeParse({
        ...(url.searchParams.get('workflow') ? { workflow: url.searchParams.get('workflow') } : {}),
        ...(url.searchParams.get('deviceId') ? { deviceId: url.searchParams.get('deviceId') } : {}), limit });
      if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
      return [200, await handlers.listRuns(parsed.data)];
    }
    if (parts[1] === 'runs' && parts.length >= 3) {
      if (!z.uuid().safeParse(parts[2]).success) throw new HttpError(404, 'NOT_FOUND', '找不到这次运行');
      if (method === 'GET' && parts.length === 3) return [200, await handlers.get(parts[2])];
      if (method === 'GET' && parts.length === 4 && parts[3] === 'evidence') {
        const evidence = await handlers.evidence(parts[2]);
        if (!Buffer.isBuffer(evidence?.data) || evidence.mediaType !== 'image/png') {
          throw new HttpError(500, 'INVALID_EVIDENCE', '无法读取运行截图');
        }
        return [200, evidence.data, evidence.mediaType];
      }
      if (method === 'POST' && parts.length === 4 && parts[3] === 'respond') {
        const parsed = respondBody.safeParse({ ...await readJson(request), runId: parts[2] });
        if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
        return [200, await handlers.respond(parsed.data)];
      }
      if (method === 'POST' && parts.length === 4 && parts[3] === 'resume') {
        const body = await readJson(request);
        if (!z.object({}).strict().safeParse(body).success) throw new HttpError(400, 'INVALID_ARGUMENT', '恢复运行不需要额外参数');
        return [200, await handlers.resume(parts[2])];
      }
      if (method === 'GET' && parts.length === 4 && parts[3] === 'events') {
        const parsed = workflowTools.list_workflow_run_events.params.safeParse({ runId: parts[2],
          ...(url.searchParams.has('afterSeq') ? { afterSeq: Number(url.searchParams.get('afterSeq')) } : {}) });
        if (!parsed.success) throw new HttpError(400, 'INVALID_ARGUMENT', issues(parsed.error));
        return [200, await handlers.events(parts[2], parsed.data.afterSeq)];
      }
      if (method === 'POST' && parts.length === 4 && parts[3] === 'cancel') return [200, await handlers.cancel(parts[2])];
    }
    throw new HttpError(404, 'NOT_FOUND', '没有这个接口');
  }

  async function listener(request, response) {
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    try {
      const [status, body, mediaType] = await route(request, controller.signal);
      if (controller.signal.aborted) return;
      if (body?.[Symbol.asyncIterator]) {
        response.writeHead(status, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        response.flushHeaders();
        for await (const event of body) {
          if (controller.signal.aborted) break;
          if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) await once(response, 'drain', { signal: controller.signal });
        }
        response.end();
        return;
      }
      response.writeHead(status, { 'content-type': mediaType ?? 'application/json; charset=utf-8', 'cache-control': 'no-store',
        ...(mediaType ? { 'content-length': body.length, 'x-content-type-options': 'nosniff' } : {}) });
      response.end(mediaType ? body : JSON.stringify(body ?? { ok: true }));
    } catch (error) {
      if (controller.signal.aborted || response.destroyed) return;
      if (response.headersSent) { response.end(); return; }
      const status = error instanceof HttpError ? error.status : statusFor[error?.code] ?? 500;
      if (status === 500 && !error?.code) console.error('Workflow API error:', error?.name);
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        ...(status === 401 ? { 'www-authenticate': 'Bearer realm="AgenMobi"' } : {}) });
      response.end(JSON.stringify({ error: { code: error?.code || 'INTERNAL_ERROR', message: error?.message || '内部错误' } }));
    }
  }

  async function start() {
    if (server) return;
    const next = http.createServer(listener);
    next.requestTimeout = 120_000;
    await new Promise((resolve, reject) => {
      next.once('error', reject);
      next.listen(port, host, () => { next.off('error', reject); resolve(); });
    });
    server = next;
    agent = createAgent?.({ handlers, baseUrl: urlFor(server.address().port) });
  }

  async function stop() {
    const current = server;
    server = undefined;
    if (!current) return;
    current.closeAllConnections?.();
    await new Promise(resolve => current.close(() => resolve()));
  }

  return { start, stop, running: () => Boolean(server), getAgentCard: () => server ? agent?.card : undefined,
    get url() { return urlFor(server?.address()?.port ?? port); } };
}
