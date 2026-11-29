import { getLocale, t } from './i18n';
import type { ControlStatus, Device, DeviceStatus, JobKind, JobStatus, QrPairStatus } from './types';

export function statusLabel(status: DeviceStatus): string {
  return t(`status.${status}`);
}

export function controlLabel(status: ControlStatus): string {
  return t(`control.${status}`);
}

export function jobStatusLabel(status: JobStatus): string {
  return t(`job.status.${status}`);
}

export function jobKindLabel(kind: JobKind): string {
  return t(`job.kind.${kind}`);
}

export function qrStatusLabel(status: QrPairStatus): string {
  return t(`qr.${status}`);
}

export const connectionText = { usb: 'USB', wifi: 'Wi‑Fi', other: 'ADB' } as const;

export function deviceSubtitle(device: Device) {
  if (device.platform === 'ios') return [device.model || 'iPhone', device.osVersion && `iOS ${device.osVersion}`].filter(Boolean).join(' · ');
  const parts = [device.manufacturer && device.model && !device.model.toLowerCase().startsWith(device.manufacturer.toLowerCase())
    ? `${device.manufacturer} ${device.model}` : device.model || device.manufacturer];
  if (device.androidVersion) parts.push(`Android ${device.androidVersion}`);
  return parts.filter(Boolean).join(' · ') || t('detail.androidFallback');
}

export function messageOf(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  // Electron prefixes IPC errors with the channel name.
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function timeAgo(iso: string, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return t('time.justNow');
  if (seconds < 3600) return t('time.minutesAgo', { n: Math.round(seconds / 60) });
  if (seconds < 86400) return t('time.hoursAgo', { n: Math.round(seconds / 3600) });
  return new Date(iso).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' });
}

export function simText(sim: { slot: number; carrier: string; number: string }) {
  return [t('common.slot', { slot: sim.slot }), sim.carrier, sim.number].filter(Boolean).join(' · ');
}

/** Offline phones can be removed; an online Wi‑Fi phone is disconnected first. A cable has to be unplugged. */
export function canRemove(device: Device) {
  return device.status !== 'online' && !device.connection || (device.platform !== 'ios' && device.connection === 'wifi');
}
