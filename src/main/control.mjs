import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fault, internalPhoneTools, screenshotDefaults, tools } from '../shared/contracts.mjs';
import { captureScreen, listLaunchableApps } from './adb.mjs';
import { launchApp } from './jobs.mjs';
import { ensureScreenReady } from './screen.mjs';
import { readAndroidUiTree } from './android-ui.mjs';

const sameSize = (a, b) => a?.width === b?.width && a?.height === b?.height;
const changedScreen = () => fault('SNAPSHOT_STALE', '画面已变化，请重新读屏');
const noPermission = () => fault('CONTROL_DENIED', '这台设备已被人工接管，请重新读屏');
const humanActive = () => fault('DEVICE_BUSY', '用户正在手动操作这台设备，请稍后再试');

// People and AI share the same right to drive a device. Whoever is acting holds it:
// after a person's last input, AI waits HUMAN_HOLD_MS before it may start; once AI holds
// the device, people must press 手动接管. An idle AI releases the device after
// its unused screenshot expires, or after the normal idle timeout.
export const HUMAN_HOLD_MS = 10_000;
export const AI_IDLE_MS = 30_000;
const SNAPSHOT_TTL_MS = 60_000;
const MAX_WAITERS_PER_DEVICE = 16;
const basicCapabilities = ['get_screen', 'tap', 'long_press', 'swipe', 'type_text', 'press_key', 'launch_app', 'list_apps'];
const androidCapabilities = [...basicCapabilities, 'get_ui_tree', 'send_media', 'send_images', 'get_job', 'retry_job'];

function mapPoint(x, y, from, to) {
  if (x < 0 || y < 0 || x >= from.width || y >= from.height) {
    throw fault('INVALID_ARGUMENT', `坐标 (${x}, ${y}) 超出画面，有效范围 x 为 0–${from.width - 1}，y 为 0–${from.height - 1}`);
  }
  return { x: Math.floor((x + 0.5) * to.width / from.width), y: Math.floor((y + 0.5) * to.height / from.height) };
}

