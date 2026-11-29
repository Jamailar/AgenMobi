import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useApp } from '../app-context';
import { Icon, type IconName } from '../icons';
import { Button, Empty, Menu, Modal, useTabIndicator, useToast } from '../ui';
import { VideoCanvas } from '../VideoCanvas';
import { AirplayCard } from '../AirplayCard';
import { canRemove, connectionText, deviceSubtitle, statusText } from '../text';
import type { Device } from '../types';
import { PlatformStrip } from '../platform-icons';
import { DeviceTable } from './DeviceTable';

const ALL = '';

export function DevicesPage() {
  const { state, selected, setSelected, run, openConnect, editGroup, startSync, setPage, openAi, openSettings, openSms } = useApp();
  const [tab, setTab] = useState(ALL);
  const [tableView, setTableView] = useState(() => localStorage.getItem('agenmobi:device-view') === 'table');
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

  return <section className="page">
    <header className="page-head wall-bar drag">
      <div className="tabs tabs-pill" role="tablist" aria-label="分组" ref={tabsRef}>
        <button type="button" role="tab" aria-selected={!group} className={!group ? 'active' : ''} onClick={() => setTab(ALL)}
          title={state.devices.length || airplayDevices.length ? `${online} 台在线` : undefined}>
          全部{(state.devices.length > 0 || airplayDevices.length > 0) && <span className="tab-count">{online}</span>}
        </button>
        {state.groups.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
          className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>
          {session?.groupId === item.id && <span className="dot dot-live" />}{item.name}
        </button>)}
        {state.devices.length > 0 && <button type="button" className="tab-add" title={selected.length ? '把选中的设备存为分组' : '新建分组'}
          aria-label="新建分组" onClick={() => editGroup(undefined, selected.length ? selected : undefined)}><Icon name="plus" size={14} /></button>}
      </div>
      {group && <div className="tabs-actions">
        <Button size="sm" variant="ghost" icon="edit" aria-label="编辑分组" title="编辑分组" onClick={() => editGroup(group.id)} />
        {syncingThis
          ? <Button size="sm" variant="secondary" onClick={() => void run('stopGroup', undefined, '已停止同步')}>停止同步</Button>
          : <Button size="sm" variant="ghost" icon="groups" disabled={groupOnline < 2 || Boolean(session)}
            title={session ? '已有分组在同步' : groupOnline < 2 ? '至少需要两台在线设备' : '在一台上操作，其余设备同步执行'}
            onClick={() => startSync(group.id)}>同步</Button>}
      </div>}
      <span className="grow" />
      <div className="device-view" role="group" aria-label="设备视图">
        <button type="button" className="tool-btn" aria-pressed={!tableView} title="设备墙" aria-label="设备墙" onClick={() => setView(false)}>
          <Icon name="wall" size={16} />
        </button>
        <button type="button" className="tool-btn" aria-pressed={tableView} title="表格" aria-label="表格" onClick={() => setView(true)}>
          <Icon name="table" size={16} />
        </button>
      </div>
      <nav className="wall-tools" aria-label="功能">
        <Button size="sm" variant="ghost" icon="sms" onClick={openSms} title="短信收件箱">
          短信{smsCount > 0 && <span className="sms-count">{smsCount}</span>}
        </Button>
        <ToolButton icon="user" label="账号" onClick={() => setPage('accounts')} />
        <ToolButton icon="flow" label="工作流" badge={liveWork || undefined} warn={waiting > 0 || !state.agent.ready}
          onClick={() => openAi(waiting > 0 ? 'activity' : 'templates')} />
      </nav>
      <div className="menu" ref={connectMenu}>
        <Button size="sm" variant="primary" icon="plus" aria-expanded={connectMenuOpen}
          aria-haspopup="menu" onClick={() => setConnectMenuOpen(current => !current)}>接入</Button>
        {connectMenuOpen && <div className="menu-pop" role="menu">
          <button type="button" role="menuitem" onClick={() => { setConnectMenuOpen(false); openConnect(); }}>
            <Icon name="phone" size={15} />Android 手机
          </button>
          <button type="button" role="menuitem" onClick={() => {
            setConnectMenuOpen(false);
            setIphoneName(`iPhone ${airplayDevices.length + 1}`);
            setAddIphoneOpen(true);
          }}><Icon name="wifi" size={15} />iPhone 无线投屏</button>
        </div>}
      </div>
    </header>

    <div className="page-body">
      {state.devices.length > 0 && !state.adbPath ? <div className="notice notice-danger">
        <span>找不到 adb，无法发现安卓设备。请先安装 Android Platform Tools。</span>
        <span className="row">
          <Button size="sm" variant="ghost" onClick={() => void run('openAdbDownload')}>下载</Button>
          <Button size="sm" variant="ghost" onClick={() => void run('setAdbPath')}>选择 adb…</Button>
        </span>
      </div> : state.devices.length > 0 && state.adbError && <div className="notice notice-danger"><span>{state.adbError}</span></div>}

      {tableView ? registered.length > 0
        ? <DeviceTable devices={registered} onToggle={toggle} />
        : <Empty icon="table" title="暂无已登记的手机"
          action={<Button onClick={() => setView(false)}>查看设备墙</Button>} />
      : (devices.length > 0 || (!group && airplayDevices.length > 0)) ? <div className="grid">
        {!group && airplayDevices.map((device, index) => <AirplayCard key={device.id} device={device} order={index} />)}
        {devices.map((device, index) => <DeviceCard key={device.id} order={index + (group ? 0 : airplayDevices.length)} device={device} streaming={visibleIds.includes(device.id)}
          selected={selected.includes(device.id)} selecting={selected.length > 0} onToggle={() => toggle(device.id)} />)}
      </div> : state.devices.length ? <Empty icon="groups" title="这个分组还没有设备"
        action={<Button onClick={() => group && editGroup(group.id)}>添加设备</Button>} />
        : <Empty icon="phone" title="接入第一台手机"
          action={<Button variant="primary" icon="plus" onClick={() => setConnectMenuOpen(true)}>接入设备</Button>} />}
    </div>

    <button type="button" className="fab-settings" onClick={() => openSettings()} title="设置" aria-label="设置">
      <Icon name="settings" size={18} />
      {state.adbError && <span className="dot dot-danger" />}
    </button>
    {selected.length > 0 && <SelectionBar />}
    {addIphoneOpen && <Modal title="接入 iPhone" width={420} onClose={() => setAddIphoneOpen(false)}>
      <form className="form" onSubmit={async event => {
        event.preventDefault();
        if (!iphoneName.trim() || addingIphone) return;
        setAddingIphone(true);
        try {
          const added = await run('addAirplay', { name: iphoneName.trim() });
          if (added !== undefined) setAddIphoneOpen(false);
        } finally { setAddingIphone(false); }
      }}>
        <label>设备名称<input value={iphoneName} maxLength={50} autoFocus
          onChange={event => setIphoneName(event.target.value)} /></label>
        <Button variant="primary" loading={addingIphone} disabled={!iphoneName.trim()} type="submit">添加</Button>
      </form>
    </Modal>}
  </section>;
}

