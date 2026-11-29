import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-context';
import { Icon } from '../icons';
import { Button, Modal, useToast } from '../ui';
import { messageOf } from '../text';
import type { LaunchableApp } from '../types';

// Android package names and iOS bundle identifiers (which may contain hyphens).
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/;

export function LaunchSheet({ deviceIds, onClose }: { deviceIds: string[]; onClose: () => void }) {
  const { state } = useApp();
  const toast = useToast();
  const [apps, setApps] = useState<LaunchableApp[]>();
  const [scanned, setScanned] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showSystem, setShowSystem] = useState(false);
  const targets = deviceIds.map(id => state.devices.find(device => device.id === id)).filter(device => !!device);

  useEffect(() => {
    let alive = true;
    window.agenmobi.invoke<{ apps: LaunchableApp[]; scanned: number }>('listApps', { deviceIds })
      .then(result => { if (alive) { setApps(result.apps); setScanned(result.scanned); } })
      .catch(error => { if (alive) setLoadError(messageOf(error)); });
    return () => { alive = false; };
  }, [deviceIds.join('|')]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (apps ?? []).filter(app => (showSystem || app.userApp || term) && (!term || app.packageName.toLowerCase().includes(term) || Boolean(app.name?.toLowerCase().includes(term))));
  }, [apps, query, showSystem]);
  const manual = query.trim();
  const packageName = choice || (PACKAGE.test(manual) ? manual : '');

  const launch = async () => {
    if (!packageName) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('runJob', { kind: 'launch', deviceIds, packageName });
      toast.push({ tone: 'info', title: '正在打开', detail: `${packageName} · ${deviceIds.length} 台` });
      onClose();
    } catch (error) { toast.error(error, '打开失败'); } finally { setBusy(false); }
  };

  return <Modal title="打开应用" width={520} onClose={onClose}
    subtitle={targets.length === 1 ? targets[0].name : `${targets.length} 台设备：${targets.slice(0, 3).map(device => device.name).join('、')}${targets.length > 3 ? ' 等' : ''}`}
    footer={<>
      <span className="footer-note mono">{packageName || '选择应用，或直接输入包名'}</span>
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!packageName} onClick={() => void launch()}>
        {deviceIds.length > 1 ? `在 ${deviceIds.length} 台上打开` : '打开'}</Button>
    </>}>
    <label className="search">
      <Icon name="search" size={16} />
      <input value={query} placeholder="搜索包名，例如 com.tencent.mm" onChange={event => { setQuery(event.target.value); setChoice(''); }}
        onKeyDown={event => { if (event.key === 'Enter' && packageName) void launch(); }} />
    </label>
    <div className="app-list" role="listbox" aria-label="已安装应用">
      {!apps && !loadError && <div className="list-state"><span className="spinner" aria-hidden="true" />正在读取已安装应用…</div>}
      {loadError && <div className="list-state text-danger">{loadError}<br /><span className="muted">仍可直接输入包名启动。</span></div>}
      {filtered.map(app => <button key={app.packageName} type="button" role="option" aria-selected={choice === app.packageName}
        className={choice === app.packageName ? 'selected' : ''} onClick={() => setChoice(app.packageName)}
        onDoubleClick={() => { setChoice(app.packageName); void launch(); }}>
        <span className="app-name mono">{app.name && app.name !== app.packageName ? `${app.name} · ${app.packageName}` : app.packageName}</span>
        {!app.userApp && <span className="hint">系统</span>}
        {scanned > 1 && app.devices < scanned && <span className="hint">{app.devices}/{scanned} 台已安装</span>}
        {choice === app.packageName && <Icon name="check" size={16} />}
      </button>)}
      {apps && !filtered.length && <div className="list-state muted">{PACKAGE.test(manual) ? `将启动 ${manual}` : '没有匹配的应用'}</div>}
    </div>
    {apps && apps.some(app => !app.userApp) && <label className="inline-check">
      <input type="checkbox" checked={showSystem} onChange={event => setShowSystem(event.target.checked)} />显示系统应用
    </label>}
  </Modal>;
}
