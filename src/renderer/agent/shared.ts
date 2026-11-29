import { getLocale, t } from '../i18n';
import type { AgentSchedule, AppState, DeviceAgentRun, DeviceAgentStatus } from '../types';
import { statusLabel } from '../text';

export function runStatusLabel(status: DeviceAgentStatus): string {
  return t(`agentRun.status.${status}`);
}

export function runLabel(run: DeviceAgentRun) {
  if (run.confirmation?.kind === 'question') return t('agentRun.label.question');
  if (run.confirmation?.kind === 'plan') return t('agentRun.label.plan');
  if (run.confirmation?.kind === 'action') return t('agentRun.label.action');
  if (run.status === 'succeeded' && run.result?.effect === 'video_prepared') return t('agentRun.label.videoPrepared');
  return runStatusLabel(run.status);
}

export function runTone(status?: DeviceAgentStatus) {
  if (status === 'succeeded') return 'tone-live';
  if (status === 'failed') return 'tone-danger';
  if (status === 'blocked' || status === 'unknown') return 'tone-warn';
  if (status === 'running') return 'tone-ai';
  return 'muted';
}

export function sourceLabel(source: DeviceAgentRun['source']): string {
  return t(`agentRun.source.${source}`);
}

export function weekdayShort(day: number): string {
  return t(`time.weekdayShort.${day as 0 | 1 | 2 | 3 | 4 | 5 | 6}`);
}

/** Monday-first order for pickers. */
export const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];

export function cadenceText(schedule: Pick<AgentSchedule, 'frequency' | 'time' | 'weekdays'>) {
  if (schedule.frequency === 'daily') return t('time.daily', { time: schedule.time });
  const days = [...(schedule.weekdays ?? [])].sort((a, b) => weekdayOrder.indexOf(a) - weekdayOrder.indexOf(b));
  if (days.length === 5 && days.every(day => day >= 1 && day <= 5)) return t('time.weekdays', { time: schedule.time });
  if (days.length === 2 && days.includes(0) && days.includes(6)) return t('time.weekends', { time: schedule.time });
  if (days.length === 7) return t('time.daily', { time: schedule.time });
  const formatted = days.map(day => weekdayShort(day)).join(t('time.weekdaySep'));
  return t('time.weekly', { days: formatted, time: schedule.time });
}

export function shortDateTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const loc = getLocale();
  const time = date.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return t('time.todayAt', { time });
  if (date.toDateString() === tomorrow.toDateString()) return t('time.tomorrowAt', { time });
  return `${date.toLocaleDateString(loc, { month: 'numeric', day: 'numeric' })} ${time}`;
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
    const reason = !online ? statusLabel(device.status)
      : device.control === 'group' ? t('agentRun.reasonSyncing') : device.control === 'busy' ? t('agentRun.reasonBusy')
        : device.control === 'taking_over' ? t('agentRun.reasonTakingOver') : busy.has(device.id) ? t('agentRun.reasonAiRunning') : undefined;
    return { id: device.id, name: device.name, kind: device.platform === 'ios' ? 'ios' : 'android', available: !reason, schedulable: true, reason };
  });
  const airplay = (state.airplayDevices ?? []).map<AgentTarget>(device => {
    const reason = device.status !== 'online' ? t('agentRun.reasonNotMirroring')
      : !device.paired || !device.verified || !device.pointerReady ? t('agentRun.reasonBtNotReady') : busy.has(device.id) ? t('agentRun.reasonAiRunning') : undefined;
    return { id: device.id, name: device.name, kind: 'airplay', available: !reason, schedulable: true, reason };
  });
  return [...devices, ...airplay];
}

export function deviceName(state: AppState, deviceId: string) {
  return state.devices.find(device => device.id === deviceId)?.name
    ?? state.airplayDevices?.find(device => device.id === deviceId)?.name ?? t('common.removedDevice');
}
