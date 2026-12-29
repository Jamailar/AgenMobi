import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { BrandMark, Icon, type IconName } from '../icons';
import { Button, Empty, Menu, Modal, useTabIndicator, useToast } from '../ui';
import { VideoCanvas } from '../VideoCanvas';
import { AirplayCard } from '../AirplayCard';
import { canRemove, connectionText, deviceSubtitle, statusLabel } from '../text';
import type { Device } from '../types';
import { PlatformStrip } from '../platform-icons';
import { DeviceTable } from './DeviceTable';
import { WebLatency } from '../web/Latency';

const ALL = '';

export function DevicesPage({ scroll }: { scroll: { left: number; top: number } }) {
  const { t } = useLocale();
  const { state, selected, setSelected, run, openConnect, editGroup, startSync, setPage, openAi, openSettings, openSms } = useApp();
  const web = window.agenmobi.web;
  const androidOnly = Boolean(web) || state.platform === 'win32';
  const [tab, setTab] = useState(ALL);
  const [tableView, setTableView] = useState(() => localStorage.getItem('agenmobi:device-view') === 'table');
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    if (!tableView || !node) return;
    node.scrollTo(scroll.left, scroll.top);
    return () => { scroll.left = node.scrollLeft; scroll.top = node.scrollTop; };
  }, [tableView, scroll]);
  const setView = (table: boolean) => {
    setTableView(table);
    localStorage.setItem('agenmobi:device-view', table ? 'table' : 'wall');
  };
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const [addIphoneOpen, setAddIphoneOpen] = useState(false);
  const [iphoneName, setIphoneName] = useState('');
  const [addingIphone, setAddingIphone] = useState(false);
  const connectMenu = useRef<HTMLDivElement>(null);
  const tabsRef = useTabIndicator<HTMLDivElement>();

  useEffect(() => {
    if (!connectMenuOpen) return;
    const close = (event: MouseEvent) => {
      if (!connectMenu.current?.contains(event.target as Node)) setConnectMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setConnectMenuOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, [connectMenuOpen]);

  const group = state.groups.find(item => item.id === tab);
  useEffect(() => { if (tab && !group) setTab(ALL); }, [tab, group]);

  const devices = useMemo(() => state.devices
    .filter(device => !group || group.deviceIds.includes(device.id))
    .sort((a, b) => rank(a) - rank(b)), [state.devices, group]);
  const registered = devices.filter(device => device.registered !== false);
  const airplayDevices = state.airplayDevices ?? [];
  const online = state.devices.filter(device => device.status === 'online').length +
    airplayDevices.filter(device => device.status === 'online').length;
  const selectable = devices.filter(device => device.registered !== false && device.status === 'online').map(device => device.id);
  const smsCount = state.devices.reduce((count, device) => count + (device.sms?.count ?? 0), 0);
  const session = state.group;
  const syncingThis = group && session?.groupId === group.id;
  const groupOnline = group ? devices.filter(device => device.status === 'online').length : 0;
  // The workflow button doubles as the activity indicator: running AI runs and batch jobs, and runs waiting for you.
  const waiting = state.deviceAgent.runs.filter(item => item.confirmation).length;
  const liveWork = state.deviceAgent.runs.filter(item => item.status === 'running' || item.status === 'queued').length
    + state.jobs.filter(job => job.targets.some(target => target.status === 'queued' || target.status === 'running')).length;

  // Stream only cards on screen.
  const signature = devices.map(device => `${device.id}:${device.status}`).join('|');
  useEffect(() => {
    if (tableView) { setVisibleIds([]); return; }
    const live = new Set(devices.filter(device => device.status === 'online').map(device => device.id));
    if (typeof IntersectionObserver === 'undefined') { setVisibleIds([...live]); return; }
    const showing = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.deviceId;
        if (!id || !live.has(id)) continue;
        if (entry.isIntersecting) showing.add(id); else showing.delete(id);
      }
      setVisibleIds([...showing].sort());
    }, { rootMargin: '160px' });
    document.querySelectorAll<HTMLElement>('[data-device-id]').forEach(card => observer.observe(card));
    return () => observer.disconnect();
  }, [signature, tableView]);
  useEffect(() => { void window.agenmobi.invoke('setVisible', { deviceIds: visibleIds }).catch(() => {}); }, [visibleIds.join('|')]);
  useEffect(() => () => { void window.agenmobi.invoke('setVisible', { deviceIds: [] }).catch(() => {}); }, []);

  // ⌘A selects every online device in view, Esc clears the selection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('input, textarea, select') || document.querySelector('.modal-backdrop')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && selectable.length) {
        event.preventDefault();
        setSelected(selectable);
      } else if (event.key === 'Escape' && selected.length) setSelected([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectable.join('|'), selected.length]);

  const toggle = (id: string) => setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

  const card = (device: Device, index: number) => <DeviceCard key={device.id} order={index + (group ? 0 : airplayDevices.length)} device={device} streaming={visibleIds.includes(device.id)}
          selected={selected.includes(device.id)} selecting={selected.length > 0} onToggle={() => toggle(device.id)} />;

  return <section className="page">
    <header className="page-head wall-bar drag">
      {web && <div className="web-brand"><BrandMark size={28} /><strong>AgenMobi</strong><span>{state.host}</span></div>}
      <div className="tabs tabs-pill" role="tablist" aria-label={t('wall.groupsAria')} ref={tabsRef}>
        <button type="button" role="tab" aria-selected={!group} className={!group ? 'active' : ''} onClick={() => setTab(ALL)}
          title={state.devices.length || airplayDevices.length ? t('wall.onlineCountTitle', { count: online }) : undefined}>
          {t('common.all')}{(state.devices.length > 0 || airplayDevices.length > 0) && <span className="tab-count">{online}{web && " / " + state.devices.length}</span>}
        </button>
        {state.groups.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
          className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>
          {session?.groupId === item.id && <span className="dot dot-live" />}{item.name}
        </button>)}
        {state.devices.length > 0 && <button type="button" className="tab-add" title={selected.length ? t('wall.saveSelectedAsGroup') : t('wall.newGroup')}
          aria-label={t('wall.newGroup')} onClick={() => editGroup(undefined, selected.length ? selected : undefined)}><Icon name="plus" size={14} /></button>}
      </div>
      {group && <div className="tabs-actions">
        <Button size="sm" variant="ghost" icon="edit" aria-label={t('wall.editGroup')} title={t('wall.editGroup')} onClick={() => editGroup(group.id)} />
        {syncingThis
          ? <Button size="sm" variant="secondary" onClick={() => void run('stopGroup', undefined, t('app.syncStopped'))}>{t('wall.stopSync')}</Button>
          : <Button size="sm" variant="ghost" icon="groups" disabled={groupOnline < 2 || Boolean(session)}
            title={session ? t('wall.syncAlreadyActive') : groupOnline < 2 ? t('wall.syncNeedTwoOnline') : t('wall.syncHint')}
            onClick={() => startSync(group.id)}>{t('wall.sync')}</Button>}
      </div>}
      <span className="grow" />
      {web && <WebLatency />}
      <div className="device-view" role="group" aria-label={t('wall.viewAria')}>
        <button type="button" className="tool-btn" aria-pressed={!tableView} title={t('wall.viewWall')} aria-label={t('wall.viewWall')} onClick={() => setView(false)}>
          <Icon name="wall" size={16} />
        </button>
        <button type="button" className="tool-btn" aria-pressed={tableView} title={t('wall.viewTable')} aria-label={t('wall.viewTable')} onClick={() => setView(true)}>
          <Icon name="table" size={16} />
        </button>
      </div>
      <nav className="wall-tools" aria-label={t('wall.toolsAria')}>
        {!web && <><Button size="sm" variant="ghost" icon="sms" onClick={openSms} title={t('wall.smsInboxTitle')}>
          {t('wall.sms')}{smsCount > 0 && <span className="sms-count">{smsCount}</span>}
        </Button>
        {state.platform !== 'win32' && <ToolButton icon="broadcast" label={t('media.title')} onClick={() => setPage('media')} />}</>}
        <ToolButton icon="user" label={t('wall.accounts')} onClick={() => setPage('accounts')} />
        {web ? <ToolButton icon="settings" label={t('web.console')} badge={liveWork || undefined} onClick={() => openSettings()} />
          : <ToolButton icon="flow" label={t('wall.workflows')} badge={liveWork || undefined} warn={waiting > 0 || !state.agent.ready}
          onClick={() => openAi(waiting > 0 ? 'activity' : 'templates')} />}
      </nav>
      {androidOnly ? <Button size="sm" variant="primary" icon="plus" onClick={openConnect}>{t('wall.connect')}</Button>
        : <div className="menu" ref={connectMenu}>
        <Button size="sm" variant="primary" icon="plus" aria-expanded={connectMenuOpen}
          aria-haspopup="menu" onClick={() => setConnectMenuOpen(current => !current)}>{t('wall.connect')}</Button>
        {connectMenuOpen && <div className="menu-pop" role="menu">
          <button type="button" role="menuitem" onClick={() => { setConnectMenuOpen(false); openConnect(); }}>
            <Icon name="phone" size={15} />{t('wall.connectAndroid')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            setConnectMenuOpen(false);
            setIphoneName(`iPhone ${airplayDevices.length + 1}`);
            setAddIphoneOpen(true);
          }}><Icon name="wifi" size={15} />{t('wall.connectIphoneAirplay')}</button>
        </div>}
      </div>}
    </header>

    <div className="page-body" ref={body}>
      {state.devices.length > 0 && !state.adbPath ? <div className="notice notice-danger">
        <span>{t('wall.adbMissing')}</span>
        <span className="row">
          <Button size="sm" variant="ghost" onClick={() => void run('openAdbDownload')}>{t('common.download')}</Button>
          <Button size="sm" variant="ghost" onClick={() => void run('setAdbPath')}>{t('wall.chooseAdb')}</Button>
        </span>
      </div> : state.devices.length > 0 && state.adbError && <div className="notice notice-danger"><span>{state.adbError}</span></div>}

      {tableView ? registered.length > 0
        ? <DeviceTable devices={registered} onToggle={toggle} />
        : <Empty icon="table" title={t('wall.noRegisteredDevices')}
          action={<Button onClick={() => setView(false)}>{t('wall.showDeviceWall')}</Button>} />
      : (devices.length > 0 || (!group && airplayDevices.length > 0)) ? <div className={web ? "web-wall" : "grid"}>
        {!group && airplayDevices.map((device, index) => <AirplayCard key={device.id} device={device} order={index} />)}
        {web ? <>
          {selectable.length > 0 && <div className="web-online grid">{devices.filter(device => device.status === 'online').map(card)}</div>}
          {devices.some(device => device.status !== 'online') && <div className="web-inactive">{devices.filter(device => device.status !== 'online').map(card)}</div>}
        </> : devices.map(card)}
      </div> : state.devices.length ? <Empty icon="groups" title={t('wall.emptyGroupTitle')}
        action={<Button onClick={() => group && editGroup(group.id)}>{t('wall.addDevices')}</Button>} />
        : <Empty icon="phone" title={t('wall.emptyTitle')}
          action={<Button variant="primary" icon="plus" onClick={() => androidOnly ? openConnect() : setConnectMenuOpen(true)}>{t('wall.connectDevice')}</Button>} />}
    </div>

    {!web && <button type="button" className="fab-settings" onClick={() => openSettings()} title={t('wall.settings')} aria-label={t('wall.settings')}>
      <Icon name="settings" size={18} />
      {state.adbError && <span className="dot dot-danger" />}
    </button>}
    {selected.length > 0 && <SelectionBar />}
    {addIphoneOpen && <Modal title={t('wall.addIphoneTitle')} width={420} onClose={() => setAddIphoneOpen(false)}>
      <form className="form" onSubmit={async event => {
        event.preventDefault();
        if (!iphoneName.trim() || addingIphone) return;
        setAddingIphone(true);
        try {
          const added = await run('addAirplay', { name: iphoneName.trim() });
          if (added !== undefined) setAddIphoneOpen(false);
        } finally { setAddingIphone(false); }
      }}>
        <label>{t('app.deviceNameLabel')}<input value={iphoneName} maxLength={50} autoFocus
          onChange={event => setIphoneName(event.target.value)} /></label>
        <Button variant="primary" loading={addingIphone} disabled={!iphoneName.trim()} type="submit">{t('common.add')}</Button>
      </form>
    </Modal>}
  </section>;
}

