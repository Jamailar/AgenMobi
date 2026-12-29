import { PNG } from 'pngjs';
import { z } from 'zod';
import { simInput } from '../main/accounts.mjs';
import { accountSaveFields, fault, id, tools } from '../shared/contracts.mjs';
import { chunkBytes } from './uploads.mjs';

// Remain entirely JS so the Linux bundle is portable across CPU architectures.
export async function resizePng(buffer, { width, height }) {
  const source = await new Promise((resolve, reject) =>
    new PNG().parse(buffer, (error, image) => error ? reject(error) : resolve(image)));
  const target = new PNG({ width, height, deflateLevel: 3 });
  const pixels = new Uint32Array(source.data.buffer, source.data.byteOffset, source.width * source.height);
  const output = new Uint32Array(target.data.buffer, target.data.byteOffset, width * height);
  for (let y = 0; y < height; y++) {
    const line = Math.floor((y + 0.5) * source.height / height) * source.width;
    for (let x = 0; x < width; x++) output[y * width + x] = pixels[line + Math.floor((x + 0.5) * source.width / width)];
  }
  const chunks = [];
  await new Promise((resolve, reject) => {
    target.on('data', chunk => chunks.push(chunk)).once('error', reject).once('end', resolve);
    target.pack();
  });
  return { png: Buffer.concat(chunks), width, height };
}

