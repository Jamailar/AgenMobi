import { PNG } from 'pngjs';
import { z } from 'zod';
import { simInput } from '../main/accounts.mjs';
import { accountSaveFields, id, internalPhoneTools, tools } from '../shared/contracts.mjs';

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
  get_ui_tree: { ...internalPhoneTools.get_ui_tree, read: true, description: '在 get_screen 后读取当前页面的可访问控件树和坐标。不会消费 snapshotId。' },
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
  if (policy.accounts) {
    names.push('list_accounts', 'get_account', 'get_device_context', 'list_platforms');
    if (policy.edit) names.push('save_account', 'delete_account', 'update_device_context', 'save_sims');
    if (policy.level === 'control') names.push('launch_account');
  }
  return names;
}

export function createPhoneAgent({ registry, control, accounts }) {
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
    const run = (name, input) => control.mcp(client, name, input, undefined,
      { internal: name === 'get_ui_tree', allowWake: policy.level === 'control' });
    if (name === 'list_devices') {
      const result = await run(name, args);
      return { devices: result.devices.filter(d => known.has(d.deviceId)).map(({ serial, capabilities, ...d }) =>
        ({ ...d, capabilities: capabilities.filter(action => names.includes(action)) })) };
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
  return { devices, disconnect, call, holdsDevice };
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
          'SCREEN_LOCKED', 'SCREEN_UNAVAILABLE', 'DEVICE_NOT_FOUND', 'INVALID_ARGUMENT', 'UNSUPPORTED'].includes(error?.code)
          ? error.code : 'OPERATION_FAILED';
        return { isError: true, content: [text({ code, message: code === 'SNAPSHOT_STALE' ? '请重新调用 get_screen' :
          '操作未完成，请检查授权、设备状态或参数' })] };
      } finally {
        if (!client.destroyed) audit(name, client.policy.deviceIds.includes(args.deviceId) ? args.deviceId : null, ok);
      }
    });
  }
}
