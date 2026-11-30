import { useState } from 'react';
import { useApp } from '../app-context';
import { translatePlatformName, useLocale } from '../i18n';
import { Button, Confirm, Modal, useToast } from '../ui';
import { PlatformIcon } from '../platform-icons';
import { platforms, platformOf } from '../../shared/platforms.mjs';
import { simText } from '../text';
import type { PlatformId, Sim } from '../types';
import { AccountPlatformSheet } from './AccountPlatform';

/** Add or edit one platform account. */
export function AccountSheet({ accountId, preset, deleting, onClose }:
  { accountId?: string; preset?: { platform?: PlatformId; deviceId?: string }; deleting?: boolean; onClose: () => void }) {
  const { t } = useLocale();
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
  const [context, setContext] = useState(existing?.context ?? '');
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
    } catch (error) { toast.error(error, t('accountSheet.readFailed')); } finally { setReading(false); }
  };

  const save = async () => {
    if (!handle.trim() || busy || reading) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('saveAccount', {
        id: accountId, platform, handle: handle.trim(), name: name.trim(), deviceId: deviceId || null,
        simSlot: sims.some(sim => sim.slot === simSlot) ? simSlot : null, note: note.trim(), context,
      });
      const pf = platformOf(platform, state.customPlatforms);
      const pfLabel = pf.id.startsWith('custom-') ? pf.name : translatePlatformName(pf.id, pf.name);
      toast.success(accountId ? t('accountSheet.saved') : t('accountSheet.addedPlatform', { name: pfLabel }));
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };

  if (confirmDelete && existing) return <Confirm title={t('accountSheet.deleteTitle', { handle: existing.handle })} danger confirmLabel={t('common.delete')}
    body={<p>{t('accountSheet.deleteBody')}</p>} onClose={onClose}
    onConfirm={() => run('deleteAccount', { accountId: existing.id })} />;

  if (addingPlatform) return <AccountPlatformSheet onClose={() => setAddingPlatform(false)} onSave={setPlatform} />;

  return <Modal title={accountId ? t('accountSheet.editTitle') : t('accountSheet.addTitle')} subtitle={t('accountSheet.subtitle')} onClose={onClose} width={560}
    footer={<>
      {accountId && <Button variant="ghost" className="danger-text" onClick={() => setConfirmDelete(true)}>{t('common.delete')}</Button>}
      {canReadProfile && <Button variant="ghost" icon="scan" loading={reading}
        disabled={busy || device?.status !== 'online' || device.control !== 'human'} onClick={() => void readProfile()}>
        {reading ? t('accountSheet.readingProfile') : t('accountSheet.readFromProfile')}
      </Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={reading || !handle.trim()} onClick={() => void save()}>{t('common.save')}</Button>
    </>}>
    <div className="pf-picker" role="radiogroup" aria-label={t('accountSheet.platformsAria')}>
      {[...platforms, ...state.customPlatforms].map(item => {
        const label = item.id.startsWith('custom-') ? item.name : translatePlatformName(item.id, item.name);
        return <button key={item.id} type="button" role="radio" aria-checked={platform === item.id}
          className={platform === item.id ? 'on' : ''} disabled={reading} onClick={() => setPlatform(item.id)} title={label}>
          <PlatformIcon platform={item.id} size={28} />
          <span>{label}</span>
        </button>;
      })}
    </div>
    <Button size="sm" variant="ghost" icon="plus" className="self-start" disabled={busy || reading} onClick={() => setAddingPlatform(true)}>{t('table.addAppColumn')}</Button>
    <form className="fields" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label><span>{t('accountSheet.labelHandle')}</span>
        <input value={handle} maxLength={120} data-autofocus disabled={reading} placeholder={platform === 'google' ? t('accountSheet.placeholderEmail') : t('accountSheet.placeholderHandle')}
          onChange={event => setHandle(event.target.value)} /></label>
      <label><span>{t('accountSheet.labelNickname')}</span>
        <input value={name} maxLength={60} disabled={reading} placeholder={t('common.optional')} onChange={event => setName(event.target.value)} /></label>
      <label><span>{t('accountSheet.labelDevice')}</span>
        <select value={deviceId} disabled={reading} onChange={event => { setDeviceId(event.target.value); setSimSlot(null); }}>
          <option value="">{t('accountSheet.unboundOption')}</option>
          {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
      <label><span>{t('accountSheet.labelSim')}</span>
        <select value={simSlot ?? ''} disabled={!sims.length} onChange={event => setSimSlot(event.target.value ? Number(event.target.value) : null)}>
          <option value="">{sims.length ? t('accountSheet.simAny') : t('accountSheet.simNone')}</option>
          {sims.map(sim => <option key={sim.slot} value={sim.slot}>{simText(sim)}</option>)}
        </select></label>
      <label><span>{t('accountSheet.labelNote')}</span>
        <input value={note} maxLength={200} placeholder={t('accountSheet.notePlaceholder')} onChange={event => setNote(event.target.value)} /></label>
      <button type="submit" hidden />
    </form>
    <div className="context-field">
      <div className="row between">
        <label htmlFor="account-context-editor" className="label">{t('accountSheet.labelContext')}</label>
        <span className="hint">{context.length > 0 ? `${context.length} / 32000` : t('deviceContext.markdownHint')}</span>
      </div>
      <textarea
        id="account-context-editor"
        className="context-editor"
        rows={7}
        maxLength={32_000}
        disabled={reading}
        value={context}
        placeholder={t('accountSheet.contextPlaceholder')}
        onChange={event => setContext(event.target.value)}
      />
    </div>
  </Modal>;
}

const blank = (slot: number): Sim => ({ slot, carrier: '', number: '', note: '' });

/** Edit the SIM cards in a device. Slots without a card are simply left out. */
export function SimSheet({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { t } = useLocale();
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
    } catch (error) { toast.error(error, t('simSheet.readFailed')); } finally { setScanning(false); }
  };

  return <Modal title={t('simSheet.title')} subtitle={android ? t('simSheet.subtitleAndroid', { name: device.name }) : device?.name} onClose={onClose} width={520}
    footer={<>
      {android && <Button variant="ghost" icon="scan" loading={scanning} disabled={!online} title={online ? undefined : t('simSheet.offlineTitle')} onClick={() => void scan()}>{t('table.scanDevice')}</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} onClick={() => void save()}>{t('common.save')}</Button>
    </>}>
    <div className="sim-list">
      {sims.map((sim, index) => <div key={sim.slot} className="sim-row">
        <span className="sim-slot"><span className="muted">{t('simSheet.slotPrefix')}</span> {sim.slot}</span>
        <input aria-label={t('simSheet.carrierAria', { slot: sim.slot })} value={sim.carrier} maxLength={40} placeholder={t('simSheet.carrierPlaceholder')} onChange={event => set(index, { carrier: event.target.value })} />
        <input aria-label={t('simSheet.numberAria', { slot: sim.slot })} className="mono" value={sim.number} maxLength={32} placeholder={t('simSheet.numberPlaceholder')} onChange={event => set(index, { number: event.target.value })} />
        <input aria-label={t('simSheet.noteAria', { slot: sim.slot })} value={sim.note} maxLength={60} placeholder={t('simSheet.notePlaceholder')} onChange={event => set(index, { note: event.target.value })} />
        <Button size="sm" variant="ghost" icon="close" aria-label={t('simSheet.removeAria', { slot: sim.slot })} onClick={() => setSims(current => current.filter((_, i) => i !== index))} />
      </div>)}
    </div>
    {nextSlot && <Button size="sm" variant="ghost" icon="plus" className="self-start" onClick={() => setSims(current => [...current, blank(nextSlot)])}>{t('simSheet.addSlot')}</Button>}
  </Modal>;
}
