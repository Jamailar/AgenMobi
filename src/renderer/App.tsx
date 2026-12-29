import { MediaPage } from './pages/Media';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext, useApp, type AppApi } from './app-context';
import { BrandMark } from './icons';
import { Button, Confirm, Modal, ToastProvider, useToast } from './ui';
import { jobKindLabel, messageOf } from './text';
import { I18nProvider, useLocale } from './i18n';
import type { AiTab, AppState, JobKind, Page, PlatformId, SettingsTab, VideoEvent } from './types';
import { DevicesPage } from './pages/Wall';
import { DetailPage } from './pages/Detail';
import { AirplayDetail } from './pages/AirplayDetail';
import { AiPage } from './pages/Ai';
import { SettingsPage } from './pages/Settings';
import { ConnectSheet } from './sheets/Connect';
import { LaunchSheet } from './sheets/Launch';
import { GroupEditor, SyncSheet } from './sheets/Group';
import { AccountSheet, SimSheet } from './sheets/Account';
import { DeviceContextSheet } from './sheets/DeviceContext';
import { AccountsPage } from './pages/Accounts';
import { SmsSheet } from './sheets/Sms';
import { BalanceQuerySheet } from './sheets/BalanceQuery';

// Traffic lights sit over the top-left of the window on macOS; the CSS leaves room for them.
if (navigator.platform.toLowerCase().includes('mac')) document.documentElement.classList.add('mac');

export function Root() {
  return <I18nProvider><ToastProvider><Shell /></ToastProvider></I18nProvider>;
}

type Dialog =
  | { kind: 'connect' }
  | { kind: 'launch'; deviceIds: string[] }
  | { kind: 'group'; groupId?: string; deviceIds?: string[] }
  | { kind: 'sync'; groupId: string }
  | { kind: 'rename'; deviceId: string }
  | { kind: 'forget'; deviceId: string }
  | { kind: 'account'; accountId?: string; preset?: { platform?: PlatformId; deviceId?: string }; deleting?: boolean }
  | { kind: 'device-context'; deviceId: string }
  | { kind: 'sims'; deviceId: string }
  | { kind: 'sms' }
  | { kind: 'balance-query' };