function ToolButton({ icon, label, badge, warn, onClick }: { icon: IconName; label: string; badge?: number; warn?: boolean; onClick: () => void }) {
  const { t } = useLocale();
  return <button type="button" className="tool-btn" onClick={onClick} title={label} aria-label={badge ? t('wall.toolRunningAria', { label, count: badge }) : label}>
    <Icon name={icon} size={17} />
    {badge ? <span className={`tool-badge${warn ? ' warn' : ''}`}>{badge}</span> : warn ? <span className="dot dot-warn" /> : null}
  </button>;
}

function rank(device: Device) {
  return { pending: 0, unauthorized: 1, preparing: 1, online: 2, unsupported: 3, offline: 3 }[device.status];
}

function stateLine(device: Device, leader: boolean, t: ReturnType<typeof useLocale>['t']) {
  if (device.status !== 'online') return { text: statusLabel(device.status), tone: device.status === 'offline' ? '' : 'warn' };
  if (device.control === 'ai' || device.control === 'taking_over') {
    return { text: device.control === 'ai' ? t('control.ai') : t('wall.takingOver'), tone: 'ai' };
  }
  if (device.control === 'group') return { text: leader ? t('wall.syncLeader') : t('wall.syncing'), tone: 'live' };
  if (device.control === 'busy') return { text: t('wall.runningTask'), tone: '' };
  if (device.mirror === 'error') return { text: t('wall.mirrorError'), tone: 'danger' };
  return { text: device.connection ? t('wall.onlineWithConn', { conn: connectionText[device.connection] }) : t('status.online'), tone: 'live' };
}

