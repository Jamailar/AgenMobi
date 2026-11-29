import type { ControlStatus, Device, DeviceStatus, JobKind, JobStatus, QrPairStatus } from './types';

export const statusText: Record<DeviceStatus, string> = {
  online: '在线', offline: '离线', unauthorized: '等待授权', pending: '待确认', preparing: '正在准备', unsupported: '系统版本不支持',
};

export const controlText: Record<ControlStatus, string> = {
  human: '人工', ready: '可用', ai: 'AI 控制中', group: '群控中', busy: '任务占用', taking_over: '正在接管',
};

export const jobText: Record<JobStatus, string> = {
  queued: '等待', running: '执行中', succeeded: '完成', failed: '失败', unknown: '结果未知', cancelled: '已取消',
};

export const jobName: Record<JobKind, string> = {
  pictures: '发送图片', videos: '发送视频', install: '安装 APK', launch: '打开应用', screenshot: '截图',
};

export const qrStatusText: Record<QrPairStatus, string> = {
  waiting: '用手机扫码', pairing: '正在配对', connecting: '正在连接', connected: '已连接', paired: '已配对', error: '配对失败',
};

export const connectionText = { usb: 'USB', wifi: 'Wi‑Fi', other: 'ADB' } as const;

export function deviceSubtitle(device: Device) {
  if (device.platform === 'ios') return [device.model || 'iPhone', device.osVersion && `iOS ${device.osVersion}`].filter(Boolean).join(' · ');
  const parts = [device.manufacturer && device.model && !device.model.toLowerCase().startsWith(device.manufacturer.toLowerCase())
    ? `${device.manufacturer} ${device.model}` : device.model || device.manufacturer];
  if (device.androidVersion) parts.push(`Android ${device.androidVersion}`);
  return parts.filter(Boolean).join(' · ') || '安卓设备';
}

export function messageOf(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  // Electron prefixes IPC errors with the channel name.
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function timeAgo(iso: string, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return '刚刚';
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

export function simText(sim: { slot: number; carrier: string; number: string }) {
  return [`卡 ${sim.slot}`, sim.carrier, sim.number].filter(Boolean).join(' · ');
}

/** Offline phones can be removed; an online Wi‑Fi phone is disconnected first. A cable has to be unplugged. */
export function canRemove(device: Device) {
  return device.status !== 'online' && !device.connection || (device.platform !== 'ios' && device.connection === 'wifi');
}