function Shell() {
  const { t } = useLocale();
  const toast = useToast();
  const [state, setState] = useState<AppState>();
  const [loadError, setLoadError] = useState('');
  const [ports, setPorts] = useState<Record<string, VideoEvent>>({});
  const tableScroll = useRef({ left: 0, top: 0 });
  const [page, setPage] = useState<Page>('devices');
  const [aiTab, setAiTab] = useState<AiTab>('templates');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(window.agenmobi.web ? 'remote' : 'general');
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  useEffect(() => {
    let alive = true;
    const offState = window.agenmobi.onState(next => { if (alive) setState(next); });
    const onVideo = (event: MessageEvent) => {
      if (event.source !== window || event.data?.type !== 'agenmobi-video' || !event.ports[0]) return;
      const next: VideoEvent = { deviceId: event.data.deviceId, generation: event.data.generation, port: event.ports[0] };
      if (!alive) { next.port.close(); return; }
      setPorts(current => {
        const prior = current[next.deviceId];
        if (prior && prior.generation > next.generation) { next.port.close(); return current; }
        if (prior && prior.port !== next.port) prior.port.close();
        return { ...current, [next.deviceId]: next };
      });
    };
    window.addEventListener('message', onVideo);
    void window.agenmobi.invoke<AppState>('state').then(next => { if (alive) setState(next); })
      .catch(error => setLoadError(messageOf(error)));
    return () => { alive = false; offState(); window.removeEventListener('message', onVideo); };
  }, []);

  // Drop selections for devices that disappeared.
  useEffect(() => {
    if (!state) return;
    setSelected(current => {
      const kept = current.filter(id => state.devices.some(device => device.id === id));
      return kept.length === current.length ? current : kept;
    });
  }, [state?.devices.map(device => device.id).join('|')]);

  // Announce finished jobs once.
  const jobStatus = useRef<Map<string, boolean> | null>(null);
  useEffect(() => {
    if (!state) return;
    const previous = jobStatus.current;
    const next = new Map<string, boolean>();
    for (const job of state.jobs) {
      const active = job.targets.some(target => target.status === 'queued' || target.status === 'running');
      next.set(job.id, active);
      if (previous?.get(job.id) && !active) {
        const ok = job.targets.filter(target => target.status === 'succeeded').length;
        const total = job.targets.length;
        const kindText = jobKindLabel(job.kind);
        if (ok === total) toast.success(t('job.completedTitle', { kind: kindText }), t('job.completedAllOk', { total }));
        else toast.push({ tone: 'warn', title: t('job.partialTitle', { kind: kindText, ok, total }), detail: t('job.partialDetail') });
      }
    }
    jobStatus.current = next;
  }, [state?.jobs]);

  const run = useCallback(async <T,>(name: string, payload?: unknown, success?: string) => {
    try {
      const result = await window.agenmobi.invoke<T>(name, payload);
      if (success) toast.success(success);
      return result;
    } catch (error) {
      toast.error(error);
      return undefined;
    }
  }, [toast]);

  const startJob = useCallback(async (kind: Exclude<JobKind, 'launch'>, deviceIds: string[]) => {
    if (!deviceIds.length) return;
    if (window.agenmobi.web) {
      try {
        if (await window.agenmobi.web.transfer(kind, deviceIds)) {
          toast.push({ tone: 'info', title: t(kind === 'screenshot' ? 'web.download' : 'web.uploaded') });
        }
      } catch (error) { toast.error(error); }
      return;
    }
    if (kind === 'videos') return;
    const choice = await run<{ selectionId: string; labels: string[] } | null>(kind === 'screenshot' ? 'chooseDirectory' : 'chooseFiles',
      kind === 'screenshot' ? undefined : { kind });
    if (!choice) return;
    const result = await run('runJob', { kind, deviceIds, selectionId: choice.selectionId });
    if (result !== undefined) toast.push({ tone: 'info', title: t('job.startedTitle', { kind: jobKindLabel(kind), count: deviceIds.length }), detail: t('job.startedDetail') });
  }, [run, toast, t]);

  const api = useMemo<AppApi | null>(() => state ? {
    state, ports, page, selected, run, startJob, aiTab, settingsTab,
    setPage: next => { setPage(next); if (state.focusedId) void run('focus', { deviceId: null }); },
    openAi: tab => { if (tab) setAiTab(tab); setPage('ai'); if (state.focusedId) void run('focus', { deviceId: null }); },
    openSettings: tab => { if (tab) setSettingsTab(tab); setPage('settings'); if (state.focusedId) void run('focus', { deviceId: null }); },
    setSelected,
    openConnect: () => setDialog({ kind: 'connect' }),
    openLaunch: deviceIds => setDialog({ kind: 'launch', deviceIds }),
    editGroup: (groupId, deviceIds) => setDialog({ kind: 'group', groupId, deviceIds }),
    startSync: groupId => setDialog({ kind: 'sync', groupId }),
    rename: deviceId => setDialog({ kind: 'rename', deviceId }),
    forget: deviceId => setDialog({ kind: 'forget', deviceId }),
    openAccount: (accountId, preset, deleting) => setDialog({ kind: 'account', accountId, preset, deleting }),
    openDeviceContext: deviceId => setDialog({ kind: 'device-context', deviceId }),
    openSims: deviceId => setDialog({ kind: 'sims', deviceId }),
    openSms: () => setDialog({ kind: 'sms' }),
    openBalanceQuery: () => setDialog({ kind: 'balance-query' }),
  } : null, [state, ports, page, aiTab, settingsTab, selected, run, startJob]);

  // Esc on a secondary page goes back to the wall (device pages handle their own Esc).
  const onSubPage = page !== 'devices' && !state?.focusedId;
  useEffect(() => {
    if (!onSubPage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ((event.target as HTMLElement)?.closest('input, textarea, select') || document.querySelector('.modal-backdrop, .menu-pop')) return;
      setPage('devices');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSubPage]);

  if (!api || !state) return <div className="startup">
    <BrandMark size={48} />
    {loadError ? <p className="text-danger">{loadError}</p> : <p>{t('app.loadingDevices')}</p>}
  </div>;

  const focus = state.devices.find(device => device.id === state.focusedId);
  const airplayFocus = state.airplayDevices.find(device => device.id === state.focusedId);
  const session = state.group;
  const leader = session && state.devices.find(device => device.id === session.leaderId);

  return <AppContext.Provider value={api}>
    <div className="shell">
      <div className="main">
        {session && <div className="sync-strip drag" role="status">
          <span className="dot dot-live" />
          <span>{t('app.syncStrip', { count: session.memberIds.length, leader: leader?.name ?? '—' })}</span>
          {Object.keys(session.excluded).length > 0 && <span className="muted">{t('app.syncExcluded', { count: Object.keys(session.excluded).length })}</span>}
          <span className="grow" />
          {leader && state.focusedId !== leader.id && <Button size="sm" variant="ghost" onClick={() => void run('focus', { deviceId: leader.id })}>{t('app.openLeader')}</Button>}
          <Button size="sm" variant="secondary" onClick={() => void run('stopGroup', undefined, t('app.syncStopped'))}>{t('common.stop')}</Button>
        </div>}
        {focus ? <DetailPage key={focus.id} device={focus} /> : airplayFocus ? <AirplayDetail key={airplayFocus.id} device={airplayFocus} /> : page === 'devices' ? <DevicesPage scroll={tableScroll.current} /> : page === 'accounts' ? <AccountsPage />
          : page === 'media' ? <MediaPage /> : page === 'ai' ? <AiPage /> : <SettingsPage />}
      </div>
    </div>

    {dialog?.kind === 'connect' && <ConnectSheet onClose={closeDialog} />}
    {dialog?.kind === 'launch' && <LaunchSheet deviceIds={dialog.deviceIds} onClose={closeDialog} />}
    {dialog?.kind === 'group' && <GroupEditor groupId={dialog.groupId} initialIds={dialog.deviceIds} onClose={closeDialog} />}
    {dialog?.kind === 'sync' && <SyncSheet groupId={dialog.groupId} onClose={closeDialog} />}
    {dialog?.kind === 'account' && <AccountSheet accountId={dialog.accountId} preset={dialog.preset} deleting={dialog.deleting} onClose={closeDialog} />}
    {dialog?.kind === 'device-context' && <DeviceContextSheet deviceId={dialog.deviceId} onClose={closeDialog} />}
    {dialog?.kind === 'sims' && <SimSheet deviceId={dialog.deviceId} onClose={closeDialog} />}
    {dialog?.kind === 'sms' && <SmsSheet onClose={closeDialog} />}
    {dialog?.kind === 'balance-query' && <BalanceQuerySheet onClose={closeDialog} />}
    {dialog?.kind === 'rename' && <RenameDialog deviceId={dialog.deviceId} onClose={closeDialog} />}
    {dialog?.kind === 'forget' && (() => {
      const device = state.devices.find(item => item.id === dialog.deviceId);
      const iphone = state.airplayDevices.find(item => item.id === dialog.deviceId);
      if (iphone) return <Confirm title={t('app.removeAirplayTitle', { name: iphone.name })} danger confirmLabel={t('common.remove')} onClose={closeDialog}
        body={<p>{t('app.removeAirplayBody')}</p>}
        onConfirm={() => run('removeAirplay', { id: iphone.id }, t('app.removed'))} />;
      const connected = device?.status === 'online';
      return <Confirm title={t('app.removeDeviceTitle', { name: device?.name ?? t('common.unknownDevice') })} danger confirmLabel={connected ? t('app.disconnectAndRemove') : t('common.remove')} onClose={closeDialog}
        body={<p>{connected ? t('app.removeDeviceDisconnect') : ''}{t('app.removeDeviceBody')}</p>}
        onConfirm={() => run('forget', { deviceId: dialog.deviceId }, t('app.removed'))} />;
    })()}
  </AppContext.Provider>;
}

function RenameDialog({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const device = state.devices.find(item => item.id === deviceId) ?? state.airplayDevices.find(item => item.id === deviceId);
  const iphone = state.airplayDevices.some(item => item.id === deviceId);
  const [name, setName] = useState(device?.name ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      if (iphone) {
        const result = await window.agenmobi.invoke<{ restartRequired?: boolean }>('renameAirplay', { id: deviceId, name: value });
        if (result?.restartRequired) toast.push({ tone: 'info', title: t('app.renamedTitle'), detail: t('app.renamedAirplayDetail') });
      } else await window.agenmobi.invoke('rename', { deviceId, name: value });
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  return <Modal title={t('app.renameTitle')} onClose={onClose} width={360}
    footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void submit()}>{t('common.save')}</Button></>}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <input aria-label={t('app.deviceNameLabel')} value={name} maxLength={iphone ? 40 : 60} onChange={event => setName(event.target.value)} onFocus={event => event.target.select()} />
    </form>
  </Modal>;
}
