import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon } from '../icons';
import { Button, Modal, useToast } from '../ui';
import { messageOf } from '../text';
import type { LaunchableApp } from '../types';

// Android package names and iOS bundle identifiers (which may contain hyphens).
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/;

export function LaunchSheet({ deviceIds, onClose }: { deviceIds: string[]; onClose: () => void }) {
  const { t, locale } = useLocale();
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
      toast.push({ tone: 'info', title: t('launch.openingTitle'), detail: t('launch.openingDetail', { pkg: packageName, count: deviceIds.length }) });
      onClose();
    } catch (error) { toast.error(error, t('launch.openFailed')); } finally { setBusy(false); }
  };

  const sep = locale === 'zh-CN' ? '、' : ', ';

  return <Modal title={t('launch.title')} width={520} onClose={onClose}
    subtitle={targets.length === 1 ? targets[0].name : t('launch.multiSubtitle', {
      count: targets.length,
      names: targets.slice(0, 3).map(device => device.name).join(sep),
      more: targets.length > 3 ? t('launch.multiMore') : '',
    })}
    footer={<>
      <span className="footer-note mono">{packageName || t('launch.footerHint')}</span>
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!packageName} onClick={() => void launch()}>
        {deviceIds.length > 1 ? t('launch.openOnCount', { count: deviceIds.length }) : t('common.open')}</Button>
    </>}>
    <label className="search">
      <Icon name="search" size={16} />
      <input value={query} placeholder={t('launch.searchPlaceholder')} onChange={event => { setQuery(event.target.value); setChoice(''); }}
        onKeyDown={event => { if (event.key === 'Enter' && packageName) void launch(); }} />
    </label>
    <div className="app-list" role="listbox" aria-label={t('launch.listAria')}>
      {!apps && !loadError && <div className="list-state"><span className="spinner" aria-hidden="true" />{t('launch.loadingApps')}</div>}
      {loadError && <div className="list-state text-danger">{loadError}<br /><span className="muted">{t('launch.loadFallback')}</span></div>}
      {filtered.map(app => <button key={app.packageName} type="button" role="option" aria-selected={choice === app.packageName}
        className={choice === app.packageName ? 'selected' : ''} onClick={() => setChoice(app.packageName)}
        onDoubleClick={() => { setChoice(app.packageName); void launch(); }}>
        <span className="app-name mono">{app.name && app.name !== app.packageName ? `${app.name} · ${app.packageName}` : app.packageName}</span>
        {!app.userApp && <span className="hint">{t('launch.systemBadge')}</span>}
        {scanned > 1 && app.devices < scanned && <span className="hint">{t('launch.installedOn', { count: app.devices, total: scanned })}</span>}
        {choice === app.packageName && <Icon name="check" size={16} />}
      </button>)}
      {apps && !filtered.length && <div className="list-state muted">{PACKAGE.test(manual) ? t('launch.willLaunch', { pkg: manual }) : t('launch.noMatch')}</div>}
    </div>
    {apps && apps.some(app => !app.userApp) && <label className="inline-check">
      <input type="checkbox" checked={showSystem} onChange={event => setShowSystem(event.target.checked)} />{t('launch.showSystem')}
    </label>}
  </Modal>;
}