/** Scale that keeps a screenshot inside what vision models read without resampling it again. */
export function screenshotSize(width, height, maxSize) {
  let scale = Math.min(1, (maxSize ?? screenshotDefaults.maxSize) / Math.max(width, height));
  if (maxSize === undefined) scale = Math.min(scale, Math.sqrt(screenshotDefaults.maxPixels / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function issueText(error) {
  const issue = error.issues?.[0];
  if (!issue) return '';
  return `：${issue.path.length ? issue.path.join('.') + ' ' : ''}${issue.message}`;
}

export function createControl({ devices, sessions, adbPath, changed, screenReady = ensureScreenReady,
  capture = captureScreen, resizePng = null, listApps = listLaunchableApps, readUiTree = readAndroidUiTree }) {
  let group = null;
  const waiters = new Map();

  function getDevice(id) {
    const device = devices.get(id);
    if (!device) throw fault('DEVICE_NOT_FOUND', '设备不存在');
    return device;
  }

  function requireOnline(device) {
    if (device.status !== 'online' || !device.row) throw fault('DEVICE_OFFLINE', '设备离线或尚未登记');
  }

  function removeWaiter(deviceId, waiter) {
    const queue = waiters.get(deviceId);
    if (!queue) return;
    const index = queue.indexOf(waiter);
    if (index !== -1) queue.splice(index, 1);
    clearTimeout(waiter.timer);
    if (!queue.length) waiters.delete(deviceId);
  }

  function rejectWaiters(deviceId, error) {
    const queue = waiters.get(deviceId);
    if (!queue?.length) return;
    waiters.delete(deviceId);
    for (const waiter of queue) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  function deviceFreeForAi(device, client) {
    return device.status === 'online' && Boolean(device.row) &&
      (!device.owner || device.owner === client) &&
      !device.busy && !device.gesture && !device.takingOver &&
      !group?.members.has(device.id) && !humanHolds(device);
  }

  function wakeWaiters(device) {
    const queue = waiters.get(device.id);
    if (!queue?.length) return;
    if (device.status !== 'online' || !device.row) {
      rejectWaiters(device.id, fault('DEVICE_OFFLINE', '设备离线或连接已变化'));
      return;
    }
    if (!deviceFreeForAi(device, null)) return;
    while (queue.length) {
      const waiter = queue.shift();
      clearTimeout(waiter.timer);
      if (waiter.client.destroyed) continue;
      if (!queue.length) waiters.delete(device.id);
      device.owner = waiter.client;
      scheduleRelease(device, waiter.client);
      sessions.sync(device);
      changed();
      waiter.resolve({ acquired: true, deviceId: device.id, waitedMs: Date.now() - waiter.startedAt });
      return;
    }
    waiters.delete(device.id);
  }

  function revoke(device, { rejectQueueError } = {}) {
    const lease = device.agentLease;
    device.agentLease = null;
    device.aiJobAbort?.abort();
    clearTimeout(device.aiIdleTimer);
    device.aiIdleTimer = null;
    device.permissionRevision++;
    device.owner = null;
    device.snapshot = null;
    device.takingOver = device.activeSource === 'ai';
    sessions.sync(device);
    changed();
    if (lease) {
      try { lease.onRevoked(); } catch (error) { console.error('Agent revocation callback failed:', error); }
    }
    if (rejectQueueError) rejectWaiters(device.id, rejectQueueError);
    else wakeWaiters(device);
  }

  function beginWrite(device) {
    device.writeRevision++;
    device.snapshot = null;
  }

  function enqueue(device, source, operation) {
    requireOnline(device);
    if (device.queued >= 24) throw fault('DEVICE_BUSY', '设备操作队列已满');
    const epoch = device.epoch;
    const deadline = Date.now() + 4500;
    device.queued++;
    const run = device.tail.then(async () => {
      requireOnline(device);
      if (device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化');
      if (Date.now() >= deadline) throw fault('DEVICE_BUSY', '等待设备操作超时');
      device.activeSource = source;
      if (source === 'human' || source === 'group') device.humanAt = Date.now();
      try { return await operation(); }
      finally {
        device.activeSource = null;
        if (device.takingOver) { device.takingOver = false; changed(); }
        if (!device.owner && !device.busy && !device.takingOver) wakeWaiters(device);
      }
    });
    device.tail = run.catch(() => {}).finally(() => { device.queued--; });
    return run;
  }

  function cancelGesture(device) {
    const gesture = device.gesture;
    if (!gesture) return;
    device.gesture = null;
    clearTimeout(gesture.timer);
    if (device.cast !== gesture.cast) return;
    const cancel = () => gesture.cast.session.pointer({ action: 'cancel', ...gesture.point });
    device.tail = device.tail.then(cancel).catch(() => {});
  }

  function stopGroup(owner) {
    if (owner && group?.owner !== owner) return;
    const previous = group;
    group = null;
    if (!previous) return;
    for (const id of previous.members.keys()) {
      const device = devices.get(id);
      if (device?.gesture?.group === previous) cancelGesture(device);
      if (device) sessions.sync(device);
    }
    changed();
    for (const id of previous.members.keys()) {
      const device = devices.get(id);
      if (device) wakeWaiters(device);
    }
  }

  function exclude(device, reason) {
    if (!group?.members.has(device.id)) return;
    if (group.leaderId === device.id) {
      device.error = '群控已结束：' + reason;
      stopGroup();
      return;
    }
    group.members.delete(device.id);
    group.excluded[device.id] = reason;
    cancelGesture(device);
    sessions.sync(device);
    changed();
  }

  function onGeometryChanged(device) {
    cancelGesture(device);
    exclude(device, '显示方向或尺寸已变化');
  }

  function onTransportChanged(device) {
    cancelGesture(device);
    exclude(device, '设备连接已变化');
    revoke(device, { rejectQueueError: fault('DEVICE_OFFLINE', '设备连接已变化') });
    device.geometryRevision++;
    device.rotation = null;
    device.size = null;
    device.error = undefined;
  }

  function humanCheck(device, expectedGroup) {
    requireOnline(device);
    if (device.owner || device.takingOver || device.busy) throw fault('DEVICE_BUSY', '设备由 AI 或维护任务占用');
    if (expectedGroup) {
      const member = expectedGroup.members.get(device.id);
      if (group !== expectedGroup || !member || member.epoch !== device.epoch ||
          member.geometryRevision !== device.geometryRevision || member.cast !== device.cast) {
        throw fault('DEVICE_BUSY', '设备已退出本轮群控');
      }
    } else if (group?.members.has(device.id)) throw fault('DEVICE_BUSY', '设备正在参与群控');
  }

  function checkAiPermission(device, client, revision) {
    requireOnline(device);
    if (client.destroyed || device.permissionRevision !== revision) throw noPermission();
    if (device.owner && device.owner !== client) throw fault('DEVICE_BUSY', '另一 MCP 会话正在控制此设备');
    if (!device.owner && (device.takingOver || humanHolds(device))) throw humanActive();
  }

  function aiCheck(device, client, revision) {
    checkAiPermission(device, client, revision);
    if (device.gesture || device.busy || group?.members.has(device.id)) throw fault('DEVICE_BUSY', '设备正在执行其他操作');
  }

  function humanHolds(device) {
    return Date.now() - (device.humanAt || 0) < HUMAN_HOLD_MS;
  }

  function scheduleRelease(device, client) {
    if (device.owner !== client || device.agentLease) return;
    const idleFor = device.snapshot ? Math.max(0, device.snapshot.expires - Date.now()) : AI_IDLE_MS;
    clearTimeout(device.aiIdleTimer);
    device.aiIdleTimer = setTimeout(() => {
      device.aiIdleTimer = null;
      if (device.owner === client && device.activeSource !== 'ai') revoke(device);
    }, idleFor);
    device.aiIdleTimer.unref?.();
  }

  function mode(device) {
    if (device.takingOver) return 'taking_over';
    if (device.busy && device.activeSource !== 'ai') return 'busy';
    if (group?.members.has(device.id)) return 'group';
    if (device.owner) return 'ai';
    return 'human';
  }

  async function startGroup({ groupId, leaderId, memberIds }, owner) {
    if (group) throw fault('DEVICE_BUSY', '请先停止当前群控');
    if (memberIds.length < 2 || !memberIds.includes(leaderId)) throw fault('INVALID_ARGUMENT', '请选择包含主控的至少两台设备');
    const members = new Map(await Promise.all(memberIds.map(async id => {
      const device = getDevice(id);
      humanCheck(device);
      const cast = await sessions.waitForCast(device, () => humanCheck(device));
      const geometry = await sessions.refreshGeometry(device);
      return [id, { cast, epoch: device.epoch, geometryRevision: geometry.revision }];
    })));
    if (group) throw fault('DEVICE_BUSY', '已有群控在运行');
    for (const [id, member] of members) {
      const device = getDevice(id);
      humanCheck(device);
      if (device.queued || device.gesture || device.cast !== member.cast || device.geometryRevision !== member.geometryRevision ||
          device.epoch !== member.epoch) throw fault('DEVICE_BUSY', device.record.name + ' 的画面或占用发生变化');
    }
    group = { owner, groupId, leaderId, members, excluded: {}, tail: Promise.resolve(), pending: 0 };
    changed();
  }

  function armGestureTimer(device, gesture) {
    clearTimeout(gesture.timer);
    gesture.timer = setTimeout(() => {
      if (device.gesture !== gesture) return;
      cancelGesture(device);
      if (gesture.group) exclude(device, '手势等待超时');
    }, 1800);
    gesture.timer.unref();
  }

  async function dispatchPointer(device, input, expectedGroup, ratio) {
    const source = expectedGroup ? 'group' : 'human';
    humanCheck(device, expectedGroup);
    return enqueue(device, source, async () => {
      humanCheck(device, expectedGroup);
      const check = () => humanCheck(device, expectedGroup);
      const cast = await sessions.waitForCast(device, check);
      const cachedGeometry = input.action === 'move' || expectedGroup?.leaderId === device.id;
      const geometry = cachedGeometry && device.size && device.rotation !== null
        ? { ...device.size, rotation: device.rotation, revision: device.geometryRevision }
        : await sessions.refreshGeometry(device);
      check();
      if (!ratio && (input.revision !== geometry.revision || input.rotation !== geometry.rotation || !sameSize(input, geometry))) {
        cancelGesture(device);
        throw changedScreen();
      }
      const point = ratio
        ? { x: Math.floor(ratio.x * geometry.width), y: Math.floor(ratio.y * geometry.height) }
        : mapPoint(input.x, input.y, input, geometry);
      if (input.action === 'down') {
        if (device.gesture) throw fault('DEVICE_BUSY', '已有触控手势');
        beginWrite(device);
        const gesture = { cast, point, group: expectedGroup, revision: geometry.revision };
        device.gesture = gesture;
        try {
          await cast.session.pointer({ action: 'down', ...point });
          if (device.gesture === gesture) armGestureTimer(device, gesture);
        } catch (error) {
          cancelGesture(device);
          throw error;
        }
      } else {
        const gesture = device.gesture;
        if (!gesture || gesture.cast !== cast || gesture.group !== expectedGroup || gesture.revision !== geometry.revision) {
          if (input.action === 'cancel' || input.action === 'up') return;
          throw changedScreen();
        }
        gesture.point = point;
        await cast.session.pointer({ action: input.action, ...point });
        if (input.action === 'move') {
          if (device.gesture === gesture) armGestureTimer(device, gesture);
        } else if (device.gesture === gesture) {
          clearTimeout(gesture.timer);
          device.gesture = null;
        }
      }
    });
  }

  async function groupOperation(device, operation, validateLeader = () => {}) {
    const selected = group?.members.has(device.id) ? group : null;
    if (!selected) return operation(device, null);
    if (selected.leaderId !== device.id) throw fault('DEVICE_BUSY', '请通过主控设备操作群组');
    if (selected.pending >= 16) throw fault('DEVICE_BUSY', '群控操作积压');
    selected.pending++;
    const run = selected.tail.then(async () => {
      humanCheck(device, selected);
      const geometry = await sessions.refreshGeometry(device);
      humanCheck(device, selected);
      validateLeader(geometry);
      const members = [...selected.members.keys()].map(getDevice);
      const results = await Promise.allSettled(members.map(async member => operation(member, selected)));
      for (let i = 0; i < members.length; i++) {
        if (results[i].status === 'rejected' && group === selected) exclude(members[i], results[i].reason.message);
      }
      const leaderResult = results[members.indexOf(device)];
      if (leaderResult.status === 'rejected') throw leaderResult.reason;
      return leaderResult.value;
    });
    selected.tail = run.catch(() => {}).finally(() => { selected.pending--; });
    return run;
  }

  function pointer(input) {
    const device = getDevice(input.deviceId);
    if (input.x >= input.width || input.y >= input.height) throw fault('INVALID_ARGUMENT', '坐标超出画面');
    const ratio = { x: (input.x + 0.5) / input.width, y: (input.y + 0.5) / input.height };
    return groupOperation(device, (member, expected) => dispatchPointer(member, input, expected, member === device ? null : ratio),
      geometry => {
        if (geometry.revision !== input.revision || geometry.rotation !== input.rotation || !sameSize(geometry, input)) {
          throw changedScreen();
        }
      });
  }

  function scroll(input) {
    const device = getDevice(input.deviceId);
    if (input.x >= input.width || input.y >= input.height) throw fault('INVALID_ARGUMENT', '坐标超出画面');
    const ratio = { x: (input.x + 0.5) / input.width, y: (input.y + 0.5) / input.height };
    return groupOperation(device, (member, expected) => {
      humanCheck(member, expected);
      return enqueue(member, expected ? 'group' : 'human', async () => {
        const check = () => humanCheck(member, expected);
        check();
        if (member.gesture) throw fault('DEVICE_BUSY', '请完成当前手势');
        const cast = await sessions.waitForCast(member, check);
        const geometry = member.size && member.rotation !== null
          ? { ...member.size, rotation: member.rotation, revision: member.geometryRevision }
          : await sessions.refreshGeometry(member);
        check();
        const leader = member === device;
        if (leader && (input.revision !== geometry.revision || input.rotation !== geometry.rotation || !sameSize(input, geometry))) {
          throw changedScreen();
        }
        const point = leader
          ? mapPoint(input.x, input.y, input, geometry)
          : { x: Math.floor(ratio.x * geometry.width), y: Math.floor(ratio.y * geometry.height) };
        beginWrite(member);
        return cast.session.scroll({ ...point, dx: input.dx, dy: input.dy });
      });
    });
  }

  function humanWrite(deviceId, operation, broadcast = false) {
    const device = getDevice(deviceId);
    const dispatch = (target, expected) => enqueue(target, expected ? 'group' : 'human', async () => {
      const check = () => humanCheck(target, expected);
      check();
      if (target.gesture) throw fault('DEVICE_BUSY', '请完成当前手势');
      const cast = await sessions.waitForCast(target, check);
      check();
      beginWrite(target);
      return operation(cast.session);
    });
    return broadcast ? groupOperation(device, dispatch) : dispatch(device, null);
  }

  function takeover(id) {
    const device = getDevice(id);
    exclude(device, '已人工接管');
    device.humanAt = Date.now();
    revoke(device, { rejectQueueError: fault('CONTROL_DENIED', '这台设备已被人工接管') });
  }

  function disconnect(client) {
    for (const [deviceId, queue] of [...waiters.entries()]) {
      for (const waiter of queue.filter(item => item.client === client)) {
        removeWaiter(deviceId, waiter);
        waiter.reject(fault('CONNECTION_LOST', '连接已断开'));
      }
    }
    for (const device of devices.values()) if (device.owner === client) revoke(device);
  }

  function reserveAgent(id, client, onRevoked, { allowIos = false } = {}) {
    const device = getDevice(id);
    if (!device.record.aliases) throw fault('DEVICE_NOT_FOUND', '请先登记设备');
    requireOnline(device);
    if (device.platform === 'ios' && !allowIos) throw fault('UNSUPPORTED', '内置发布 Agent 暂仅支持 Android 手机');
    if (!client || typeof client !== 'object' || client.destroyed || typeof onRevoked !== 'function') {
      throw fault('INVALID_ARGUMENT', '无效的应用内任务');
    }
    const permission = device.permissionRevision;
    const epoch = device.epoch;
    aiCheck(device, client, permission);
    if (device.owner || device.queued || device.activeSource || device.gesture || device.busy ||
        device.takingOver || group?.members.has(device.id)) {
      throw fault('DEVICE_BUSY', '设备正在执行其他操作');
    }
    clearTimeout(device.aiIdleTimer);
    device.aiIdleTimer = null;
    device.owner = client;
    device.agentLease = { onRevoked };
    sessions.sync(device);
    changed();
    return () => {
      checkAiPermission(device, client, permission);
      if (device.owner !== client || device.epoch !== epoch) throw noPermission();
    };
  }

  async function prepareScreen(device, check, recover = true) {
    const epoch = device.epoch;
    const verify = () => {
      check();
      if (device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化');
    };
    // iOS keeps the screen awake itself while streaming; there is no ADB power state to repair.
    if (device.platform === 'ios') {
      verify();
      return false;
    }
    try {
      const recovered = await screenReady({ adbPath, transportId: device.row.transportId, check: verify, recover });
      verify();
      if (recovered) beginWrite(device);
      return recovered;
    } catch (error) {
      if (device.epoch === epoch) device.snapshot = null;
      throw error;
    }
  }

  async function readScreen(device, check, allowWake) {
    await prepareScreen(device, check, allowWake);
    const cast = await sessions.waitForCast(device, check);
    const before = await sessions.refreshGeometry(device);
    const shot = device.platform === 'ios' ? await device.row.ios.screenshot() : await capture({ ...device.row, adbPath });
    const after = await sessions.refreshGeometry(device);
    await prepareScreen(device, check, false);
    if (cast !== device.cast || before.revision !== after.revision || !sameSize(before, after) ||
        Math.abs((shot.width / shot.height) / (after.width / after.height) - 1) > 0.025) {
      throw fault('SCREEN_UNAVAILABLE', '截图与控制画面的几何暂未对齐，请稍后重新获取画面');
    }
    return { cast, capture: shot, geometry: after };
  }

  async function swipe(cast, from, to, duration, check, checkScreen) {
    const steps = Math.max(2, Math.ceil(duration / 40));
    let point = from;
    await cast.session.pointer({ action: 'down', ...point });
    try {
      for (let i = 1; i < steps; i++) {
        await delay(duration / steps);
        check();
        point = { x: Math.round(from.x + (to.x - from.x) * i / steps), y: Math.round(from.y + (to.y - from.y) * i / steps) };
        await cast.session.pointer({ action: 'move', ...point });
      }
      await delay(duration / steps);
      check();
      await checkScreen();
      check();
      await cast.session.pointer({ action: 'up', ...to });
    } catch (error) {
      await cast.session.pointer({ action: 'cancel', ...point }).catch(() => {});
      throw error;
    }
  }

  function describe(device, client) {
    const online = device.status === 'online' && Boolean(device.row);
    const heldByOther = Boolean(device.owner && device.owner !== client);
    const queuedWaiters = waiters.get(device.id)?.length ?? 0;
    const unavailableReason = !online ? 'DEVICE_OFFLINE'
      : heldByOther || device.busy || device.gesture || group?.members.has(device.id) ||
        (!device.owner && (device.takingOver || humanHolds(device))) ? 'DEVICE_BUSY' : null;
    return {
      deviceId: device.id, name: device.record.name, platform: device.platform, model: device.record.model || '',
      osVersion: device.record.osVersion || '',
      manufacturer: device.record.manufacturer || '', androidVersion: device.record.androidVersion || '',
      status: device.status, connection: device.row?.connectionType ?? null, serial: device.row?.serial ?? null,
      rotation: device.rotation ?? null,
      controlledBy: device.owner ? (device.owner === client ? 'this_session' : 'another_session') : null,
      ...(queuedWaiters ? { queuedWaiters } : {}),
      aiAvailable: !unavailableReason, unavailableReason,
      capabilities: device.platform === 'ios' ? basicCapabilities : androidCapabilities,
    };
  }

  async function mcp(client, name, input, jobs, { internal = false, allowWake = true, mediaIds } = {}) {
    const contract = internal && Object.hasOwn(internalPhoneTools, name) ? internalPhoneTools[name]
      : Object.hasOwn(tools, name) ? tools[name] : undefined;
    if (!contract) throw fault('INVALID_ARGUMENT', '未知 MCP 工具：' + name);
    const parsed = contract.params.safeParse(input ?? {});
    if (!parsed.success) throw fault('INVALID_ARGUMENT', 'MCP 工具参数无效' + issueText(parsed.error));
    const args = parsed.data;
    if (name === 'list_devices') {
      return { devices: [...devices.values()].filter(device => device.record.aliases).map(device => describe(device, client)) };
    }
    const device = getDevice(args.deviceId);
    if (name === 'release_device') {
      if (device.owner === client && !device.agentLease) {
        revoke(device);
        return { released: true, deviceId: device.id };
      }
      return { released: false, deviceId: device.id, reason: device.owner ? 'HELD_BY_ANOTHER_SESSION' : 'NOT_HELD' };
    }
    if (name === 'acquire_device') {
      requireOnline(device);
      if (client.destroyed) throw noPermission();
      if (device.owner === client) {
        scheduleRelease(device, client);
        return { acquired: true, deviceId: device.id, waitedMs: 0 };
      }
      if (!device.owner && (device.takingOver || humanHolds(device))) throw humanActive();
      const queue = waiters.get(device.id) ?? [];
      if (deviceFreeForAi(device, client) && queue.length === 0) {
        device.owner = client;
        scheduleRelease(device, client);
        sessions.sync(device);
        changed();
        return { acquired: true, deviceId: device.id, waitedMs: 0 };
      }
      if (queue.length >= MAX_WAITERS_PER_DEVICE) throw fault('DEVICE_BUSY', '设备排队人数已满，请稍后再试');
      return new Promise((resolve, reject) => {
        const startedAt = Date.now();
        const waiter = { client, resolve, reject, startedAt, timer: null };
        waiter.timer = setTimeout(() => {
          removeWaiter(device.id, waiter);
          resolve({
            acquired: false, deviceId: device.id, reason: 'DEVICE_BUSY',
            controlledBy: device.owner ? 'another_session' : null,
            queuedWaiters: waiters.get(device.id)?.length ?? 0,
          });
        }, args.timeoutMs);
        queue.push(waiter);
        waiters.set(device.id, queue);
      });
    }
    const permission = device.permissionRevision;
    if (name === 'get_job') {
      checkAiPermission(device, client, permission);
      return jobs.getMcpJob(args.jobId, device.id, client.grantId);
    }
    const check = () => aiCheck(device, client, permission);
    check();
    if (name === 'send_images' || name === 'send_image_set' || name === 'send_media' || name === 'retry_job') {
      if (device.platform === 'ios') throw fault('UNSUPPORTED', 'iPhone 暂不支持批量传图到相册');
      if (name === 'send_media' && !internal) {
        const files = args.files;
        if (!files.every(path => isAbsolute(path)) ||
            !(files.length === 1 && /\.mp4$/i.test(files[0]) || files.every(path => /\.(png|jpe?g|webp)$/i.test(path)))) {
          throw fault('INVALID_ARGUMENT', '请提供这台电脑上的一个 MP4 或一组 PNG、JPEG、WebP 图片的绝对路径');
        }
      }
      if (name === 'retry_job') jobs.getMcpJob(args.jobId, device.id, client.grantId);
      device.owner = client;
      changed();
      const ai = { client, permission, epoch: device.epoch };
      const gate = (id, operation, options) => withDevice(id, operation, { ...options, ai });
      try {
        if (name === 'retry_job') {
          const retried = await jobs.retry(args.jobId, gate);
          return { jobId: args.jobId, retried };
        }
        const video = name === 'send_media' && /\.mp4$/i.test(args.files[0]);
        const transferKey = args.transferKey ?? (name === 'send_media' ? randomUUID() : undefined);
        const jobId = await jobs.run({ kind: video ? 'videos' : 'pictures',
          deviceIds: [device.id], files: args.files, transferKey, grantId: client.grantId, mediaIds }, gate);
        return { jobId };
      } finally { scheduleRelease(device, client); }
    }
    if (name === 'list_apps') {
      const apps = device.platform === 'ios'
        ? (await device.row.ios.listApps()).map(app => ({ packageName: app.bundleId, name: app.name, userApp: app.userApp }))
        : await listApps({ adbPath, transportId: device.row.transportId });
      check();
      return { deviceId: device.id, apps };
    }
    const work = enqueue(device, 'ai', async () => {
      check();
      if (name === 'get_screen' || name === 'launch_app') {
        device.owner = client;
        changed();
        if (name === 'launch_app') {
          const epoch = device.epoch;
          await prepareScreen(device, check);
          beginWrite(device);
          if (device.platform === 'ios') {
            const launched = await device.row.ios.launchApp(args.packageName);
            return { deviceId: device.id, packageName: launched.bundleId, requested: true };
          }
          const result = await launchApp({ ...device.row, adbPath, packageName: args.packageName,
            assertCurrent: () => {
              check();
              if (device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化');
            },
            beforeLaunch: () => prepareScreen(device, check, false),
          });
          return { deviceId: device.id, ...result };
        }
        device.snapshot = null;
        const { cast, capture: shot, geometry } = await readScreen(device, check, allowWake);
        let png = shot.png;
        let size = { width: shot.width, height: shot.height };
        const target = screenshotSize(shot.width, shot.height, args.maxSize);
        if (resizePng && (target.width !== shot.width || target.height !== shot.height)) {
          const resized = await resizePng(png, target);
          png = resized.png;
          size = { width: resized.width, height: resized.height };
        }
        if (png.length > 11 * 1024 * 1024) throw fault('SCREEN_UNAVAILABLE', '截图超出 MCP 大小上限，请用更小的 maxSize');
        check();
        const snapshotId = randomUUID();
        const expires = Date.now() + SNAPSHOT_TTL_MS;
        device.snapshot = {
          id: snapshotId, cast, geometry, epoch: device.epoch, writeRevision: device.writeRevision,
          permission, ...size, sourceWidth: shot.width, sourceHeight: shot.height, expires,
        };
        return { deviceId: device.id, snapshotId, rotation: geometry.rotation, ...size,
          screenWidth: shot.width, screenHeight: shot.height, scale: Number((size.width / shot.width).toFixed(4)),
          capturedAt: new Date().toISOString(), expiresAt: new Date(expires).toISOString(),
          pngBase64: png.toString('base64') };
      }

      if (device.owner !== client) throw fault('SNAPSHOT_STALE', '本会话尚未占用此设备，请先调用 get_screen');
      const keyOnly = (name === 'type_text' || name === 'press_key') && args.snapshotId === undefined;
      if (keyOnly) {
        // Non-positional input only needs this session to hold the device; it still consumes any snapshot.
        if (device.gesture) throw fault('DEVICE_BUSY', '设备正在执行手势');
        const cast = await sessions.waitForCast(device, check);
        await prepareScreen(device, check);
        check();
        beginWrite(device);
        if (name === 'type_text') return { deviceId: device.id, ...await cast.session.paste(args.text) };
        await cast.session.pressKey(args.key);
        return { deviceId: device.id, dispatched: true, key: args.key };
      }

      const screen = device.snapshot;
      if (!screen || screen.id !== args.snapshotId) throw changedScreen();
      const geometry = await sessions.refreshGeometry(device);
      const valid = () => {
        check();
        if (device.cast !== screen.cast || device.epoch !== screen.epoch || permission !== screen.permission ||
            screen.geometry.revision !== device.geometryRevision || Date.now() >= screen.expires) throw changedScreen();
      };
      valid();
      if (await prepareScreen(device, valid, name !== 'get_ui_tree')) throw changedScreen();
      valid();
      if (device.snapshot !== screen || device.writeRevision !== screen.writeRevision) throw changedScreen();

      if (name === 'get_ui_tree') {
        if (device.platform === 'ios') throw fault('UNSUPPORTED', 'iPhone 暂不支持页面结构读取');
        const tree = await readUiTree({ adbPath, transportId: device.row.transportId,
          width: screen.width, height: screen.height,
          sourceWidth: screen.sourceWidth, sourceHeight: screen.sourceHeight,
          rotation: screen.geometry.rotation, check: valid });
        valid();
        if (device.snapshot !== screen || device.writeRevision !== screen.writeRevision) throw changedScreen();
        return { deviceId: device.id, snapshotId: screen.id, ...tree };
      }

      if (name === 'tap') {
        const point = mapPoint(args.x, args.y, screen, geometry);
        beginWrite(device);
        await screen.cast.session.tap(point);
      } else if (name === 'swipe' || name === 'long_press') {
        const from = name === 'swipe' ? mapPoint(args.fromX, args.fromY, screen, geometry) : mapPoint(args.x, args.y, screen, geometry);
        const to = name === 'swipe' ? mapPoint(args.toX, args.toY, screen, geometry) : from;
        beginWrite(device);
        await swipe(screen.cast, from, to, args.durationMs, valid, () => prepareScreen(device, valid, false));
      } else if (name === 'type_text') {
        beginWrite(device);
        return { deviceId: device.id, ...await screen.cast.session.paste(args.text) };
      } else if (name === 'press_key') {
        beginWrite(device);
        await screen.cast.session.pressKey(args.key);
      }
      return { deviceId: device.id, dispatched: true };
    });
    work.finally(() => scheduleRelease(device, client)).catch(() => {});
    return work;
  }

  function withDevice(id, operation, { readOnly = false, ai } = {}) {
    const device = getDevice(id);
    const epoch = ai?.epoch ?? device.epoch;
    const assertCurrent = () => {
      requireOnline(device);
      if (device.epoch !== epoch) throw fault('DEVICE_OFFLINE', '设备连接已变化');
      if (ai) checkAiPermission(device, ai.client, ai.permission);
    };
    const check = () => {
      if (ai) {
        assertCurrent();
        aiCheck(device, ai.client, ai.permission);
      } else if (!readOnly) humanCheck(device);
    };
    check();
    const work = enqueue(device, ai ? 'ai' : 'job', async () => {
      check();
      if (device.gesture) throw fault('DEVICE_BUSY', '设备正在执行手势');
      const abort = ai ? new AbortController() : undefined;
      device.aiJobAbort = abort;
      device.busy = true;
      if (!readOnly) beginWrite(device);
      changed();
      try { return await operation({ ...device.row, assertCurrent, signal: abort?.signal }); }
      finally { device.aiJobAbort = undefined; device.busy = false; changed(); wakeWaiters(device); }
    });
    if (ai) work.finally(() => scheduleRelease(device, ai.client)).catch(() => {});
    return work;
  }

  function groupState() {
    if (!group) return null;
    return { groupId: group.groupId, leaderId: group.leaderId, memberIds: [...group.members.keys()], excluded: group.excluded };
  }

  return {
    getDevice, mode, takeover, disconnect, reserveAgent, mcp, pointer, scroll, withDevice, startGroup, stopGroup,
    onGeometryChanged, onTransportChanged, groupState, inGroup: device => group?.members.has(device.id),
    paste: ({ deviceId, text }) => humanWrite(deviceId, session => session.paste(text)),
    async setClipboard({ deviceId, text }) {
      const device = devices.get(deviceId);
      if (!device || device.platform !== 'android' || device.status !== 'online' || !device.cast?.session?.setClipboard) {
        return { status: 'skipped' };
      }
      if (device.owner || device.takingOver || device.busy || device.gesture) return { status: 'skipped' };
      if (group?.members.has(device.id) && group.leaderId !== device.id) return { status: 'skipped' };
      return device.cast.session.setClipboard(text);
    },
    typeText: ({ deviceId, text }) => humanWrite(deviceId, session => session.typeText ? session.typeText(text) : session.paste(text), true),
    pressKey: ({ deviceId, key, shift }) => humanWrite(deviceId, session => shift ? session.pressKey(key, { shift: true }) : session.pressKey(key), true),
  };
}
