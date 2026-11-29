import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext, useApp, type AppApi } from './app-context';
import { BrandMark } from './icons';
import { Button, Confirm, Modal, ToastProvider, useToast } from './ui';
import { jobName, messageOf } from './text';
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
import { AccountsPage } from './pages/Accounts';
import { SmsSheet } from './sheets/Sms';
import { BalanceQuerySheet } from './sheets/BalanceQuery';

// Traffic lights sit over the top-left of the window on macOS; the CSS leaves room for them.
if (navigator.platform.toLowerCase().includes('mac')) document.documentElement.classList.add('mac');

export function Root() {
  return <ToastProvider><Shell /></ToastProvider>;
}

type Dialog =
  | { kind: 'connect' }
  | { kind: 'launch'; deviceIds: string[] }
  | { kind: 'group'; groupId?: string; deviceIds?: string[] }
  | { kind: 'sync'; groupId: string }
  | { kind: 'rename'; deviceId: string }
  | { kind: 'forget'; deviceId: string }
  | { kind: 'account'; accountId?: string; preset?: { platform?: PlatformId; deviceId?: string }; deleting?: boolean }
  | { kind: 'sims'; deviceId: string }
  | { kind: 'sms' }
  | { kind: 'balance-query' };

function Shell() {
  const toast = useToast();
  const [state, setState] = useState<AppState>();
  const [loadError, setLoadError] = useState('');
  const [ports, setPorts] = useState<Record<string, VideoEvent>>({});
  const [page, setPage] = useState<Page>('devices');
  const [aiTab, setAiTab] = useState<AiTab>('templates');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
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
        if (ok === total) toast.success(`${jobName[job.kind]}完成`, `${total} 台全部成功`);
        else toast.push({ tone: 'warn', title: `${jobName[job.kind]}：${ok}/${total} 台成功`, detail: '在「工作流 → 记录」中查看原因或重试' });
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

  const startJob = useCallback(async (kind: Exclude<JobKind, 'launch' | 'videos'>, deviceIds: string[]) => {
    if (!deviceIds.length) return;
    const choice = await run<{ selectionId: string; labels: string[] } | null>(kind === 'screenshot' ? 'chooseDirectory' : 'chooseFiles',
      kind === 'screenshot' ? undefined : { kind });
    if (!choice) return;
    const result = await run('runJob', { kind, deviceIds, selectionId: choice.selectionId });
    if (result !== undefined) toast.push({ tone: 'info', title: `${jobName[kind]} · ${deviceIds.length} 台`, detail: '进度见「工作流 → 记录」' });
  }, [run, toast]);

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
    {loadError ? <p className="text-danger">{loadError}</p> : <p>正在读取设备…</p>}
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
          <span>正在同步操作 <strong>{session.memberIds.length}</strong> 台 · 主控 {leader?.name ?? '—'}</span>
          {Object.keys(session.excluded).length > 0 && <span className="muted">· {Object.keys(session.excluded).length} 台已退出</span>}
          <span className="grow" />
          {leader && state.focusedId !== leader.id && <Button size="sm" variant="ghost" onClick={() => void run('focus', { deviceId: leader.id })}>打开主控</Button>}
          <Button size="sm" variant="secondary" onClick={() => void run('stopGroup', undefined, '已停止同步')}>停止</Button>
        </div>}
        {focus ? <DetailPage key={focus.id} device={focus} /> : airplayFocus ? <AirplayDetail key={airplayFocus.id} device={airplayFocus} /> : page === 'devices' ? <DevicesPage /> : page === 'accounts' ? <AccountsPage />
          : page === 'ai' ? <AiPage /> : <SettingsPage />}
      </div>
    </div>

    {dialog?.kind === 'connect' && <ConnectSheet onClose={closeDialog} />}
    {dialog?.kind === 'launch' && <LaunchSheet deviceIds={dialog.deviceIds} onClose={closeDialog} />}
    {dialog?.kind === 'group' && <GroupEditor groupId={dialog.groupId} initialIds={dialog.deviceIds} onClose={closeDialog} />}
    {dialog?.kind === 'sync' && <SyncSheet groupId={dialog.groupId} onClose={closeDialog} />}
    {dialog?.kind === 'account' && <AccountSheet accountId={dialog.accountId} preset={dialog.preset} deleting={dialog.deleting} onClose={closeDialog} />}
    {dialog?.kind === 'sims' && <SimSheet deviceId={dialog.deviceId} onClose={closeDialog} />}
    {dialog?.kind === 'sms' && <SmsSheet onClose={closeDialog} />}
    {dialog?.kind === 'balance-query' && <BalanceQuerySheet onClose={closeDialog} />}
    {dialog?.kind === 'rename' && <RenameDialog deviceId={dialog.deviceId} onClose={closeDialog} />}
    {dialog?.kind === 'forget' && (() => {
      const device = state.devices.find(item => item.id === dialog.deviceId);
      const iphone = state.airplayDevices.find(item => item.id === dialog.deviceId);
      if (iphone) return <Confirm title={`移除「${iphone.name}」？`} danger confirmLabel="移除" onClose={closeDialog}
        body={<p>会停止投屏，并删除这张卡的蓝牙绑定、AI 对话和定时任务。</p>}
        onConfirm={() => run('removeAirplay', { id: iphone.id }, '已移除')} />;
      const connected = device?.status === 'online';
      return <Confirm title={`移除「${device?.name ?? '该设备'}」？`} danger confirmLabel={connected ? '断开并移除' : '移除'} onClose={closeDialog}
        body={<p>{connected ? '会先断开这台手机的 Wi‑Fi 调试连接。' : ''}它会从设备列表和所有分组中消失，AI 对话和定时任务一并删除；登记的账号保留为「未绑定设备」。手机下次连接时会作为新设备出现。</p>}
        onConfirm={() => run('forget', { deviceId: dialog.deviceId }, '已移除')} />;
    })()}
  </AppContext.Provider>;
}

function RenameDialog({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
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
        if (result?.restartRequired) toast.push({ tone: 'info', title: '已重命名', detail: '重新开始投屏后，iPhone 的屏幕镜像列表里会显示新名称' });
      } else await window.agenmobi.invoke('rename', { deviceId, name: value });
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  return <Modal title="重命名" onClose={onClose} width={360}
    footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void submit()}>保存</Button></>}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <input aria-label="设备名称" value={name} maxLength={iphone ? 40 : 60} onChange={event => setName(event.target.value)} onFocus={event => event.target.select()} />
    </form>
  </Modal>;
}
