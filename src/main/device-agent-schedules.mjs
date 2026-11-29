import { randomUUID } from 'node:crypto';
import { fillTemplate, MAX_STEPS, templateVariables, workflowText } from '../shared/agent-template.mjs';
import { xhsVideoPreset } from './xhs-video-preset.mjs';
import { prepareWorkflowPrompt } from './xhs-declaration.mjs';
import { resolveXhsVideoRoute } from './xhs-video-route.mjs';

const POLL_MS = 15_000;
const LATE_MS = 60_000;
const terminal = new Set(['succeeded', 'blocked', 'failed', 'cancelled', 'unknown']);
const blockedCodes = new Set(['DEVICE_BUSY', 'DEVICE_OFFLINE', 'DEVICE_NOT_FOUND', 'CONTROL_DENIED', 'NO_PERMISSION', 'UNSUPPORTED']);
const fault = (code, message) => Object.assign(new Error(message), { code });

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw fault('INVALID_ARGUMENT', `${label}不能为空，且最多 ${max} 个字符`);
  }
  return value.trim();
}

/** Weekly schedules store a set of days; files written before 0.2.5 hold a single `weekday`. */
export function scheduleWeekdays(schedule) {
  if (Array.isArray(schedule.weekdays) && schedule.weekdays.length) return [...new Set(schedule.weekdays)].sort((a, b) => a - b);
  return Number.isInteger(schedule.weekday) ? [schedule.weekday] : [];
}

/** Steps as stored: trimmed titles, optional detail, empty ones dropped. */
export function cleanSteps(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_STEPS) throw fault('INVALID_ARGUMENT', `步骤最多 ${MAX_STEPS} 个`);
  return input.map(step => {
    const title = typeof step?.title === 'string' ? step.title.trim() : '';
    const detail = typeof step?.detail === 'string' ? step.detail.trim() : '';
    if (title.length > 60 || detail.length > 400) throw fault('INVALID_ARGUMENT', '步骤标题最多 60 字，说明最多 400 字');
    if (!title && detail) throw fault('INVALID_ARGUMENT', '每个步骤都需要标题');
    return title ? { title, ...(detail ? { detail } : {}) } : null;
  }).filter(Boolean);
}

function cleanVariables(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw fault('INVALID_ARGUMENT', '变量无效');
  const values = {};
  for (const [name, value] of Object.entries(input)) {
    if (typeof value !== 'string' || value.length > 500 || !name.trim() || name.length > 40) throw fault('INVALID_ARGUMENT', '变量无效');
    if (value.trim()) values[name] = value.trim();
  }
  return Object.keys(values).length ? values : undefined;
}

// Dates deliberately use the computer's local timezone. Constructing each local
// day separately avoids a 24-hour interval drifting at DST boundaries. A missing
// spring-forward time is skipped; a repeated fall-back time executes only once.
export function nextDeviceAgentRun(schedule, after) {
  const [hour, minute] = schedule.time.split(':').map(Number);
  const days = scheduleWeekdays(schedule);
  if (schedule.frequency === 'weekly' && !days.length) throw fault('INVALID_ARGUMENT', '请选择至少一天');
  for (let offset = 0; offset < 15; offset++) {
    const date = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, hour, minute, 0, 0);
    if (date.getHours() !== hour || date.getMinutes() !== minute) continue;
    if (schedule.frequency === 'weekly' && !days.includes(date.getDay())) continue;
    if (date > after) return date.toISOString();
  }
  throw fault('INVALID_ARGUMENT', '无法计算下一次执行时间');
}

