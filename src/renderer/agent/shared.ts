import type { AgentSchedule, AppState, DeviceAgentRun, DeviceAgentStatus } from '../types';
import { statusText } from '../text';

export const runStatusText: Record<DeviceAgentStatus, string> = {
  queued: '排队中', running: '执行中', succeeded: '已完成', blocked: '需要处理', failed: '失败', cancelled: '已取消', unknown: '待核对',
};

export function runLabel(run: DeviceAgentRun) {
  if (run.confirmation?.kind === 'question') return '等待补充';
  if (run.confirmation?.kind === 'plan') return '等待批准';
  if (run.confirmation?.kind === 'action') return '等待处理';
  if (run.status === 'succeeded' && run.result?.effect === 'video_prepared') return '视频已准备';
  return runStatusText[run.status];
}

export function runTone(status?: DeviceAgentStatus) {
  if (status === 'succeeded') return 'tone-live';
  if (status === 'failed') return 'tone-danger';
  if (status === 'blocked' || status === 'unknown') return 'tone-warn';
  if (status === 'running') return 'tone-ai';
  return 'muted';
}

export const sourceText: Record<DeviceAgentRun['source'], string> = { chat: '对话', schedule: '定时', batch: '批量', external: '外部触发' };

export const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** Monday-first order for pickers. */
export const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];

export function cadenceText(schedule: Pick<AgentSchedule, 'frequency' | 'time' | 'weekdays'>) {
  if (schedule.frequency === 'daily') return `每天 ${schedule.time}`;
  const days = [...(schedule.weekdays ?? [])].sort((a, b) => weekdayOrder.indexOf(a) - weekdayOrder.indexOf(b));
  if (days.length === 5 && days.every(day => day >= 1 && day <= 5)) return `工作日 ${schedule.time}`;
  if (days.length === 2 && days.includes(0) && days.includes(6)) return `周末 ${schedule.time}`;
  if (days.length === 7) return `每天 ${schedule.time}`;
  return `每周${days.map(day => weekdayNames[day].slice(1)).join('、')} ${schedule.time}`;
}

export function shortDateTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return `今天 ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `明天 ${time}`;
  return `${date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} ${time}`;
}

export function isMac() { return navigator.platform.toLowerCase().includes('mac'); }

export interface AgentTarget {
  id: string;
  name: string;
  kind: 'android' | 'ios' | 'airplay';
  /** Can run an AI task right now. */
  available: boolean;
  /** Can hold a schedule (registered or an AirPlay card). */
  schedulable: boolean;
  reason?: string;
}

/** Every device the built-in agent can work on, with whether it is usable right now. */
export function agentTargets(state: AppState): AgentTarget[] {
  const busy = new Set(state.deviceAgent.runs.filter(run => run.status === 'running' || run.status === 'queued' || run.confirmation).map(run => run.deviceId));
  const devices = state.devices.filter(device => device.registered !== false).map<AgentTarget>(device => {
    const online = device.status === 'online';
    const reason = !online ? statusText[device.status]
      : device.control === 'group' ? '正在同步操作' : device.control === 'busy' ? '正在执行任务'
        : device.control === 'taking_over' ? '正在收回控制' : busy.has(device.id) ? 'AI 任务进行中' : undefined;
    return { id: device.id, name: device.name, kind: device.platform === 'ios' ? 'ios' : 'android', available: !reason, schedulable: true, reason };
  });
  const airplay = (state.airplayDevices ?? []).map<AgentTarget>(device => {
    const reason = device.status !== 'online' ? '未投屏'
      : !device.paired || !device.verified || !device.pointerReady ? '蓝牙控制未就绪' : busy.has(device.id) ? 'AI 任务进行中' : undefined;
    return { id: device.id, name: device.name, kind: 'airplay', available: !reason, schedulable: true, reason };
  });
  return [...devices, ...airplay];
}

export function deviceName(state: AppState, deviceId: string) {
  return state.devices.find(device => device.id === deviceId)?.name
    ?? state.airplayDevices?.find(device => device.id === deviceId)?.name ?? '已移除的设备';
}