function DeviceCard({ device, streaming, selected, selecting, onToggle, order }:
  { device: Device; streaming: boolean; selected: boolean; selecting: boolean; onToggle: () => void; order: number }) {
  const { t } = useLocale();
  const { state, ports, run, rename, forget } = useApp();
  const toast = useToast();
  const [reconnecting, setReconnecting] = useState(false);
  const online = device.status === 'online';
  const registered = device.registered !== false;
  const line = stateLine(device, state.group?.leaderId === device.id, t);
  const mod = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+';
  const open = () => void run('focus', { deviceId: device.id });
  const reconnect = async () => {
    setReconnecting(true);
    try {
      const connected = await run<boolean>('reconnectDevice', { deviceId: device.id });
      if (connected === false) toast.push({ tone: 'warn', title: t('wall.reconnectFailed', { name: device.name }),
        detail: t('wall.reconnectFailedDetail') });
    } finally { setReconnecting(false); }
  };

  return <article className={`card${selected ? ' selected' : ''}${online ? '' : ' dim'}${line.tone === 'ai' ? ' ai' : ''}`} data-device-id={device.id}
    style={{ '--i': Math.min(order, 16) } as CSSProperties}>
    <div className="card-screen">
      {!online && window.agenmobi.web ? <Icon name={device.status === 'unauthorized' ? 'usb' : 'phone'} size={21} /> :
      <button type="button" className="card-open" disabled={!online || !registered}
        onClick={event => (selecting || event.metaKey || event.shiftKey) && registered ? onToggle() : open()}
        title={online && registered ? (selecting ? t('wall.clickToSelect') : t('wall.clickToControl', { mod })) : undefined}
        aria-label={selecting ? t('wall.selectDeviceAria', { name: device.name }) : t('wall.controlDeviceAria', { name: device.name })}>
        <VideoCanvas key={`${device.id}:${ports[device.id]?.generation ?? 0}`} port={streaming ? ports[device.id]?.port : undefined}
          label={t('wall.screenAria', { name: device.name })} placeholder={online ? '' : statusLabel(device.status)} />
      </button>}
      {registered && online && <label className={`check${selected ? ' on' : ''}`}>
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={t('wall.selectDeviceAria', { name: device.name })} />
        <Icon name="check" size={12} strokeWidth={2.4} />
      </label>}
    </div>
    <div className="card-foot">
      <div className="card-name">
        <strong title={deviceSubtitle(device)}>{device.name}</strong>
        <span className={`card-state tone-${line.tone || 'muted'}`}>{line.tone === 'ai' && <Icon name="ai" size={11} />}{line.text}</span>
        <PlatformStrip platforms={state.accounts.filter(account => account.deviceId === device.id).map(account => account.platform)} size={14} />
      </div>
      {registered && <Menu items={[
        { label: t('wall.control'), icon: 'phone', disabled: !online, onSelect: open },
        { label: t('app.renameTitle'), icon: 'edit', onSelect: () => rename(device.id) },
        { label: canRemove(device) ? t('common.remove') : t('wall.removeUnplugCable'), icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />}
    </div>
    {device.canReconnect && device.status === 'offline' &&
      <div className="card-action"><Button size="sm" icon="refresh" loading={reconnecting}
        onClick={() => void reconnect()}>{reconnecting ? t('wall.reconnecting') : t('wall.reconnect')}</Button></div>}
    {device.status === 'pending' && <PendingLink device={device} />}
    {device.status === 'unauthorized' && <p className="card-hint">{device.platform === 'ios' ? device.error || t('wall.trustMacHint') : t('wall.allowUsbHint')}</p>}
    {(device.status === 'preparing' || device.status === 'unsupported') && device.error && <p className="card-hint">{device.error}</p>}
    {device.error && device.status === 'online' && <p className="card-hint tone-danger">{device.error}</p>}
  </article>;
}

function PendingLink({ device }: { device: Device }) {
  const { t } = useLocale();
  const { state, run } = useApp();
  const candidates = state.devices.filter(other => other.id !== device.id && other.status === 'offline' && other.registered !== false);
  return <div className="pending">
    <p>{t('wall.pendingPrompt')}</p>
    <div className="row">
      <Button size="sm" variant="primary" onClick={() => void run('link', { deviceId: device.id, existingId: null })}>{t('wall.newDevice')}</Button>
      {candidates.length > 0 && <select defaultValue="" aria-label={t('wall.selectPreviousAria')}
        onChange={event => { if (event.target.value) void run('link', { deviceId: device.id, existingId: event.target.value }); }}>
        <option value="">{t('wall.previouslyConnected')}</option>
        {candidates.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
      </select>}
    </div>
  </div>;
}

function SelectionBar() {
  const { t } = useLocale();
  const { selected, setSelected, startJob, openLaunch, editGroup } = useApp();
  return <div className="selbar" role="toolbar" aria-label={t('wall.selectionBarAria')}>
    <span className="selbar-count">{t('wall.selectedCount', { count: selected.length })}</span>
    <span className="sep" />
    <Button size="sm" variant="ghost" icon="launch" onClick={() => openLaunch(selected)}>{t('wall.openApp')}</Button>
    <Button size="sm" variant="ghost" icon="image" onClick={() => void startJob('pictures', selected)}>{t('wall.sendPictures')}</Button>
    {window.agenmobi.web && <Button size="sm" variant="ghost" icon="file" onClick={() => void startJob('videos', selected)}>{t('job.kind.videos')}</Button>}
    <Button size="sm" variant="ghost" icon="apk" onClick={() => void startJob('install', selected)}>{t('wall.installApk')}</Button>
    <Button size="sm" variant="ghost" icon="camera" onClick={() => void startJob('screenshot', selected)}>{t('wall.screenshot')}</Button>
    <span className="sep" />
    <Button size="sm" variant="ghost" onClick={() => editGroup(undefined, selected)}>{t('wall.saveAsGroup')}</Button>
    <Button size="sm" variant="ghost" icon="close" aria-label={t('wall.clearSelection')} title={t('wall.clearSelection')} onClick={() => setSelected([])} />
  </div>;
}
