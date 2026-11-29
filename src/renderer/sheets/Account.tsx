import { useState } from 'react';
import { useApp } from '../app-context';
import { Button, Confirm, Modal, useToast } from '../ui';
import { PlatformIcon } from '../platform-icons';
import { platforms, platformOf } from '../../shared/platforms.mjs';
import { simText } from '../text';
import type { PlatformId, Sim } from '../types';
import { AccountPlatformSheet } from './AccountPlatform';

/** Add or edit one platform account. */
export function AccountSheet({ accountId, preset, deleting, onClose }:
  { accountId?: string; preset?: { platform?: PlatformId; deviceId?: string }; deleting?: boolean; onClose: () => void }) {
  const { state, run } = useApp();
  const toast = useToast();
  const existing = state.accounts.find(account => account.id === accountId);
  const devices = state.devices.filter(device => device.registered !== false);
  const [platform, setPlatform] = useState<PlatformId>(existing?.platform ?? preset?.platform ?? 'xiaohongshu');
  const [handle, setHandle] = useState(existing?.handle ?? '');
  const [name, setName] = useState(existing?.name ?? '');
  const [deviceId, setDeviceId] = useState(existing ? existing.deviceId ?? '' : preset?.deviceId ?? devices[0]?.id ?? '');
  const [simSlot, setSimSlot] = useState<number | null>(existing?.simSlot ?? null);
  const [note, setNote] = useState(existing?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(Boolean(deleting));
  const [addingPlatform, setAddingPlatform] = useState(false);
  const device = devices.find(item => item.id === deviceId);
  const sims = device?.sims ?? [];
  const canReadProfile = !existing && device?.platform === 'android' && platformOf(platform).profileRead;

  const readProfile = async () => {
    if (!canReadProfile || device?.status !== 'online' || busy || reading) return;
    setReading(true);
    try {
      const profile = await window.agenmobi.invoke<{ handle: string; name: string }>('readAppAccount', { deviceId, platform });
      setHandle(profile.handle);
      if (profile.name) setName(profile.name);
    } catch (error) { toast.error(error, '没有读到账号'); } finally { setReading(false); }
  };

  const save = async () => {
    if (!handle.trim() || busy || reading) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('saveAccount', {
        id: accountId, platform, handle: handle.trim(), name: name.trim(), deviceId: deviceId || null,
        simSlot: sims.some(sim => sim.slot === simSlot) ? simSlot : null, note: note.trim(),
      });
      toast.success(accountId ? '已保存' : `已添加${platformOf(platform, state.customPlatforms).name}账号`);
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };

  if (confirmDelete && existing) return <Confirm title={`删除账号「${existing.handle}」？`} danger confirmLabel="删除"
    body={<p>只删除 AgenMobi 里的这条记录，手机上的登录不受影响。</p>} onClose={onClose}
    onConfirm={() => run('deleteAccount', { accountId: existing.id })} />;

  if (addingPlatform) return <AccountPlatformSheet onClose={() => setAddingPlatform(false)} onSave={setPlatform} />;

  return <Modal title={accountId ? '编辑账号' : '添加账号'} subtitle="记下这台手机上登录的是哪个号，之后可以按账号挑选手机发布内容。" onClose={onClose} width={500}
    footer={<>
      {accountId && <Button variant="ghost" className="danger-text" onClick={() => setConfirmDelete(true)}>删除</Button>}
      {canReadProfile && <Button variant="ghost" icon="scan" loading={reading}
        disabled={busy || device?.status !== 'online' || device.control !== 'human'} onClick={() => void readProfile()}>
        {reading ? '正在读取主页…' : '从主页读取'}
      </Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={reading || !handle.trim()} onClick={() => void save()}>保存</Button>
    </>}>
    <div className="pf-picker" role="radiogroup" aria-label="平台">
      {[...platforms, ...state.customPlatforms].map(item => <button key={item.id} type="button" role="radio" aria-checked={platform === item.id}
        className={platform === item.id ? 'on' : ''} disabled={reading} onClick={() => setPlatform(item.id)} title={item.name}>
        <PlatformIcon platform={item.id} size={28} />
        <span>{item.name}</span>
      </button>)}
    </div>
    <Button size="sm" variant="ghost" icon="plus" className="self-start" disabled={busy || reading} onClick={() => setAddingPlatform(true)}>添加应用列</Button>
    <form className="fields" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label><span>账号</span>
        <input value={handle} maxLength={120} data-autofocus disabled={reading} placeholder={platform === 'google' ? '邮箱' : '账号 ID、手机号或邮箱'}
          onChange={event => setHandle(event.target.value)} /></label>
      <label><span>昵称</span>
        <input value={name} maxLength={60} disabled={reading} placeholder="选填" onChange={event => setName(event.target.value)} /></label>
      <label><span>设备</span>
        <select value={deviceId} disabled={reading} onChange={event => { setDeviceId(event.target.value); setSimSlot(null); }}>
          <option value="">暂不绑定</option>
          {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
      <label><span>注册卡</span>
        <select value={simSlot ?? ''} disabled={!sims.length} onChange={event => setSimSlot(event.target.value ? Number(event.target.value) : null)}>
          <option value="">{sims.length ? '不指定' : '这台设备还没有登记 SIM 卡'}</option>
          {sims.map(sim => <option key={sim.slot} value={sim.slot}>{simText(sim)}</option>)}
        </select></label>
      <label><span>备注</span>
        <input value={note} maxLength={200} placeholder="选填，例如：美妆号、主号" onChange={event => setNote(event.target.value)} /></label>
      <button type="submit" hidden />
    </form>
  </Modal>;
}

const blank = (slot: number): Sim => ({ slot, carrier: '', number: '', note: '' });

/** Edit the SIM cards in a device. Slots without a card are simply left out. */
export function SimSheet({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { state } = useApp();
  const toast = useToast();
  const device = state.devices.find(item => item.id === deviceId);
  const [sims, setSims] = useState<Sim[]>(() => device?.sims?.length ? device.sims.map(sim => ({ ...sim })) : [blank(1)]);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const android = device?.platform === 'android';
  const online = device?.status === 'online';
  const set = (index: number, patch: Partial<Sim>) => setSims(current => current.map((sim, i) => i === index ? { ...sim, ...patch } : sim));
  const nextSlot = [1, 2, 3, 4].find(slot => !sims.some(sim => sim.slot === slot));

  const save = async () => {
    setBusy(true);
    try {
      const kept = sims.map(sim => ({ ...sim, carrier: sim.carrier.trim(), number: sim.number.trim(), note: sim.note.trim() }))
        .filter(sim => sim.carrier || sim.number || sim.note);
      await window.agenmobi.invoke('saveSims', { deviceId, sims: kept });
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  const scan = async () => {
    setScanning(true);
    try {
      await window.agenmobi.invoke('scanDevice', { deviceId });
      const fresh = (await window.agenmobi.invoke<{ devices: { id: string; sims?: Sim[] }[] }>('state')).devices.find(item => item.id === deviceId);
      // Keep what was typed here and fill in missing details from the phone.
      setSims(current => {
        const merged = current.filter(sim => sim.carrier || sim.number || sim.note).map(sim => ({ ...sim }));
        for (const found of fresh?.sims ?? []) {
          const existing = merged.find(sim => sim.slot === found.slot);
          if (!existing) merged.push({ ...found });
          else {
            existing.carrier ||= found.carrier;
            existing.number ||= found.number;
          }
        }
        return merged.length ? merged.sort((a, b) => a.slot - b.slot) : [blank(1)];
      });
    } catch (error) { toast.error(error, '没有读到'); } finally { setScanning(false); }
  };

  return <Modal title="SIM 卡" subtitle={android ? `${device.name} · 可读取系统提供的运营商和手机号` : device?.name} onClose={onClose} width={520}
    footer={<>
      {android && <Button variant="ghost" icon="scan" loading={scanning} disabled={!online} title={online ? undefined : '设备不在线'} onClick={() => void scan()}>从手机读取</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} onClick={() => void save()}>保存</Button>
    </>}>
    <div className="sim-list">
      {sims.map((sim, index) => <div key={sim.slot} className="sim-row">
        <span className="sim-slot"><span className="muted">卡</span> {sim.slot}</span>
        <input aria-label={`卡 ${sim.slot} 运营商`} value={sim.carrier} maxLength={40} placeholder="运营商" onChange={event => set(index, { carrier: event.target.value })} />
        <input aria-label={`卡 ${sim.slot} 号码`} className="mono" value={sim.number} maxLength={32} placeholder="手机号" onChange={event => set(index, { number: event.target.value })} />
        <input aria-label={`卡 ${sim.slot} 备注`} value={sim.note} maxLength={60} placeholder="备注" onChange={event => set(index, { note: event.target.value })} />
        <Button size="sm" variant="ghost" icon="close" aria-label={`移除卡 ${sim.slot}`} onClick={() => setSims(current => current.filter((_, i) => i !== index))} />
      </div>)}
    </div>
    {nextSlot && <Button size="sm" variant="ghost" icon="plus" className="self-start" onClick={() => setSims(current => [...current, blank(nextSlot)])}>添加卡槽</Button>}
  </Modal>;
}
