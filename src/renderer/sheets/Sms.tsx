import { useEffect, useState } from 'react';
import { useApp } from '../app-context';
import { Icon } from '../icons';
import { Button, Empty, Modal, useToast } from '../ui';
import type { Device, SmsMessage } from '../types';

type SmsFilter = { deviceId: string; slot?: number | null } | null;

function slotName(slot: number | null) {
  return slot === null ? '卡槽未知' : `SIM ${slot}`;
}

function numberLabel(device: Device, slot: number | null) {
  return device.sims?.find(sim => sim.slot === slot)?.number || slotName(slot);
}

export function SmsSheet({ onClose }: { onClose: () => void }) {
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

  useEffect(() => {
    let current = true;
    const rows: [string, string, number][] = JSON.parse(feed);
    void Promise.allSettled(rows.map(async ([deviceId]) => [deviceId, await window.agenmobi.invoke<SmsMessage[]>('listSms', { deviceId })] as const))
      .then(results => {
        if (!current) return;
        setMessages(Object.fromEntries(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])));
        if (results.some(result => result.status === 'rejected')) toast.error('部分手机的短信未能加载');
      });
    return () => { current = false; };
  }, [feed, toast]);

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
      toast.success('已解除配对');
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
    : '全部短信';

  return <Modal title="短信收件箱" width={840} onClose={onClose}>
    <div className="sms-layout">
      <aside className="sms-sidebar" aria-label="按手机或手机号筛选">
        <InboxFilter label="全部短信" icon="sms" count={total} active={!activeFilter && !pairing} onClick={() => select(null)} />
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
        <Button size="sm" variant="ghost" icon="plus" onClick={() => { setPairing(true); setDisconnecting(false); }}>配对手机</Button>
      </aside>

      <section className="sms-content" aria-label={pairing ? '配对手机' : title}>
        {pairing ? <SmsPairForm devices={pairable} onDone={deviceId => select({ deviceId })} onCancel={() => setPairing(false)} /> : <>
          <div className="sms-content-head">
            <div>
              <h3>{title}</h3>
              <p className="hint">{focusedDevice
                ? [activeFilter?.slot !== undefined && focusedDevice.name, focusedDevice.sms?.connected ? 'USB 已连接' : '等待手机连接'].filter(Boolean).join(' · ')
                : `${online} 台已连接 · 短信保留 5 分钟`}</p>
            </div>
            {focusedDevice && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDisconnecting(true)}>解除配对</Button>}
          </div>
          {disconnecting && focusedDevice && <div className="notice sms-disconnect">
            <span>解除 {focusedDevice.name} 的配对会清空这台手机的临时短信。</span>
            <Button size="sm" variant="ghost" onClick={() => setDisconnecting(false)}>取消</Button>
            <Button size="sm" variant="danger" loading={busy} onClick={() => void unpair()}>解除配对</Button>
          </div>}
          {groups.length === 0 ? <Empty icon="sms" title={devices.length ? '暂无新短信' : '收件箱还没有配对手机'}>
            <p>{devices.length ? '手机收到新短信后会显示在这里。' : '通过 USB 连接安卓手机后，可以在左侧配对。'}</p>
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
      toast.success('已保存配对', '在手机短信助手中点「测试 Mac 连接」');
      onDone(deviceId);
    } catch (error) {
      toast.error(error, '配对失败');
    } finally {
      setBusy(false);
    }
  };
  return <>
    <div className="sms-content-head"><h3>配对手机</h3></div>
    {!devices.length ? <Empty icon="phone" title="暂无可配对手机"><p>请通过 USB 接入已登记的安卓手机。</p></Empty>
      : <form className="form sms-pair-form" onSubmit={event => { event.preventDefault(); void pair(); }}>
        <p>在手机打开 AgenMobi 短信助手，授权接收短信并显示配对密钥。</p>
        <label>手机<select value={deviceId ?? ''} onChange={event => { setSelected(event.target.value); setPairingKey(''); }}>
          {!deviceId && <option value={''} disabled>选择手机</option>}
          {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
        <label>配对密钥<input value={pairingKey} type="password" autoComplete="off" maxLength={64}
          onChange={event => setPairingKey(event.target.value)} /></label>
        <div className="row end">
          <Button size="sm" variant="ghost" onClick={onCancel}>返回</Button>
          <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!valid || !deviceId}>配对</Button>
        </div>
      </form>}
  </>;
}

function SmsMessageCard({ deviceId, message }: { deviceId: string; message: SmsMessage }) {
  const toast = useToast();
  return <article className="sms-message">
    <div className="row between">
      <div className="sms-message-meta">
        <span>{message.sender || '未知发件人'}</span>
        <time className="hint" dateTime={new Date(message.receivedAt).toISOString()}>
          {new Date(message.receivedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </time>
      </div>
      {message.code && <Button variant="secondary" size="sm" icon="copy" onClick={() => {
        void window.agenmobi.invoke('copySmsCode', { deviceId, messageId: message.id })
          .then(() => toast.success('已复制验证码')).catch(error => toast.error(error));
      }}>复制验证码</Button>}
    </div>
    {message.code && <strong className="mono sms-code">{message.code}</strong>}
    <details open={message.code === null || undefined}>
      <summary>短信正文</summary>
      <p>{message.body}</p>
    </details>
  </article>;
}
