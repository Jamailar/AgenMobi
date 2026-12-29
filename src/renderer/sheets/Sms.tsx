import { useEffect, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon } from '../icons';
import { Button, Empty, Modal, useToast } from '../ui';
import type { Device, SmsMessage } from '../types';

type SmsFilter = { deviceId: string; slot?: number | null } | null;

export function SmsSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const [filter, setFilter] = useState<SmsFilter>(null);
  const [pairing, setPairing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Record<string, SmsMessage[]>>({});
  const devices = state.devices.filter(device => device.sms);
  const pairable = state.devices.filter(device => !device.sms && device.registered !== false &&
    device.platform === 'android' && device.status === 'online' && device.connection === 'usb');
  const focusedDevice = devices.find(device => device.id === filter?.deviceId);
  const activeFilter = focusedDevice ? filter : null;
  const total = devices.reduce((sum, device) => sum + (device.sms?.count ?? 0), 0);
  const online = devices.filter(device => device.sms?.connected).length;
  const feed = JSON.stringify(devices.filter(device => device.sms?.count)
    .map(device => [device.id, device.sms?.latestId, device.sms?.count]));

  const slotName = (slot: number | null) => slot === null ? t('common.unknownSlot') : t('common.slot', { slot });
  const numberLabel = (device: Device, slot: number | null) => device.sims?.find(sim => sim.slot === slot)?.number || slotName(slot);

  useEffect(() => {
    let current = true;
    const rows: [string, string, number][] = JSON.parse(feed);
    void Promise.allSettled(rows.map(async ([deviceId]) => [deviceId, await window.agenmobi.invoke<SmsMessage[]>('listSms', { deviceId })] as const))
      .then(results => {
        if (!current) return;
        setMessages(Object.fromEntries(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])));
        if (results.some(result => result.status === 'rejected')) toast.error(t('sms.loadPartialFailed'));
      });
    return () => { current = false; };
  }, [feed, toast, t]);

  const select = (next: SmsFilter) => {
    setFilter(next);
    setPairing(false);
    setDisconnecting(false);
  };

  const unpair = async () => {
    if (busy || !focusedDevice) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('unpairSms', { deviceId: focusedDevice.id });
      select(null);
      toast.success(t('sms.unpaired'));
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  };

  const groups = devices.flatMap(device => {
    if (activeFilter && activeFilter.deviceId !== device.id) return [];
    const bySlot = new Map<number | null, SmsMessage[]>();
    for (const message of messages[device.id] ?? []) {
      if (activeFilter?.slot !== undefined && activeFilter.slot !== message.slot) continue;
      const previous = bySlot.get(message.slot);
      if (previous) previous.push(message);
      else bySlot.set(message.slot, [message]);
    }
    return [...bySlot].map(([slot, entries]) => ({ device, slot, entries: entries.sort((a, b) => b.receivedAt - a.receivedAt) }));
  }).sort((a, b) => b.entries[0].receivedAt - a.entries[0].receivedAt);

  const title = focusedDevice
    ? activeFilter?.slot !== undefined ? numberLabel(focusedDevice, activeFilter.slot) : focusedDevice.name
    : t('sms.allMessages');

  return <Modal title={t('sms.inboxTitle')} width={840} onClose={onClose}>
    <div className="sms-layout">
      <aside className="sms-sidebar" aria-label={t('sms.sidebarAria')}>
        <InboxFilter label={t('sms.allMessages')} icon="sms" count={total} active={!activeFilter && !pairing} onClick={() => select(null)} />
        {devices.map(device => {
          const inbox = messages[device.id] ?? [];
          const slots = new Set([...(device.sims ?? []).map(sim => sim.slot), ...inbox.map(message => message.slot)]);
          return <div className="sms-source" key={device.id}>
            <InboxFilter label={device.name} icon="phone" count={device.sms?.count}
              active={activeFilter?.deviceId === device.id && activeFilter.slot === undefined && !pairing}
              onClick={() => select({ deviceId: device.id })} />
            {[...slots].map(slot => <InboxFilter key={slot ?? 'unknown'} label={numberLabel(device, slot)}
              description={slotName(slot)} narrow count={inbox.filter(message => message.slot === slot).length}
              active={activeFilter?.deviceId === device.id && activeFilter.slot === slot && !pairing}
              onClick={() => select({ deviceId: device.id, slot })} />)}
          </div>;
        })}
        <Button size="sm" variant="ghost" icon="plus" onClick={() => { setPairing(true); setDisconnecting(false); }}>{t('sms.pairPhone')}</Button>
      </aside>

      <section className="sms-content" aria-label={pairing ? t('sms.pairPhone') : title}>
        {pairing ? <SmsPairForm devices={pairable} onDone={deviceId => select({ deviceId })} onCancel={() => setPairing(false)} /> : <>
          <div className="sms-content-head">
            <div>
              <h3>{title}</h3>
              <p className="hint">{focusedDevice
                ? [activeFilter?.slot !== undefined && focusedDevice.name,
                  focusedDevice.sms?.receiveSms === false ? t('sms.receivePermission')
                    : focusedDevice.sms?.keyRejected ? t('sms.keyRejected')
                    : focusedDevice.sms?.connected ? t('sms.usbConnected') : t('sms.waitingPhone'),
                  focusedDevice.sms?.sendSms === false && t('sms.sendPermission'),
                ].filter(Boolean).join(' · ')
                : t('sms.headerMeta', { count: online })}</p>
            </div>
            {focusedDevice && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDisconnecting(true)}>{t('sms.unpair')}</Button>}
          </div>
          {disconnecting && focusedDevice && <div className="notice sms-disconnect">
            <span>{t('sms.unpairConfirm', { name: focusedDevice.name })}</span>
            <Button size="sm" variant="ghost" onClick={() => setDisconnecting(false)}>{t('common.cancel')}</Button>
            <Button size="sm" variant="danger" loading={busy} onClick={() => void unpair()}>{t('sms.unpair')}</Button>
          </div>}
          {groups.length === 0 ? <Empty icon="sms" title={devices.length ? t('sms.emptyTitle') : t('sms.emptyNoPairedTitle')}>
            <p>{devices.length ? t('sms.emptyDesc') : t('sms.emptyNoPairedDesc')}</p>
          </Empty> : groups.map(({ device, slot, entries }) => <section className="sms-message-group" key={`${device.id}:${slot}`}>
            {activeFilter?.slot === undefined && <h4>
              {!activeFilter && device.name}<span>{numberLabel(device, slot)}</span>
            </h4>}
            {entries.map(message => <SmsMessageCard key={message.id} deviceId={device.id} message={message} />)}
          </section>)}
        </>}
      </section>
    </div>
  </Modal>;
}

