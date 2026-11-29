import { fault } from '../shared/contracts.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';

/** Structured first-party video runs address exactly one registered account on one phone. */
export function resolveVideoTask({ deviceIds = [], accountIds, variables }, accounts) {
  if (accountIds.length !== 1 || deviceIds.length > 1) throw fault('INVALID_ARGUMENT', '视频准备每次只接受一个小红书账号和一台手机');
  const account = accounts.find(item => item.accountId === accountIds[0]);
  if (!account?.deviceId || account.platform !== 'xiaohongshu') throw fault('INVALID_ARGUMENT', '请选择绑定手机的小红书账号');
  if (deviceIds.length && account.deviceId !== deviceIds[0]) throw fault('INVALID_ARGUMENT', '指定手机与小红书账号绑定的手机不一致');
  const names = [account.handle, account.name].filter(Boolean);
  if (variables?.账号 && !names.includes(variables.账号.trim())) throw fault('INVALID_ARGUMENT', '文案中的账号与指定账号不一致');
  return { deviceId: account.deviceId, account: account.name || account.handle, handle: account.handle, accountId: account.accountId };
}

/** Hash the material itself: a retry may use the same path with a different MP4. */
export async function videoRequestFingerprint({ files = [], attachments = [], variables = {}, message = '', urls = [], callbackUrl }, target) {
  const media = [];
  for (const path of files) {
    if (!isAbsolute(path)) throw fault('INVALID_ARGUMENT', '素材需要使用绝对路径');
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw fault('NOT_FOUND', '找不到视频素材文件');
    if (!info.size || info.size > 200 * 1024 * 1024) throw fault('INVALID_ARGUMENT', '素材文件须大于 0 且不超过 200 MB');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    media.push([basename(path), hash.digest('hex')]);
  }
  for (const item of attachments) {
    media.push([basename(item.name), createHash('sha256').update(Buffer.from(item.base64, 'base64')).digest('hex')]);
  }
  return createHash('sha256').update(JSON.stringify([target.deviceId, target.accountId, media,
    Object.keys(variables).sort().map(key => [key, variables[key]]), message, urls, callbackUrl ?? null,
    ...(target.operation ? [target.operation, target.workflowId, target.publicationId, target.xhsAccountId, target.requiredDeclaration] : [])])).digest('hex');
}

/**
 * Where an outside workflow run goes: the given devices, plus the devices the given accounts are on,
 * else the workflow's default devices. Account targets also get a note telling the AI which account to use.
 * `accounts` is the list_accounts view; `exists(deviceId)` says whether a device is still registered.
 */
export function resolveWorkflowTargets(workflow, { deviceIds, accountIds } = {}, { accounts = [], exists = () => true } = {}) {
  const notes = {};
  const targets = [...new Set(deviceIds ?? [])];
  for (const accountId of accountIds ?? []) {
    const account = accounts.find(item => item.accountId === accountId);
    if (!account) throw fault('NOT_FOUND', `找不到账号：${accountId}，用 list_accounts 查看`);
    if (!account.deviceId) throw fault('INVALID_ARGUMENT', `账号「${account.handle}」还没有绑定设备`);
    if (!targets.includes(account.deviceId)) targets.push(account.deviceId);
    const line = `${account.platformName ?? account.platform} 账号「${account.handle}」${account.name ? `（${account.name}）` : ''}`;
    notes[account.deviceId] = notes[account.deviceId]
      ? notes[account.deviceId].replace(/。操作前/, `、${line}。操作前`)
      : `目标账号：${line}。操作前核对当前登录的是这个账号，不是就停下说明。`;
  }
  if (!targets.length) targets.push(...(workflow.deviceIds ?? []).filter(exists));
  if (!targets.length) throw fault('INVALID_ARGUMENT', `工作流「${workflow.name}」没有默认设备，请传 deviceIds 或 accountIds`);
  return { deviceIds: targets, notes };
}