export function createDeviceAgentSchedules({ store, changed = () => {}, start, eligible, now = () => new Date() }) {
  let timer;
  let stopped = true;
  let checking;
  const activeDevices = new Set();
  const templates = () => {
    const { deviceAgentTemplates = [], xhsVideoPresetRemoved } = store.read();
    return xhsVideoPresetRemoved ? deviceAgentTemplates : [xhsVideoPreset, ...deviceAgentTemplates];
  };
  const schedules = () => store.read().deviceAgentSchedules ?? [];
  const notify = () => { try { changed(); } catch { /* Persisted state is authoritative. */ } };

  function publicTemplate(item) {
    const { id, name, prompt = '', steps = [], description = '', pinned = false, approval = 'auto', createdAt, updatedAt, lastUsedAt, useCount = 0,
      deviceIds = [], externalApproval = false, builtIn = false } = item;
    return { id, name, prompt, steps: structuredClone(steps), description, pinned, approval, createdAt, updatedAt, lastUsedAt, useCount,
      deviceIds: [...deviceIds], externalApproval, ...(builtIn ? { builtIn } : {}),
      variables: templateVariables(workflowText(item)) };
  }

  function state() {
    return {
      templates: templates().map(publicTemplate),
      schedules: schedules().map(({ runId, weekday, ...schedule }) => ({
        ...structuredClone(schedule), ...(schedule.frequency === 'weekly' ? { weekdays: scheduleWeekdays({ ...schedule, weekday }) } : {}),
      })),
    };
  }

  function template(id) {
    const item = templates().find(entry => entry.id === id);
    if (!item) throw fault('NOT_FOUND', '找不到工作流');
    return publicTemplate(item);
  }

  /** Finds a workflow by id, or by exact (then unique partial) name — outside callers and the AI often know only the name. */
  function findTemplate(ref) {
    const key = String(ref ?? '').trim();
    if (!key) throw fault('INVALID_ARGUMENT', '请指定工作流');
    const list = templates();
    const exact = list.find(item => item.id === key) ?? list.find(item => item.name === key);
    if (exact) return publicTemplate(exact);
    const named = list.filter(item => item.name.toLowerCase().includes(key.toLowerCase()));
    const saved = named.filter(item => !item.builtIn);
    const partial = saved.length ? saved : named;
    if (partial.length === 1) return publicTemplate(partial[0]);
    if (partial.length > 1) throw fault('INVALID_ARGUMENT', `有多个工作流匹配「${key}」：${partial.map(item => item.name).join('、')}`);
    throw fault('NOT_FOUND', `找不到工作流「${key}」`);
  }

  async function saveTemplate(input) {
    if (input.id === xhsVideoPreset.id) throw fault('INVALID_ARGUMENT', '内置工作流可以直接运行');
    const name = text(input.name, '工作流名称', 100);
    const id = input.id || randomUUID();
    const previous = input.id ? templates().find(item => item.id === id) : undefined;
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : previous?.prompt ?? '';
    const steps = input.steps === undefined ? previous?.steps ?? [] : cleanSteps(input.steps);
    if (prompt.length > 16_000) throw fault('INVALID_ARGUMENT', '说明最多 16000 个字符');
    if (!prompt && !steps.length) throw fault('INVALID_ARGUMENT', '请填写说明或至少一个步骤');
    if (workflowText({ prompt, steps }).length > 8000) throw fault('INVALID_ARGUMENT', '说明和步骤合计最多 8000 个字符');
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 200) : undefined;
    const at = now().toISOString();
    await store.update(draft => {
      const list = draft.deviceAgentTemplates ??= [];
      const existing = list.find(item => item.id === id);
      if (input.id && !existing) throw fault('NOT_FOUND', '找不到工作流');
      const patch = { name, prompt, steps, updatedAt: at,
        ...(description !== undefined ? { description } : {}), ...(typeof input.pinned === 'boolean' ? { pinned: input.pinned } : {}),
        ...(['auto', 'before_phone'].includes(input.approval) ? { approval: input.approval } : {}),
        ...(Array.isArray(input.deviceIds) ? { deviceIds: [...new Set(input.deviceIds.filter(item => typeof item === 'string' && item))].slice(0, 64) } : {}),
        ...(typeof input.externalApproval === 'boolean' ? { externalApproval: input.externalApproval } : {}) };
      if (existing) Object.assign(existing, patch);
      else list.push({ id, createdAt: at, useCount: 0, ...patch });
    });
    notify();
    return template(id);
  }

  async function markTemplateUsed(id, count = 1) {
    if (!id || count < 1) return;
    try {
      await store.update(draft => {
        const item = (draft.deviceAgentTemplates ?? []).find(entry => entry.id === id);
        if (!item) return;
        item.useCount = (item.useCount ?? 0) + count;
        item.lastUsedAt = now().toISOString();
      });
      notify();
    } catch (error) {
      // Usage counters are a convenience; never fail a run because of them.
      console.error('Could not record template use:', error?.code ?? error?.name);
    }
  }

  async function deleteTemplate(id) {
    await store.update(draft => {
      if (id === xhsVideoPreset.id) draft.xhsVideoPresetRemoved = true;
      else draft.deviceAgentTemplates = (draft.deviceAgentTemplates ?? []).filter(item => item.id !== id);
      draft.deviceAgentSchedules = (draft.deviceAgentSchedules ?? []).filter(item => item.templateId !== id);
    });
    notify();
    return state();
  }

  async function saveSchedule(input) {
    const deviceId = text(input.deviceId, '设备', 300);
    const templateId = text(input.templateId, '工作流', 300);
    if (!['daily', 'weekly'].includes(input.frequency) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) {
      throw fault('INVALID_ARGUMENT', '请选择每天或每周，并填写有效的本地时间');
    }
    const days = input.frequency === 'weekly' ? scheduleWeekdays(input) : [];
    if (input.frequency === 'weekly' && (!days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6))) {
      throw fault('INVALID_ARGUMENT', '请选择有效的星期');
    }
    if (typeof input.enabled !== 'boolean') throw fault('INVALID_ARGUMENT', '请指定计划是否启用');
    const variables = cleanVariables(input.variables);
    if (eligible && await eligible(deviceId) === false) throw fault('INVALID_ARGUMENT', '此设备不支持定时 Agent 任务');
    const id = input.id || randomUUID();
    await store.update(draft => {
      if (!draft.devices.some(item => item.id === deviceId) && !(draft.airplaySlots ?? []).some(item => item.id === deviceId)) {
        throw fault('DEVICE_NOT_FOUND', '设备不存在');
      }
      const owner = (draft.deviceAgentTemplates ?? []).find(item => item.id === templateId);
      if (!owner) throw fault('NOT_FOUND', '找不到工作流');
      const { missing } = fillTemplate(workflowText(owner), variables);
      if (missing.length) throw fault('INVALID_ARGUMENT', `请填写变量：${missing.join('、')}`);
      const list = draft.deviceAgentSchedules ??= [];
      const existing = list.find(item => item.id === id);
      if (input.id && !existing) throw fault('NOT_FOUND', '找不到定时计划');
      if (existing && existing.deviceId !== deviceId) throw fault('INVALID_ARGUMENT', '定时任务不能更换目标设备');
      const schedule = { ...existing, id, deviceId, templateId, frequency: input.frequency, time: input.time, enabled: input.enabled };
      delete schedule.weekday;
      if (input.frequency === 'weekly') schedule.weekdays = days;
      else delete schedule.weekdays;
      if (variables) schedule.variables = variables;
      else delete schedule.variables;
      if (!existing) schedule.createdAt = now().toISOString();
      if (schedule.enabled) schedule.nextRunAt = nextDeviceAgentRun(schedule, now());
      else delete schedule.nextRunAt;
      if (existing) list[list.indexOf(existing)] = schedule;
      else list.push(schedule);
    });
    notify();
    return state().schedules.find(item => item.id === id);
  }

  async function deleteSchedule(id) {
    await store.update(draft => {
      draft.deviceAgentSchedules = (draft.deviceAgentSchedules ?? []).filter(item => item.id !== id);
    });
    notify();
    return state();
  }

  async function removeDevice(deviceId) {
    await store.update(draft => {
      draft.deviceAgentSchedules = (draft.deviceAgentSchedules ?? []).filter(item => item.deviceId !== deviceId);
      for (const item of draft.deviceAgentTemplates ?? []) {
        if (item.deviceIds?.includes(deviceId)) item.deviceIds = item.deviceIds.filter(other => other !== deviceId);
      }
    });
    notify();
  }

  async function execute(claim) {
    let result;
    try {
      result = await start({ deviceId: claim.deviceId, prompt: claim.prompt, source: 'schedule',
        declaration: claim.declaration, templateId: claim.templateId, scheduleId: claim.id });
      if (!terminal.has(result?.status)) result = { status: 'unknown', message: '未收到明确的任务结果，请核对设备后再启用计划。' };
    } catch (error) {
      // The injected runner rejects only before dispatch; execution failures
      // resolve to a final task result, including unknown after uncertain writes.
      result = { status: blockedCodes.has(error?.code) ? 'blocked' : 'failed', message: error?.message || '任务未能启动' };
    }
    try {
      await store.update(draft => {
        const schedule = (draft.deviceAgentSchedules ?? []).find(item => item.id === claim.id && item.runId === claim.runId);
        if (!schedule) return; // Deleted schedules never reappear after a run.
        schedule.lastStatus = result.status;
        schedule.lastMessage = String(result.message || '').slice(0, 4_000);
        delete schedule.runId;
        if (result.status === 'unknown') {
          schedule.enabled = false;
          delete schedule.nextRunAt;
        }
      });
      notify();
    } catch (error) {
      // Keep the device excluded if the terminal result cannot be persisted.
      // The durable running claim will be paused as unknown on next startup.
      console.error('Could not save scheduled Agent result:', error?.code ?? error?.name);
      return;
    }
    activeDevices.delete(claim.deviceId);
    void markTemplateUsed(claim.templateId);
  }

  /** Marks a schedule as running inside a store draft. Returns the claim, or a reason it cannot run. */
  function claimIn(draft, schedule, at) {
    if (schedule.lastStatus === 'running' || activeDevices.has(schedule.deviceId)) return { busy: true };
    const owner = (draft.deviceAgentTemplates ?? []).find(item => item.id === schedule.templateId);
    if (!owner) return { error: '工作流已删除，计划已停用。', disable: true };
    const { missing } = fillTemplate(workflowText(owner), schedule.variables);
    if (missing.length) return { error: `变量缺少：${missing.join('、')}。请编辑计划后再启用。`, disable: true };
    let prepared;
    try {
      resolveXhsVideoRoute({ templateId: owner.id, workflowTemplate: owner });
      prepared = prepareWorkflowPrompt(owner, { variables: schedule.variables });
    }
    catch (error) {
      if (error?.code !== 'INVALID_ARGUMENT') throw error;
      return { error: error.message, disable: true };
    }
    schedule.runId = randomUUID();
    schedule.lastRunAt = at.toISOString();
    schedule.lastStatus = 'running';
    schedule.lastMessage = '定时任务正在运行';
    return { claim: { id: schedule.id, runId: schedule.runId, deviceId: schedule.deviceId, templateId: owner.id, ...prepared } };
  }

  function launch(claim) {
    activeDevices.add(claim.deviceId);
    void execute(claim);
  }

  async function checkDue() {
    for (const snapshot of schedules()) {
      if (stopped) break;
      const at = now();
      if (!snapshot.enabled || !snapshot.nextRunAt || Date.parse(snapshot.nextRunAt) > at.getTime()) continue;
      let claim;
      await store.update(draft => {
        const schedule = (draft.deviceAgentSchedules ?? []).find(item => item.id === snapshot.id);
        if (stopped || !schedule?.enabled || schedule.nextRunAt !== snapshot.nextRunAt) return;
        const late = at.getTime() - Date.parse(schedule.nextRunAt);
        // Advance and persist the occurrence before any device work. Restarts,
        // a sleeping computer and a busy device never create a catch-up queue.
        schedule.nextRunAt = nextDeviceAgentRun(schedule, at);
        if (late > LATE_MS) {
          if (schedule.lastStatus !== 'running') {
            schedule.lastStatus = 'blocked';
            schedule.lastMessage = '应用休眠或未及时运行，已跳过此次计划。';
          }
          return;
        }
        const result = claimIn(draft, schedule, at);
        if (result.busy) {
          if (schedule.lastStatus !== 'running') {
            schedule.lastStatus = 'blocked';
            schedule.lastMessage = '设备上已有定时任务运行，已跳过此次计划。';
            schedule.lastRunAt = at.toISOString();
          }
          return;
        }
        if (result.error) {
          if (result.disable) { schedule.enabled = false; delete schedule.nextRunAt; }
          schedule.lastStatus = 'blocked';
          schedule.lastMessage = result.error;
          return;
        }
        claim = result.claim;
      });
      notify();
      if (claim) launch(claim);
    }
  }

  /** Runs a schedule once, now, without moving its next regular occurrence. */
  async function runNow(id) {
    if (stopped) throw fault('APP_CLOSING', 'AgenMobi 正在退出');
    let claim;
    let failure;
    await store.update(draft => {
      const schedule = (draft.deviceAgentSchedules ?? []).find(item => item.id === id);
      if (!schedule) throw fault('NOT_FOUND', '找不到定时计划');
      const result = claimIn(draft, schedule, now());
      if (result.busy) failure = fault('DEVICE_BUSY', '这台设备上的计划正在运行');
      else if (result.error) failure = fault('INVALID_ARGUMENT', result.error);
      else claim = result.claim;
    });
    if (failure) throw failure;
    notify();
    launch(claim);
  }

  function tick() {
    if (stopped || checking) return;
    checking = checkDue().catch(error => {
      console.error('Could not check Agent schedules:', error?.code ?? error?.name);
    }).finally(() => { checking = undefined; });
  }

  async function init() {
    if (!stopped) return;
    const at = now();
    await store.update(draft => {
      for (const schedule of draft.deviceAgentSchedules ?? []) {
        if (schedule.lastStatus === 'running') {
          schedule.lastStatus = 'unknown';
          schedule.lastMessage = '应用在任务期间退出，计划已停用。请核对设备上的结果后再启用。';
          schedule.enabled = false;
          delete schedule.runId;
        }
        // Migrate the single-day weekly format.
        if (schedule.frequency === 'weekly' && !Array.isArray(schedule.weekdays)) {
          schedule.weekdays = scheduleWeekdays(schedule);
        }
        delete schedule.weekday;
        // Always start from a future occurrence, including the first launch
        // after downtime. Never replay a previously persisted pending time.
        const lastRun = Date.parse(schedule.lastRunAt);
        const after = Number.isFinite(lastRun) && lastRun > at.getTime() ? new Date(lastRun) : at;
        if (schedule.enabled) schedule.nextRunAt = nextDeviceAgentRun(schedule, after);
        else delete schedule.nextRunAt;
      }
    });
    stopped = false;
    timer = setInterval(tick, POLL_MS);
    timer.unref?.();
    notify();
  }

  async function stop() {
    stopped = true;
    clearInterval(timer);
    await checking;
    // The owner stops the injected runner separately. Waiting here for device
    // work would deadlock shutdown if the runner is stopped after this module.
  }

  return { state, template, findTemplate, saveTemplate, markTemplateUsed, deleteTemplate, saveSchedule, deleteSchedule, runNow, removeDevice, init, stop };
}