function InboxFilter({ label, description, count, icon, narrow, active, onClick }: {
  label: string; description?: string; count?: number; icon?: 'phone' | 'sms'; narrow?: boolean;
  active: boolean; onClick: () => void;
}) {
  return <button type="button" className={`sms-filter${narrow ? ' sms-filter-number' : ''}`}
    aria-pressed={active} onClick={onClick} title={label}>
    {icon && <Icon name={icon} size={16} />}
    <span className="ellipsis">{label}</span>
    {description && description !== label && <small>{description}</small>}
    {Boolean(count) && <span className="sms-count">{count}</span>}
  </button>;
}

function SmsPairForm({ devices, onDone, onCancel }: { devices: Device[]; onDone: (id: string) => void; onCancel: () => void }) {
  const { t } = useLocale();
  const toast = useToast();
  const [selected, setSelected] = useState(() => devices[0]?.id ?? '');
  const [pairingKey, setPairingKey] = useState('');
  const [busy, setBusy] = useState(false);
  const deviceId = devices.find(device => device.id === selected)?.id;
  const valid = /^[A-Za-z0-9_-]{43}$/.test(pairingKey.trim());
  const pair = async () => {
    if (!deviceId || !valid || busy) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('pairSms', { deviceId, key: pairingKey.trim() });
      toast.success(t('sms.pairedToast'), t('sms.pairedDetail'));
      onDone(deviceId);
    } catch (error) {
      toast.error(error, t('sms.pairFailed'));
    } finally {
      setBusy(false);
    }
  };
  return <>
    <div className="sms-content-head"><h3>{t('sms.pairPhone')}</h3></div>
    {!devices.length ? <Empty icon="phone" title={t('sms.noPairableTitle')}><p>{t('sms.noPairableDesc')}</p></Empty>
      : <form className="form sms-pair-form" onSubmit={event => { event.preventDefault(); void pair(); }}>
        <p>{t('sms.pairSteps')}</p>
        <label>{t('table.phone')}<select value={deviceId ?? ''} onChange={event => { setSelected(event.target.value); setPairingKey(''); }}>
          {!deviceId && <option value={''} disabled>{t('sms.selectPhone')}</option>}
          {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
        <label>{t('sms.pairingKey')}<input value={pairingKey} type="password" autoComplete="off" maxLength={64}
          onChange={event => setPairingKey(event.target.value)} /></label>
        <div className="row end">
          <Button size="sm" variant="ghost" onClick={onCancel}>{t('common.back')}</Button>
          <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!valid || !deviceId}>{t('sms.pairBtn')}</Button>
        </div>
      </form>}
  </>;
}

function SmsMessageCard({ deviceId, message }: { deviceId: string; message: SmsMessage }) {
  const { t, locale } = useLocale();
  const toast = useToast();
  return <article className="sms-message">
    <div className="row between">
      <div className="sms-message-meta">
        <span>{message.sender || t('sms.unknownSender')}</span>
        <time className="hint" dateTime={new Date(message.receivedAt).toISOString()}>
          {new Date(message.receivedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
        </time>
      </div>
      {message.code && <Button variant="secondary" size="sm" icon="copy" onClick={() => {
        void window.agenmobi.invoke('copySmsCode', { deviceId, messageId: message.id })
          .then(() => toast.success(t('sms.codeCopied'))).catch(error => toast.error(error));
      }}>{t('sms.copyCode')}</Button>}
    </div>
    {message.code && <strong className="mono sms-code">{message.code}</strong>}
    <details open={message.code === null || undefined}>
      <summary>{t('sms.bodySummary')}</summary>
      <p>{message.body}</p>
    </details>
  </article>;
}
