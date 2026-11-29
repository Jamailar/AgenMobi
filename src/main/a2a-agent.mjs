import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { extname } from 'node:path';
import { z } from 'zod';
import { AgentCard, Message, Task, TaskState, Role } from '@a2a-js/sdk';
import { JsonRpcTransportHandler, ServerCallContext, validateVersion } from '@a2a-js/sdk/server';
import { RequestMalformedError, TaskNotFoundError, TaskNotCancelableError, UnsupportedOperationError,
  PushNotificationNotSupportedError, ExtendedAgentCardNotConfiguredError, A2AError } from '@a2a-js/sdk/errors';
import { structuredVideoTaskAnswer, videoTaskDeclarationFields } from '../shared/contracts.mjs';
import { videoTaskFields } from './video-task.mjs';

export const A2A_RPC_PATH = '/a2a';
export const A2A_CARD_PATH = '/.well-known/agent-card.json';
const terminal = new Set([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED, TaskState.TASK_STATE_REJECTED]);
const interrupted = new Set([TaskState.TASK_STATE_INPUT_REQUIRED, TaskState.TASK_STATE_AUTH_REQUIRED]);
const bad = message => new RequestMalformedError({ message });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const dataPart = data => ({ data, mediaType: 'application/json' });
const prepareSkill = 'xhs_prepare_video';
const publishSkill = 'xhs_publish_video';
const publishImagesSkill = 'xhs_publish_images';
const chatSkill = 'agent_chat';
const isPublication = operation => operation === publishSkill || operation === publishImagesSkill;
const MAX_ATTACHMENTS = 20;
const MAX_INLINE_BYTES = 45 * 1024 * 1024;
const MAX_LINKED_BYTES = 200 * 1024 * 1024;
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const targetFields = { deviceId: z.string().min(1).max(200), accountId: z.string().min(1).max(200) };
// Only fields the phone cannot do without are required. Declaration, source and cover are optional instructions.
const publicationFields = { ...targetFields, xhsAccountId: z.string().regex(/^[A-Za-z0-9_.-]{3,40}$/u),
  workflowId: z.string().trim().min(1).max(200).optional(), publicationId: z.string().trim().min(1).max(200),
  title: z.string().refine(value => value.trim() && [...value].length <= 20, '标题需为 1–20 字'),
  body: z.string().max(4096).refine(value => Boolean(value.trim()), '正文不能为空'),
  ...videoTaskDeclarationFields };
const startInput = z.discriminatedUnion('skillId', [
  z.object({ skillId: z.literal(prepareSkill), ...targetFields,
    topic: z.string().trim().min(1).max(4000).optional(), ...videoTaskDeclarationFields }).strict(),
  z.object({ skillId: z.literal(publishSkill), ...publicationFields }).strict(),
  z.object({ skillId: z.literal(publishImagesSkill), ...publicationFields }).strict(),
  z.object({ skillId: z.literal(chatSkill), deviceId: targetFields.deviceId, accountId: targetFields.accountId.optional() }).strict(),
]);
const answer = z.union([z.string().trim().min(1).max(4000), structuredVideoTaskAnswer]);
const replyInput = z.object({ answer: answer.optional(), approved: z.boolean().optional(), resume: z.literal(true).optional(),
  interactionId: z.uuid().optional(), revision: z.number().int().positive().optional() }).strict()
  .refine(value => [value.answer !== undefined, value.approved !== undefined, value.resume === true].filter(Boolean).length === 1);