const contracts = {
  ...tools,
  list_devices: { ...tools.list_devices, description: '列出已授权的 Android 手机、型号、连接状态、可用操作和当前占用状态。只用返回的 deviceId。' },
  prepare_media_upload: {
    description: '为一台 Android 手机准备图片或 MP4。填文件名和准确字节数，建议提供 SHA-256。用文件工具向同源 url PUT 原始文件，带一次性 Authorization 头，10 分钟内使用。大文件可按 maxPartBytes 分段 PUT，带 Content-Range 和上次返回的新凭证。中断后用原参数和 uploadId 获取 offset 续传。不要跟随重定向、打印凭证或传路径。无法 PUT 时用 upload_media_chunk。完成后调用 send_media。',
    params: z.object({ deviceId: id, filename: z.string().trim().min(1).max(160)
      .regex(/^[^/\\:*?"<>|\p{Cc}\p{Cf}]+\.(?:png|jpe?g|webp|mp4)$/iu),
      bytes: z.number().int().positive().max(512 * 1024 * 1024).describe('图片最多 32 MiB，MP4 最多 512 MiB'),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      uploadId: z.uuid().describe('续传原文件时填写，须匹配设备、文件名、字节数和 SHA-256').optional() }).strict(),
  },
  upload_media_chunk: {
    description: '仅在无法直接 PUT 时使用。按偏移量传入同一个 uploadId，每块原始数据最多 32 KiB，base64 不含前缀。offset 从 0 开始，后续用上次返回的 bytes。complete 为 true 时再调用 send_media。不要让语言模型手抄文件内容。',
    params: z.object({ deviceId: id, uploadId: z.uuid(), offset: z.number().int().nonnegative(),
      base64: z.string().min(4).max(4 * Math.ceil(chunkBytes / 3)) }).strict(),
  },
  send_media: {
    description: '将 prepare_media_upload 已上传的一个 MP4 或最多 32 张图片按给定顺序导入这台手机的独立相册。只接受当前授权的 uploadId。用 get_job 确认 succeeded 和相册名后再选素材，不会自动发布。重复提交相同 uploads 可找回原 jobId。',
    params: z.object({ deviceId: id, uploads: z.array(z.uuid()).min(1).max(32) }).strict(),
  },
  list_platforms: { params: z.object({}).strict(), read: true, description: '列出可登记的平台 ID、名称和包名。' },
  save_account: { ...tools.save_account, params: z.object({ ...accountSaveFields, accountId: id.optional(),
    deviceId: id.describe('获授权的手机。新建时必填。').optional() }).strict().refine(value =>
      Boolean(value.accountId || (value.platform && value.handle && value.deviceId))) },
  save_sims: { params: z.object({ deviceId: id, sims: z.array(simInput).max(4) }).strict(),
    description: '用完整列表替换这台手机在 AgenMobi 登记的 SIM 卡。先读 get_device_context。删除卡槽会解除相应的账号关联。', destructive: true },
  launch_account: { params: z.object({ accountId: id, deviceId: id }).strict(),
    description: '校验已登记的账号与手机绑定，再打开对应 App。不会自动切换账号。操作前请用 get_screen 确认当前登录身份。' },
};

function permitted(policy) {
  const names = ['list_devices'];
  if (policy.level !== 'devices') names.push('list_apps', 'get_screen', 'get_ui_tree', 'release_device');
  if (policy.level === 'control') names.push('acquire_device', 'tap', 'long_press', 'swipe', 'type_text', 'press_key', 'launch_app');
  if (policy.level === 'control' && policy.media) {
    names.push('prepare_media_upload', 'upload_media_chunk', 'send_media', 'get_job', 'retry_job');
  }
  if (policy.accounts) {
    names.push('list_accounts', 'get_account', 'get_device_context', 'list_platforms');
    if (policy.edit) names.push('save_account', 'delete_account', 'update_device_context', 'save_sims');
    if (policy.level === 'control') names.push('launch_account');
  }
  return names;
}

export function createPhoneAgent({ registry, control, accounts, jobs, uploads }) {
  function devices() {
    return [...registry.devices.values()].filter(d => d.record.aliases && d.platform !== 'ios')
      .map(d => ({ id: d.id, name: d.record.name, model: d.record.model, status: d.status }));
  }
  function disconnect(client) {
    client.destroyed = true;
    control.disconnect(client);
  }
  async function call(client, name, args) {
    const { policy } = client;
    const names = permitted(policy);
    const known = new Set(devices().map(d => d.id).filter(id => policy.deviceIds.includes(id)));
    const denied = () => { throw Object.assign(new Error('未授权访问该设备或账号'), { code: 'CONTROL_DENIED' }); };
    if (client.destroyed || !names.includes(name) || (args.deviceId !== undefined && !known.has(args.deviceId))) denied();
    // Re-check both sides of account moves inside the serialized store mutation. A concurrently
    // changed account must not silently grant access to another device.
    const checkDevice = id => {
      if (client.destroyed || !known.has(id) || !registry.devices.get(id)?.record.aliases) denied();
    };
    if (name === 'list_platforms') return { platforms: accounts.listPlatformsForMcp() };
    if (name === 'save_account') {
      const { accountId, ...fields } = contracts.save_account.params.parse(args);
      if (accountId) {
        const saved = await accounts.patch(accountId, fields, checkDevice);
        checkDevice(saved.account.deviceId);
        return saved;
      }
      const created = await accounts.save(fields, checkDevice);
      const account = accounts.getForMcp(created.accountId);
      checkDevice(account.deviceId);
      return { ...created, account };
    }
    if (name === 'delete_account') return accounts.remove(args.accountId, { strict: true, checkDevice });
    if (name === 'update_device_context') return accounts.saveDeviceContext(args, checkDevice);
    if (name === 'save_sims') {
      await accounts.saveSims(args.deviceId, args.sims, checkDevice);
      return { deviceId: args.deviceId, saved: true };
    }
    const run = (name, input, mediaIds) => control.mcp(client, name, input, jobs,
      { allowWake: policy.level === 'control', mediaIds });
    if (name === 'prepare_media_upload') {
      checkDevice(args.deviceId);
      return uploads.prepare(client, contracts[name].params.parse(args));
    }
    if (name === 'upload_media_chunk') {
      checkDevice(args.deviceId);
      return uploads.chunk(client, contracts[name].params.parse(args));
    }
    if (name === 'send_media') {
      checkDevice(args.deviceId);
      const parsed = contracts[name].params.parse(args);
      const previous = jobs.findTransfer(client.grantId, args.deviceId, parsed.uploads);
      if (previous) return previous;
      return uploads.send(client, parsed, async files => {
        checkDevice(args.deviceId);
        return (await run(name, { deviceId: args.deviceId, files }, parsed.uploads)).jobId;
      });
    }
    // A reconnect may leave the old session holding the phone temporarily.
    // Reading a receipt needs the same grant and device, but no live lease.
    if (name === 'get_job' || name === 'retry_job') {
      checkDevice(args.deviceId);
      const job = jobs.getMcpJob(args.jobId, args.deviceId, client.grantId);
      if (name === 'get_job') return job;
      if (job.items.some(item => item.retryable) && !uploads.available(args.jobId)) {
        throw fault('UPLOAD_UNAVAILABLE', '请重新上传文件');
      }
    }
    if (name === 'list_devices') {
      const result = await run(name, args);
      return { devices: result.devices.filter(d => known.has(d.deviceId)).map(({ serial, capabilities, ...d }) =>
        ({ ...d, capabilities: [...capabilities, ...(capabilities.includes('send_media')
          ? ['prepare_media_upload', 'upload_media_chunk'] : [])].filter(action => names.includes(action)) })) };
    }
    if (name === 'list_accounts') {
      return { accounts: accounts.forMcp(args).filter(account => known.has(account.deviceId)) };
    }
    if (name === 'get_account' || name === 'launch_account') {
      let account;
      try { account = accounts.getForMcp(args.accountId); } catch { denied(); }
      if (!known.has(account.deviceId)) denied();
      if (name === 'get_account') return { account };
      if (args.deviceId !== account.deviceId || !account.packageName) denied();
      return run('launch_app', { deviceId: args.deviceId, packageName: account.packageName });
    }
    if (name === 'get_device_context') return accounts.deviceContextForMcp(args.deviceId);
    return run(name, args);
  }
  const holdsDevice = client => [...registry.devices.values()].some(device => device.owner === client);
  return { devices, disconnect, call, holdsDevice, uploads };
}

const text = obj => ({ type: 'text', text: JSON.stringify(obj) });
export function registerTools(server, client, agent, audit) {
  for (const name of permitted(client.policy)) {
    const tool = contracts[name];
    server.registerTool(name, { description: tool.description, inputSchema: tool.params,
      annotations: { readOnlyHint: Boolean(tool.read), destructiveHint: !tool.read, openWorldHint: !tool.read },
    }, async args => {
      let ok = false;
      try {
        if (client.destroyed) throw new Error();
        const result = await agent.call(client, name, args);
        if (client.destroyed) throw new Error();
        ok = true;
        if (name === 'get_screen') {
          const { pngBase64, ...meta } = result;
          return { content: [text(meta), { type: 'image', mimeType: 'image/png', data: pngBase64 }] };
        }
        return { content: [text(result)] };
      } catch (error) {
        // Host errors can contain file paths, device identifiers or raw ADB output.
        const code = ['DEVICE_BUSY', 'CONTROL_DENIED', 'SNAPSHOT_STALE', 'DEVICE_OFFLINE', 'SCREEN_ASLEEP',
          'SCREEN_LOCKED', 'DEVICE_LOCKED', 'SCREEN_UNAVAILABLE', 'DEVICE_NOT_FOUND', 'INVALID_ARGUMENT', 'UNSUPPORTED',
          'NOT_FOUND', 'INVALID_MEDIA', 'UPLOAD_LIMIT', 'UPLOAD_OFFSET', 'UPLOAD_UNAVAILABLE'].includes(error?.code)
          ? error.code : 'OPERATION_FAILED';
        const hints = {
          SNAPSHOT_STALE: '请重新调用 get_screen',
          NOT_FOUND: '找不到本次授权在该设备上的记录',
          INVALID_MEDIA: '检查格式、长度、SHA-256。一次发送一条 MP4 或一组图片',
          UPLOAD_UNAVAILABLE: '请核对上传标识、设备和授权。过期或中断时重新调用 prepare_media_upload',
          UPLOAD_OFFSET: '分块顺序有误，应使用上一次返回的 bytes 作为 offset',
          UPLOAD_LIMIT: '暂存区已满，请待先前任务完成后重试',
          DEVICE_BUSY: '设备正忙，请等待可用后重试，已上传的素材暂时保留',
        };
        return { isError: true, content: [text({ code, message: hints[code] ?? '操作未完成，请检查授权、设备状态或参数' })] };
      } finally {
        if (!client.destroyed) audit(name, client.policy.deviceIds.includes(args.deviceId) ? args.deviceId : null, ok);
      }
    });
  }
}