function ToolButton({ icon, label, badge, warn, onClick }: { icon: IconName; label: string; badge?: number; warn?: boolean; onClick: () => void }) {
  return <button type="button" className="tool-btn" onClick={onClick} title={label} aria-label={badge ? `${label}（${badge} 个进行中）` : label}>
    <Icon name={icon} size={17} />
    {badge ? <span className={`tool-badge${warn ? ' warn' : ''}`}>{badge}</span> : warn ? <span className="dot dot-warn" /> : null}
  </button>;
}

function rank(device: Device) {
  return { pending: 0, unauthorized: 1, preparing: 1, online: 2, unsupported: 3, offline: 3 }[device.status];
}

function stateLine(device: Device, leader: boolean) {
  if (device.status !== 'online') return { text: statusText[device.status], tone: device.status === 'offline' ? '' : 'warn' };
  if (device.control === 'ai' || device.control === 'taking_over') {
    return { text: device.control === 'ai' ? 'AI 控制中' : '正在收回', tone: 'ai' };
  }
  if (device.control === 'group') return { text: leader ? '同步 · 主控' : '同步中', tone: 'live' };
  if (device.control === 'busy') return { text: '执行任务中', tone: '' };
  if (device.mirror === 'error') return { text: '画面异常', tone: 'danger' };
  return { text: device.connection ? `在线 · ${connectionText[device.connection]}` : '在线', tone: 'live' };
}