const linkSchema = z.string().max(4000).refine(value => /^(?:https?|file):\/\//iu.test(value) && URL.canParse(value), '链接需为 http、https 或 file:// 地址');
const parse = (schema, input) => { const result = schema.safeParse(input); if (!result.success) throw bad(result.error.issues.map(item => `${item.path.join('.')}: ${item.message}`).join('; ')); return result.data; };

const textOf = parts => parts.filter(part => part.content?.$case === 'text').map(part => part.content.value).join('\n');
const partBytes = part => part.content.value.length;
const validFilename = name => typeof name === 'string' && name.trim() && name.length <= 200 && !/[/\\\u0000-\u001f]/u.test(name) && !/^\.{1,2}$/u.test(name);

/** Collect raw files and links from a message. Links are allowed for every skill; publication skills fetch them as media. */
function readMedia(parts) {
  const raw = parts.filter(part => part.content?.$case === 'raw');
  const urls = parse(z.array(linkSchema).max(MAX_ATTACHMENTS), parts.filter(part => part.content?.$case === 'url').map(part => part.content.value));
  if (raw.length + urls.length > MAX_ATTACHMENTS) throw bad(`每次最多 ${MAX_ATTACHMENTS} 个附件或链接`);
  if (raw.reduce((sum, part) => sum + partBytes(part), 0) > MAX_INLINE_BYTES) throw bad('内联附件合计不超过 45 MiB；更大的文件请用 http(s) 或 file:// 链接提交');
  if (raw.some(part => !validFilename(part.filename))) throw bad('每个附件需提供不含目录的有效文件名');
  return { raw, urls };
}

/** Normalize and check the media a publication needs; the phone can only take MP4 video and JPEG/PNG/WebP images. */
function publicationMedia(raw, operation) {
  if (raw.some(part => !partBytes(part))) throw bad('附件内容不能为空');
  if (raw.reduce((sum, part) => sum + partBytes(part), 0) > MAX_LINKED_BYTES) throw bad('发布素材合计不超过 200 MiB');
  if (operation === publishImagesSkill) {
    const images = raw.map(part => {
      const ext = extname(part.filename).toLowerCase();
      const byType = Object.entries(IMAGE_TYPES).find(([, type]) => type === part.mediaType)?.[0];
      if (!IMAGE_TYPES[ext] && !byType) throw bad(`「${part.filename}」不是 JPEG、PNG 或 WebP 图片`);
      return IMAGE_TYPES[ext] ? part : { ...part, filename: `${part.filename}${byType}` };
    });
    if (!images.length || images.length > 9) throw bad('图文发布需按顺序提供 1–9 张 JPEG、PNG 或 WebP 图片');
    return images;
  }
  if (raw.length !== 1) throw bad('视频任务需要且只能提供一个 MP4 视频（附件或链接）');
  const [video] = raw;
  if (!/\.mp4$/iu.test(video.filename) && video.mediaType !== 'video/mp4') throw bad(`「${video.filename}」不是 MP4 视频`);
  return [/\.mp4$/iu.test(video.filename) ? video : { ...video, filename: `${video.filename.slice(0, 190)}.mp4` }];
}

function publicationDigest(input, raw) {
  const hash = part => createHash('sha256').update(part.content.value).digest('hex');
  // Preserve the durable key written for existing video clients.
  if (input.skillId === publishSkill) return digest([input, raw[0].filename, hash(raw[0])]);
  return digest([input, raw.map(part => [part.filename, part.mediaType, hash(part)])]);
}

/** One durable workflow run is exactly one A2A task. Never expose the backend's run list. */
export function projectA2aTask(record, run) {
  const operation = record.operation ?? prepareSkill;
  const publishing = isPublication(operation);
  const chatting = operation === chatSkill;
  let state = record.error ? TaskState.TASK_STATE_FAILED : !run ? TaskState.TASK_STATE_SUBMITTED
    : ({ queued: TaskState.TASK_STATE_SUBMITTED, running: TaskState.TASK_STATE_WORKING,
      succeeded: TaskState.TASK_STATE_COMPLETED, failed: TaskState.TASK_STATE_FAILED,
      cancelled: TaskState.TASK_STATE_CANCELED, canceled: TaskState.TASK_STATE_CANCELED,
      blocked: TaskState.TASK_STATE_INPUT_REQUIRED, unknown: TaskState.TASK_STATE_FAILED })[run.status] ?? TaskState.TASK_STATE_FAILED;
  if ((chatting || publishing) && run?.status === 'blocked' && !run.confirmation && !run.checkpoint?.resumable) state = TaskState.TASK_STATE_FAILED;
  let summary = record.error || run?.confirmation?.summary || run?.message || '任务已接收';
  const result = run?.result;
  const publishResult = publishing && result?.operation === operation ? result : undefined;
  let stage;
  if (publishing) {
    stage = record.error ? 'failed' : publishResult?.stage || run?.status || 'queued';
    if (stage === 'blocked' && state === TaskState.TASK_STATE_FAILED) stage = 'failed';
    const delivered = stage === 'submitted' || stage === 'under_review' || (stage === 'published' && publishResult?.published === true);
    if (!record.error && (run?.status === 'unknown' || stage === 'unknown' || (run?.status === 'succeeded' && !delivered) ||
        (['published', 'under_review', 'submitted'].includes(stage) && run?.status !== 'succeeded'))) {
      state = TaskState.TASK_STATE_FAILED;
      if (stage !== 'unknown') summary = '工作流结束时缺少一致的发布回执，需核对手机结果。';
      stage = 'unknown';
    }
  }
  const published = publishing && stage === 'unknown' ? null : publishing && stage === 'published';
  const outcome = { operation, ...(chatting ? { status: run?.status ?? (record.error ? 'failed' : 'queued') } : { published }), ...(publishing ? { publicationId: record.publicationId, stage } : {}) };
  const detail = { ...outcome,
    ...(run?.confirmation ? { confirmation: run.confirmation } : {}),
    ...(run?.checkpoint ? { checkpoint: run.checkpoint } : {}) };
  const signature = digest([state, summary, detail]);
  const message = Message.fromJSON({ messageId: `${record.id}:${signature.slice(0, 20)}`, taskId: record.id,
    contextId: record.contextId, role: 'ROLE_AGENT', parts: [{ text: summary }, dataPart(detail)] });
  const messages = record.messages ?? [];
  const history = messages.some(item => item.messageId === message.messageId) ? messages : [...messages, message];
  // Only the scoped workflow's public result is exported; internal prompts, attachments and paths stay private.
  const artifacts = [];
  if (terminal.has(state)) {
    const artifactId = `${record.id}:result`;
    if (chatting) artifacts.push({ artifactId, name: '手机 Agent 回复', parts: [{ text: summary }] });
    else if (publishing) {
      const receipt = { ...publishResult, ...outcome, ...(stage === 'unknown' ? { effect: 'none', status: 'unknown' } : {}) };
      artifacts.push({ artifactId, name: operation === publishImagesSkill ? '图文发布回执' : '视频发布回执', parts: [dataPart(receipt)] });
    } else if (result) artifacts.push({ artifactId, name: '视频准备结果', parts: [dataPart({ ...result, published: false })] });
  }
  const evidence = (publishing ? publishResult : result)?.evidence;
  if (!chatting && (publishing ? terminal.has(state) : state === TaskState.TASK_STATE_COMPLETED) && evidence?.mimeType === 'image/png' && record.baseUrl) {
    artifacts.push({ artifactId: `${record.id}:evidence`, name: publishing ? '发布任务截图' : '发布前核对截图', parts: [{ mediaType: 'image/png',
      filename: 'evidence.png', url: `${record.baseUrl}/a2a/tasks/${encodeURIComponent(record.id)}/evidence.png` }] });
  }
  return Task.fromJSON({ id: record.id, contextId: record.contextId, status: { state,
    timestamp: run?.finishedAt || run?.updatedAt || run?.confirmation?.createdAt || record.updatedAt || record.createdAt,
    message: Message.toJSON(message) }, artifacts, history: history.map(item => Message.toJSON(item)),
    metadata: { operation, ...(publishing ? { publicationId: record.publicationId } : {}) } });
}

/** Node HTTP hosting/authentication stays in workflow-api; SDK owns the 1.0 wire binding. */
export function createA2aAgent({ handlers, store, baseUrl = 'http://127.0.0.1:47380', pushNotifications, pollMs = 250, defaultPrincipal = 'local-bearer' }) {
  const card = AgentCard.fromJSON({ name: 'AgenMobi', version: '1.0.0',
    description: '按指令操作指定手机：与手机 Agent 对话并执行任意任务（可附文件、视频、链接或本机文件路径），也可派发小红书视频准备及图文、视频发布任务。',
    supportedInterfaces: [{ url: `${baseUrl}${A2A_RPC_PATH}`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: { streaming: true, pushNotifications: Boolean(pushNotifications) },
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'bearer' } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    defaultInputModes: ['*/*'], defaultOutputModes: ['text/plain', 'application/json', 'image/png'],
    skills: [{ id: prepareSkill, name: '准备小红书视频', tags: ['xiaohongshu', 'video', 'prepare'],
      description: '一个 data part 提交 {skillId:"xhs_prepare_video",deviceId,accountId,topic?,declaration?,contentSource?,cover?}，另附一个 MP4：raw part（filename 以 .mp4 结尾或 mediaType 为 video/mp4），或 url part（http/https/局域网地址，或 file:// 本机路径，由 AgenMobi 读取）。declaration、contentSource、cover 均可省略，省略即不设置声明、保留默认封面。停在发布前，published 始终 false。等待提问时，在同一 taskId/contextId 下用新 messageId 发送 data {answer,interactionId,revision}；kind 为 action 的卡用 {approved:true,interactionId,revision} 继续，{approved:false} 放弃；没有待答卡且 checkpoint.resumable 为 true 时用 {resume:true}。重复消息须复用 messageId 和完全相同的内容。' },
    { id: publishSkill, name: '发布小红书视频', tags: ['xiaohongshu', 'video', 'publish'],
      description: '一个 data part 提交 {skillId:"xhs_publish_video",publicationId,deviceId,accountId,xhsAccountId,title,body,workflowId?,declaration?,contentSource?,cover?}，另附一个 MP4（raw 或 url part，url 可为 http/https/局域网或 file:// 本机路径，最多 200 MiB）。AgenMobi 按指令直接发布：title、body 原样填写；declaration/contentSource 指定时才设置声明，cover 指定时才设置封面；workflowId 可选。网络重试复用同一 publicationId 和内容。stage：submitted 已提交，under_review 审核中，published 已核实发布，failed 失败，unknown 结果不明；只有 published 为 true 表示已经发布。' },
    { id: publishImagesSkill, name: '发布小红书图文', tags: ['xiaohongshu', 'images', 'publish'],
      description: '一个 data part 提交 {skillId:"xhs_publish_images",publicationId,deviceId,accountId,xhsAccountId,title,body,workflowId?,declaration?,contentSource?}，按发布顺序附 1–9 张 JPEG、PNG 或 WebP（raw 或 url part，url 可为 http/https/局域网或 file:// 本机路径）。AgenMobi 按指令直接发布，只有指定时才设置声明。重试复用 publicationId 和原始内容。stage 含义同视频发布，只有 published=true 表示已经发布。' },
    { id: chatSkill, name: '让手机 Agent 执行任务', tags: ['chat', 'device', 'attachments', 'rpa'], inputModes: ['*/*'],
      description: '首轮省略 contextId，一个 data part 提供 {deviceId,accountId?,skillId?:"agent_chat"}，用 text part 写要执行的指令。可另附任意 raw 文件（带 filename，内联合计最多 45 MiB）和 url part：http/https（含局域网、localhost）或 file:// 本机文件。指令里也可以直接写 Mac 上的绝对路径，Agent 会自行读取。Agent 严格按指令执行，不评估内容真实性、来源、版权或是否 AI 生成。等待提问时在原 taskId 和 contextId 下用 text 回答；确认操作用 data {approved,interactionId,revision?}。任务结束后仅带 contextId 即可继续下一轮，沿用原设备和账号。' }] });
  const locks = new Map();
  // The HTTP host supplies a verified principal, never a value from the RPC body.
  const defaultOwner = () => typeof defaultPrincipal === 'function' ? defaultPrincipal() : defaultPrincipal;
  const owns = (record, owner) => (record.owner ?? defaultOwner()) === owner;
  const scope = context => {
    if (context?.tenant) throw bad('此本地服务不支持 tenant');
    const owner = context?.user?.userName ?? defaultOwner();
    if (typeof owner !== 'string' || !owner.trim()) throw bad('缺少已验证的调用方身份');
    return owner;
  };
  const records = context => (store.read().a2aTasks ?? []).filter(record => owns(record, scope(context)));
  const find = (id, context) => {
    if (typeof id !== 'string' || !id.trim()) throw bad('缺少 task id');
    const record = records(context).find(item => item.id === id);
    // Do not distinguish a foreign task from a task that does not exist.
    if (!record) throw new TaskNotFoundError();
    return record;
  };
  const snapshot = async (id, context) => {
    const record = find(id, context);
    const latest = (store.read().workflowEvents ?? []).filter(event => event.run.id === record.runId || event.run.requestId === record.requestId).at(-1);
    let run;
    if (record.runId) {
      try { run = await handlers.get(record.runId); }
      catch (error) { if (error?.code !== 'NOT_FOUND') throw error; if (!latest) throw new TaskNotFoundError(); }
    }
    run ??= latest?.run;
    return projectA2aTask({ ...record, baseUrl: record.baseUrl || baseUrl }, run && latest ? { ...run, updatedAt: latest.createdAt } : run);
  };
  async function ensurePush(record, push, messageId) {
    if (!pushNotifications) throw new PushNotificationNotSupportedError();
    const id = push.id || digest([record.id, messageId]).slice(0, 32);
    try { await pushNotifications.get({ taskId: record.id, id }); return; }
    catch (error) { if (error?.code !== 'TASK_NOT_FOUND' && !(error instanceof TaskNotFoundError)) throw error; }
    await pushNotifications.create({ ...push, id, taskId: record.id });
  }
  async function failSubmission(record, messageId, message) {
    await store.update(draft => {
      const current = draft.a2aTasks.find(item => item.id === record.id);
      current.error = message; current.updatedAt = new Date().toISOString();
      draft.a2aMessages.find(item => item.id === messageId && item.taskId === record.id).applied = true;
      pushNotifications?.enqueueTask?.(draft, record.id);
    });
    void pushNotifications?.kick?.();
    return record.id;
  }
  const historyLimit = (task, limit) => { if (limit !== undefined) { if (!Number.isInteger(limit) || limit < 0) throw bad('historyLength 必须为非负整数'); task.history = limit ? task.history.slice(-limit) : []; } return task; };
  async function locked(key, action) {
    const previous = locks.get(key) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(action); locks.set(key, work);
    try { return await work; } finally { if (locks.get(key) === work) locks.delete(key); }
  }
  const guard = fn => async (...args) => { try { return await fn(...args); } catch (error) {
    if (error instanceof A2AError) throw error;
    if (error?.code === 'TASK_NOT_FOUND') throw new TaskNotFoundError();
    if (error?.code) throw bad(error.message || error.code);
    console.error('A2A request failed:', error);
    throw new Error('AgenMobi 无法完成这次请求');
  } };
  const cleanMessage = message => ({ ...structuredClone(message), parts: message.parts.map(part => part.content?.$case === 'raw'
    ? { content: { $case: 'text', value: `[附件：${part.filename}]` }, mediaType: 'text/plain', filename: '' } : structuredClone(part)) });

  const receiptFor = (messageId, owner) => (store.read().a2aMessages ?? []).find(item => item.id === messageId && owns(item, owner));
  const markApplied = (messageId, owner) => store.update(draft => { draft.a2aMessages.find(item => item.id === messageId && owns(item, owner)).applied = true; });

  function validateMessage(params) {
    const message = params.message;
    if (message?.contextId?.length > 200) throw bad('contextId 过长');
    historyLimit({ history: [] }, params.configuration?.historyLength);
    if (!message?.messageId?.trim() || message.messageId.length > 200 || message.role !== Role.ROLE_USER || !message.parts?.length) throw bad('需要 user message、稳定 messageId 和 parts');
    if (message.referenceTaskIds?.length || message.extensions?.length) throw bad('不支持引用其他任务或消息扩展');
    if (params.configuration?.acceptedOutputModes?.length && !params.configuration.acceptedOutputModes.some(mode => ['application/json', 'text/plain', 'image/png', '*/*'].includes(mode))) throw bad('不支持请求的输出类型');
    const data = message.parts.filter(part => part.content?.$case === 'data');
    if (data.length > 1 || (!message.taskId && !message.contextId && !data.length)) throw bad('新任务需要恰好一个指定目标的 data part');
    if (message.parts.some(part => !['data', 'text', 'raw', 'url'].includes(part.content?.$case))) throw bad('不支持此消息 part');
    return { message, data };
  }

  /** Fetch http(s)/LAN/file:// links into raw parts so publication skills can take media by reference. */
  async function linkedParts(urls) {
    if (!urls.length) return [];
    if (!handlers.fetchLink) throw bad('此服务不支持通过链接提交素材，请直接上传文件');
    const parts = [];
    for (const url of urls) {
      const file = await handlers.fetchLink(url);
      if (!validFilename(file?.filename) || !file.data?.length) throw bad(`无法读取链接：${url}`);
      parts.push({ content: { $case: 'raw', value: new Uint8Array(file.data) }, filename: file.filename, mediaType: file.mediaType ?? '' });
    }
    return parts;
  }

  async function registerPush(record, params, message, { newTask }) {
    const push = params.configuration?.taskPushNotificationConfig;
    if (!push) return;
    if (!pushNotifications) throw new PushNotificationNotSupportedError();
    if (newTask ? push.taskId : push.taskId && push.taskId !== record.id) throw bad(newTask ? '新任务 push 配置的 taskId 必须为空' : 'push 配置 taskId 不匹配');
    await ensurePush(record, push, message.messageId);
  }

  /** A follow-up on an existing task: answer, approve or resume. New material belongs in the next turn. */
  async function replyToTask(params, context, { owner, message, data, fingerprint, receipt }) {
    const record = find(message.taskId, context);
    if (message.contextId && message.contextId !== record.contextId) throw bad('contextId 与 taskId 不匹配');
    if (record.operation === publishImagesSkill && handlers.retryImagePreflight && record.runId && data.length === 1 &&
        message.parts.length === 1 && data[0].content.value?.resume === true && Object.keys(data[0].content.value).length === 1) {
      if (receipt) throw new UnsupportedOperationError({ message: '恢复请求结果未确认，请查询原任务。' });
      await store.update(draft => { (draft.a2aMessages ??= []).push({ id: message.messageId, owner, fingerprint, taskId: record.id, applied: false }); });
      await handlers.retryImagePreflight(record.runId);
      await markApplied(message.messageId, owner);
      return record.id;
    }
    if (isPublication(record.operation)) throw new UnsupportedOperationError({ message: '发布任务由 AgenMobi 执行，请查询当前回执。' });
    const chatting = record.operation === chatSkill;
    if (message.parts.some(part => ['raw', 'url'].includes(part.content?.$case))) throw bad('回应当前确认卡时只接受文字或结构化回答，新材料请在下一轮提交');
    const task = await snapshot(record.id, context);
    if (!receipt && terminal.has(task.status.state)) throw new UnsupportedOperationError({ message: '任务已经结束；下一轮请复用 contextId 并省略 taskId' });
    const run = await handlers.get(record.runId);
    let reply = data[0]?.content.value;
    if (chatting && !data.length) {
      // Pin a plain-text reply to the observed question, including across an acknowledgement failure.
      const question = receipt?.question ?? run.confirmation;
      if (question?.kind !== 'question') throw bad('当前没有等待文字回答的问题');
      reply = { answer: textOf(message.parts), interactionId: question.id, revision: question.revision };
    }
    const input = parse(replyInput, reply);
    if (chatting && input.answer !== undefined && typeof input.answer !== 'string') throw bad('对话提问需要文字回答');
    if (input.resume) {
      if (receipt) throw new UnsupportedOperationError({ message: '恢复请求结果未确认，请查询任务并用新的消息继续' });
      if (run.confirmation || !run.checkpoint?.resumable) throw bad('此任务当前不能恢复；请先回应当前确认卡');
    } else if (!input.interactionId || ((!chatting || run.confirmation?.durable) && !input.revision)) throw bad('回复需提供当前 interactionId，带有 revision 的卡还须提供 revision');
    await registerPush(record, params, message, { newTask: false });
    const responseId = receipt?.responseId ?? randomUUID();
    if (!receipt) await store.update(draft => { (draft.a2aMessages ??= []).push({ id: message.messageId, owner, fingerprint, taskId: record.id, responseId, ...(chatting && !data.length ? { question: { id: input.interactionId, kind: 'question', revision: input.revision } } : {}), applied: false }); });
    if (input.resume) await handlers.resume(record.runId);
    else await handlers.respond({ runId: record.runId, interactionId: input.interactionId, revision: input.revision,
      replyId: responseId, ...(input.answer !== undefined ? { answer: input.answer } : { approved: input.approved }) });
    await store.update(draft => {
      const current = draft.a2aTasks.find(item => item.id === record.id);
      current.messages.push(task.status.message, { ...cleanMessage(message), contextId: record.contextId, taskId: record.id });
      current.updatedAt = new Date().toISOString();
      draft.a2aMessages.find(item => item.id === message.messageId && owns(item, owner)).applied = true;
    });
    return record.id;
  }

  /** Parse a new task's target and media. Runs outside the submission lock because links may be downloaded. */
  async function planStart(context, { message, data }) {
    const routing = data[0]?.content.value;
    const chatting = (routing?.skillId ?? chatSkill) === chatSkill;
    const priorTurn = chatting && message.contextId && records(context).find(item => item.operation === chatSkill && item.contextId === message.contextId);
    if (chatting && message.contextId && !priorTurn) throw bad('找不到这次对话，请省略 contextId 开始新对话');
    const input = parse(startInput, { skillId: chatSkill, ...(routing ?? { deviceId: priorTurn?.deviceId, accountId: priorTurn?.accountId }) });
    if (priorTurn && (priorTurn.deviceId !== input.deviceId || priorTurn.accountId !== input.accountId)) throw bad('同一对话需沿用原设备和账号；更换目标请新建 contextId');
    let { raw, urls } = readMedia(message.parts);
    const prompt = chatting ? textOf(message.parts) : '';
    if (chatting) {
      if (!prompt.trim() && !raw.length && !urls.length) throw bad('请提供任务文字、附件或链接');
      if (prompt.length > 8000) throw bad('任务文字不能超过 8000 字');
    } else {
      raw = publicationMedia([...raw, ...await linkedParts(urls)], input.skillId);
      urls = [];
    }
    return { input, chatting, raw, urls, prompt };
  }

  async function startTask(params, context, { owner, message, fingerprint, receipt }, { input, chatting, raw, urls, prompt }) {
    const publishing = isPublication(input.skillId);
    const publicationFingerprint = publishing ? publicationDigest(input, raw) : undefined;
    const previous = receipt ? find(receipt.taskId, context) : publishing && records(context).find(item =>
      isPublication(item.operation) && item.publicationId === input.publicationId);
    if (previous && publishing && previous.publicationFingerprint !== publicationFingerprint) throw bad('publicationId 已用于内容或目标不同的发布任务');
    if (previous && message.contextId && previous.contextId !== message.contextId) throw bad('contextId 与原发布任务不匹配');
    const record = previous || { id: randomUUID(), owner, baseUrl, contextId: message.contextId || randomUUID(), operation: input.skillId,
      ...(publishing ? { publicationId: input.publicationId, publicationFingerprint } : {}),
      ...(chatting ? { deviceId: input.deviceId, ...(input.accountId ? { accountId: input.accountId } : {}) } : {}),
      requestId: randomUUID(), createdAt: new Date().toISOString(), messages: [] };
    if (!receipt) await store.update(draft => {
      if (!previous) (draft.a2aTasks ??= []).push({ ...record, messages: [{ ...cleanMessage(message), contextId: record.contextId, taskId: record.id }] });
      (draft.a2aMessages ??= []).push({ id: message.messageId, owner, taskId: record.id, fingerprint, applied: false });
    });
    await registerPush(record, params, message, { newTask: true });
    if (!record.runId && !record.error) {
      // A crash after the run was created but before it was linked must not create a second run.
      const savedRun = () => {
        const state = store.read();
        const id = state.videoTaskRequests?.[record.requestId]?.runId || state.deviceAgentRuns?.find(run => run.requestId === record.requestId)?.id
          || state.workflowEvents?.find(event => event.run.requestId === record.requestId)?.run.id;
        if (id) return { runs: [{ runId: id }] };
      };
      let result = savedRun();
      if (!result) {
        try { result = await dispatch(record, owner, { input, chatting, publishing, raw, urls, prompt }); }
        catch (error) {
          result = savedRun();
          if (!result) {
            if (!error?.code) console.error('A2A dispatch failed:', error);
            return failSubmission(record, message.messageId, error?.code ? error.message : '任务创建失败');
          }
        }
      }
      if (result.runs?.length !== 1 || result.failed?.length) {
        return failSubmission(record, message.messageId, result.failed?.[0]?.message || '未创建单一手机任务');
      }
      await store.update(draft => { const current = draft.a2aTasks.find(item => item.id === record.id); current.runId = result.runs[0].runId; delete current.error; });
    }
    await markApplied(message.messageId, owner);
    return record.id;
  }

  function dispatch(record, owner, { input, chatting, publishing, raw, urls, prompt }) {
    const attachments = raw.map(part => ({ name: part.filename, base64: Buffer.from(part.content.value).toString('base64') }));
    if (chatting) {
      return handlers.chat({ deviceId: input.deviceId, ...(input.accountId ? { accountId: input.accountId } : {}),
        owner, contextId: record.contextId, prompt: prompt.trim() ? prompt : '请查看本次提供的材料。', attachments, urls, requestId: record.requestId });
    }
    const args = { deviceIds: [input.deviceId], accountIds: [input.accountId], files: [], variables: videoTaskFields(input), requestId: record.requestId, attachments };
    if (!publishing) return handlers.run({ ...args, workflow: 'builtin-xhs-video-prepare' });
    const publish = input.skillId === publishImagesSkill ? handlers.publishImages : handlers.publishVideo;
    return publish({ ...args, workflow: input.workflowId, publicationId: input.publicationId, xhsAccountId: input.xhsAccountId });
  }

  async function submit(params, context) {
    const owner = scope(context);
    const { message, data } = validateMessage(params);
    const fingerprint = digest([Message.toJSON(message), params.configuration?.taskPushNotificationConfig ?? null]);
    const early = receiptFor(message.messageId, owner);
    if (early && early.fingerprint !== fingerprint) throw bad('messageId 已用于内容不同的消息');
    if (early?.applied) return early.taskId;
    const plan = message.taskId ? undefined : await planStart(context, { message, data });
    return locked('submission', async () => {
      const receipt = receiptFor(message.messageId, owner);
      if (receipt && receipt.fingerprint !== fingerprint) throw bad('messageId 已用于内容不同的消息');
      if (receipt?.applied) return receipt.taskId;
      const request = { owner, message, data, fingerprint, receipt };
      return message.taskId ? replyToTask(params, context, request) : startTask(params, context, request, plan);
    });
  }
  async function* watch(id, context, historyLength) {
    let previous;
    const signal = context?.state.get('signal');
    while (!signal?.aborted) {
      const task = historyLimit(await snapshot(id, context), historyLength);
      const signature = digest(task);
      if (signature !== previous) {
        if (previous === undefined) yield { payload: { $case: 'task', value: task } };
        else {
          for (const artifact of task.artifacts) yield { payload: { $case: 'artifactUpdate', value: { taskId: id, contextId: task.contextId, artifact, append: false, lastChunk: true } } };
          yield { payload: { $case: 'statusUpdate', value: { taskId: id, contextId: task.contextId, status: task.status } } };
        }
        previous = signature;
      }
      if (terminal.has(task.status.state) || interrupted.has(task.status.state)) return;
      try { await delay(pollMs, undefined, { signal }); } catch (error) { if (signal?.aborted) return; throw error; }
    }
  }
  const requestHandler = {
    getAgentCard: async () => card,
    getAuthenticatedExtendedAgentCard: async () => { throw new ExtendedAgentCardNotConfiguredError(); },
    sendMessage: guard(async (params, context) => {
      const id = await submit(params, context);
      if (params.configuration?.returnImmediately) return historyLimit(await snapshot(id, context), params.configuration.historyLength);
      for await (const _event of watch(id, context, params.configuration?.historyLength)) { /* wait for terminal or interrupted */ }
      return historyLimit(await snapshot(id, context), params.configuration?.historyLength);
    }),
    async *sendMessageStream(params, context) { const id = await guard(submit)(params, context); yield* watch(id, context, params.configuration?.historyLength); },
    async *resubscribe(params, context) { scope(context); find(params.id, context); yield* watch(params.id, context); },
    getTask: guard(async (params, context) => { scope(context); return historyLimit(await snapshot(params.id, context), params.historyLength); }),
    cancelTask: guard(async (params, context) => { scope(context); return locked('submission', async () => {
      const record = find(params.id, context); const task = await snapshot(params.id, context);
      if (terminal.has(task.status.state) || !record.runId) throw new TaskNotCancelableError();
      await handlers.cancel(record.runId); const canceled = await snapshot(params.id, context);
      if (canceled.status.state !== TaskState.TASK_STATE_CANCELED) throw new TaskNotCancelableError();
      return canceled;
    }); }),
    listTasks: guard(async (params, context) => {
      scope(context); const size = params.pageSize ?? 50;
      if (!Number.isInteger(size) || size < 1 || size > 100 || !Number.isInteger(params.status) || params.status < 0 || params.status > 8) throw bad('无效的 pageSize 或 status');
      const offset = params.pageToken ? Number(params.pageToken) : 0;
      if (!Number.isSafeInteger(offset) || offset < 0 || (params.pageToken && String(offset) !== params.pageToken)) throw bad('无效的 pageToken');
      if (params.statusTimestampAfter && !Number.isFinite(Date.parse(params.statusTimestampAfter))) throw bad('无效的 statusTimestampAfter');
      const tasks = [];
      for (const record of records(context)) {
        if (params.contextId && params.contextId !== record.contextId) continue;
        let task; try { task = await snapshot(record.id, context); } catch (error) { if (error instanceof TaskNotFoundError) continue; throw error; }
        if (params.status && task.status.state !== params.status) continue;
        if (params.statusTimestampAfter && Date.parse(task.status.timestamp) < Date.parse(params.statusTimestampAfter)) continue;
        if (!params.includeArtifacts) task.artifacts = [];
        tasks.push(historyLimit(task, params.historyLength));
      }
      tasks.sort((a, b) => b.status.timestamp.localeCompare(a.status.timestamp) || a.id.localeCompare(b.id));
      return { tasks: tasks.slice(offset, offset + size), totalSize: tasks.length, pageSize: size,
        nextPageToken: offset + size < tasks.length ? String(offset + size) : '' };
    }),
  };
  for (const [method, operation] of [['createTaskPushNotificationConfig', 'create'], ['getTaskPushNotificationConfig', 'get'],
    ['listTaskPushNotificationConfigs', 'list'], ['deleteTaskPushNotificationConfig', 'delete']]) {
    requestHandler[method] = guard(async (params, context) => { scope(context); find(params.taskId, context);
      if (!pushNotifications) throw new PushNotificationNotSupportedError(); return pushNotifications[operation](params); });
  }
  const transport = new JsonRpcTransportHandler(requestHandler);
  async function handle(body, headers = {}, signal, principal = defaultOwner()) {
    try {
      validateVersion(headers['a2a-version'] ?? '1.0', card, 'JSONRPC');
      const context = new ServerCallContext({ requestedVersion: '1.0', user: { isAuthenticated: true, userName: principal }, state: new Map([['signal', signal]]) });
      const result = await transport.handle(body, context);
      if (!result?.[Symbol.asyncIterator]) return result;
      return (async function* () { try { yield* result; } catch (error) { yield { jsonrpc: '2.0', id: body?.id ?? null, error: JsonRpcTransportHandler.mapToJSONRPCError(error) }; } })();
    } catch (error) { return { jsonrpc: '2.0', id: body?.id ?? null, error: JsonRpcTransportHandler.mapToJSONRPCError(error) }; }
  }
  async function readEvidence(taskId, principal = defaultOwner()) {
    const record = records({ user: { userName: principal } }).find(item => item.id === taskId);
    if (!record?.runId) throw Object.assign(new Error('找不到这次任务的截图'), { code: 'NOT_FOUND' });
    return handlers.evidence(record.runId);
  }
  return { card: AgentCard.toJSON(card), handle, readEvidence, requestHandler,
    ownsPath: path => path === A2A_RPC_PATH || path === A2A_CARD_PATH || /^\/a2a\/tasks\/[^/]+\/evidence\.png$/.test(path) };
}