function DeviceCard({ device, streaming, selected, selecting, onToggle, order }:
  { device: Device; streaming: boolean; selected: boolean; selecting: boolean; onToggle: () => void; order: number }) {
  const { state, ports, run, rename, forget } = useApp();
  const toast = useToast();
  const [reconnecting, setReconnecting] = useState(false);
  const online = device.status === 'online';
  const registered = device.registered !== false;
  const line = stateLine(device, state.group?.leaderId === device.id);
  const open = () => void run('focus', { deviceId: device.id });
  const reconnect = async () => {
    setReconnecting(true);
    try {
      const connected = await run<boolean>('reconnectDevice', { deviceId: device.id });
      if (connected === false) toast.push({ tone: 'warn', title: `未能重连 ${device.name}`,
        detail: '确认手机已开启无线调试并连到同一 Wi-Fi。也可在「接入设备」里输入无线调试页面上的当前 IP 地址和端口。' });
    } finally { setReconnecting(false); }
  };

  return <article className={`card${selected ? ' selected' : ''}${online ? '' : ' dim'}${line.tone === 'ai' ? ' ai' : ''}`} data-device-id={device.id}
    style={{ '--i': Math.min(order, 16) } as CSSProperties}>
    <div className="card-screen">
      <button type="button" className="card-open" disabled={!online || !registered}
        onClick={event => (selecting || event.metaKey || event.shiftKey) && registered ? onToggle() : open()}
        title={online && registered ? (selecting ? '点击选择' : '点击操控 · ⌘点击多选') : undefined}
        aria-label={selecting ? `选择 ${device.name}` : `操控 ${device.name}`}>
        <VideoCanvas key={`${device.id}:${ports[device.id]?.generation ?? 0}`} port={streaming ? ports[device.id]?.port : undefined}
          label={`${device.name} 画面`} placeholder={online ? '' : statusText[device.status]} />
      </button>
      {registered && online && <label className={`check${selected ? ' on' : ''}`}>
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`选择 ${device.name}`} />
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
        { label: '操控', icon: 'phone', disabled: !online, onSelect: open },
        { label: '重命名', icon: 'edit', onSelect: () => rename(device.id) },
        { label: canRemove(device) ? '移除' : '移除（先拔掉数据线）', icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />}
    </div>
    {device.canReconnect && device.status === 'offline' &&
      <div className="card-action"><Button size="sm" icon="refresh" loading={reconnecting}
        onClick={() => void reconnect()}>{reconnecting ? '正在重连…' : '重连'}</Button></div>}
    {device.status === 'pending' && <PendingLink device={device} />}
    {device.status === 'unauthorized' && <p className="card-hint">{device.platform === 'ios' ? device.error || '在 iPhone 上点「信任」此电脑' : '在手机上允许 USB 调试'}</p>}
    {(device.status === 'preparing' || device.status === 'unsupported') && device.error && <p className="card-hint">{device.error}</p>}
    {device.error && device.status === 'online' && <p className="card-hint tone-danger">{device.error}</p>}
  </article>;
}

function PendingLink({ device }: { device: Device }) {
  const { state, run } = useApp();
  const candidates = state.devices.filter(other => other.id !== device.id && other.status === 'offline' && other.registered !== false);
  return <div className="pending">
    <p>这是新设备，还是以前连过的？</p>
    <div className="row">
      <Button size="sm" variant="primary" onClick={() => void run('link', { deviceId: device.id, existingId: null })}>新设备</Button>
      {candidates.length > 0 && <select defaultValue="" aria-label="选择以前的设备"
        onChange={event => { if (event.target.value) void run('link', { deviceId: device.id, existingId: event.target.value }); }}>
        <option value="">以前连过的…</option>
        {candidates.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
      </select>}
    </div>
  </div>;
}

function SelectionBar() {
  const { selected, setSelected, startJob, openLaunch, editGroup } = useApp();
  return <div className="selbar" role="toolbar" aria-label="对选中设备操作">
    <span className="selbar-count">{selected.length} 台</span>
    <span className="sep" />
    <Button size="sm" variant="ghost" icon="launch" onClick={() => openLaunch(selected)}>打开应用</Button>
    <Button size="sm" variant="ghost" icon="image" onClick={() => void startJob('pictures', selected)}>发送图片</Button>
    <Button size="sm" variant="ghost" icon="apk" onClick={() => void startJob('install', selected)}>安装 APK</Button>
    <Button size="sm" variant="ghost" icon="camera" onClick={() => void startJob('screenshot', selected)}>截图</Button>
    <span className="sep" />
    <Button size="sm" variant="ghost" onClick={() => editGroup(undefined, selected)}>存为分组</Button>
    <Button size="sm" variant="ghost" icon="close" aria-label="取消选择 (Esc)" title="取消选择 (Esc)" onClick={() => setSelected([])} />
  </div>;
}
