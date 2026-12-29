import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-context';
import { translatePlatformName, useLocale } from '../i18n';
import { BackHome } from './BackHome';
import { WebLatency } from '../web/Latency';
import { Icon } from '../icons';
import { Button, Empty, Menu, useTabIndicator } from '../ui';
import { PlatformIcon } from '../platform-icons';
import { platforms, platformOf } from '../../shared/platforms.mjs';
import { simText, statusLabel } from '../text';
import type { Account, Device, PlatformId } from '../types';

const ALL = '';

/** Accounts are the unit people publish with, so they get their own page: pick accounts, act on the phones that hold them. */
export function AccountsPage() {
  const { t, locale } = useLocale();
  const { state, openAccount } = useApp();
  const tabsRef = useTabIndicator<HTMLDivElement>();
  const [tab, setTab] = useState<PlatformId | ''>(ALL);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  const counts = useMemo(() => {
    const map = new Map<PlatformId, number>();
    for (const account of state.accounts) map.set(account.platform, (map.get(account.platform) ?? 0) + 1);
    return map;
  }, [state.accounts]);
  const allPlatforms = [...platforms, ...state.customPlatforms];
  const tabs = [...platforms.filter(item => counts.has(item.id)), ...state.customPlatforms];
  useEffect(() => { if (tab && !counts.has(tab) && !state.customPlatforms.some(item => item.id === tab)) setTab(ALL); },
    [tab, counts, state.customPlatforms]);

  const deviceOf = (account: Account) => state.devices.find(device => device.id === account.deviceId);
  const term = query.trim().toLowerCase();
  const accounts = state.accounts
    .filter(account => !tab || account.platform === tab)
    .filter(account => {
      if (!term) return true;
      const pf = platformOf(account.platform, state.customPlatforms);
      const pfLabel = pf.id.startsWith('custom-') ? pf.name : translatePlatformName(pf.id, pf.name);
      return [account.handle, account.name, account.note, account.context ?? '', deviceOf(account)?.name ?? '', pf.name, pfLabel]
        .some(value => value.toLowerCase().includes(term));
    })
    .sort((a, b) => allPlatforms.findIndex(item => item.id === a.platform) - allPlatforms.findIndex(item => item.id === b.platform)
      || a.handle.localeCompare(b.handle, locale));

  useEffect(() => {
    setPicked(current => {
      const kept = current.filter(id => state.accounts.some(account => account.id === id));
      return kept.length === current.length ? current : kept;
    });
  }, [state.accounts]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('input:not([type="checkbox"]), textarea, select') || document.querySelector('.modal-backdrop')) return;
      if (event.key === 'Escape' && picked.length) setPicked([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picked.length]);

  const toggle = (id: string) => setPicked(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const allShown = accounts.length > 0 && accounts.every(account => picked.includes(account.id));

  return <section className="page">
    <header className="page-head drag">
      <div className="title">
        <BackHome />
        <h1>{t('accounts.title')}</h1>
        <span className="muted">{state.accounts.length ? t('accounts.count', { count: state.accounts.length }) : ''}</span>
      </div>
      {window.agenmobi.web && <WebLatency />}
      {state.accounts.length > 0 && <Button size="sm" variant="primary" icon="plus" onClick={() => openAccount(undefined, tab ? { platform: tab } : undefined)}>{t('accounts.add')}</Button>}
    </header>

    {state.accounts.length > 0 && <div className="tabs-row wide">
      <div className="tabs tabs-pill" role="tablist" aria-label={t('accounts.platformsAria')} ref={tabsRef}>
        <button type="button" role="tab" aria-selected={!tab} className={!tab ? 'active' : ''} onClick={() => setTab(ALL)}>{t('common.all')}</button>
        {tabs.map(item => {
          const custom = item.id.startsWith('custom-');
          const label = custom ? item.name : translatePlatformName(item.id, item.name);
          return <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
            className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>
            <PlatformIcon platform={item.id} size={16} />{label}<span className="tab-count">{counts.get(item.id) ?? 0}</span>
          </button>;
        })}
      </div>
      <label className="search tabs-search"><Icon name="search" size={14} />
        <input value={query} placeholder={t('accounts.searchPlaceholder')} aria-label={t('accounts.searchAria')} onChange={event => setQuery(event.target.value)} />
      </label>
    </div>}

    <div className="page-body wide">
      {!state.accounts.length ? <Empty icon="user" title={t('accounts.emptyTitle')}
        action={<Button variant="primary" icon="plus" onClick={() => openAccount()}>{t('accounts.add')}</Button>}>
        <p>{t('accounts.emptyDesc1')}</p>
        <p className="hint">{t('accounts.emptyDesc2')}</p>
      </Empty> : !accounts.length ? <p className="muted">{t('accounts.noMatch')}</p> : <div className="acct-table" role="table" aria-label={t('accounts.tableAria')}>
        <div className="acct-row acct-head" role="row">
          <label className="acct-check" role="columnheader">
            <input type="checkbox" checked={allShown} aria-label={t('accounts.selectAllAria')}
              onChange={() => setPicked(allShown ? picked.filter(id => !accounts.some(account => account.id === id))
                : [...new Set([...picked, ...accounts.map(account => account.id)])])} />
          </label>
          <span role="columnheader">{t('accounts.colAccount')}</span><span role="columnheader">{t('accounts.colDevice')}</span><span role="columnheader" className="acct-sim">{t('accounts.colSim')}</span><span />
        </div>
        {accounts.map(account => <AccountRow key={account.id} account={account} device={deviceOf(account)}
          picked={picked.includes(account.id)} onToggle={() => toggle(account.id)} />)}
      </div>}
    </div>

    {picked.length > 0 && <AccountBar ids={picked} onClear={() => setPicked([])} />}
  </section>;
}

function AccountRow({ account, device, picked, onToggle }: { account: Account; device?: Device; picked: boolean; onToggle: () => void }) {
  const { t } = useLocale();
  const { state, run, openAccount } = useApp();
  const platform = platformOf(account.platform, state.customPlatforms);
  const platformLabel = platform.id.startsWith('custom-') ? platform.name : translatePlatformName(platform.id, platform.name);
  const online = device?.status === 'online';
  const sim = device?.sims?.find(item => item.slot === account.simSlot);
  const docPreview = account.context?.trim().split(/\r?\n/).slice(0, 4).join('\n');
  return <div className={`acct-row${picked ? ' picked' : ''}`} role="row">
    <label className="acct-check" role="cell"><input type="checkbox" checked={picked} onChange={onToggle} aria-label={t('accounts.selectAccountAria', { handle: account.handle })} /></label>
    <button type="button" className="acct-main" role="cell" onClick={() => openAccount(account.id)} title={docPreview || t('common.edit')}>
      <PlatformIcon platform={account.platform} size={28} />
      <span className="acct-id">
        <span className="acct-title-line">
          <strong>{account.handle}</strong>
          {account.context?.trim() && <span className="acct-doc-flag" title={docPreview}><Icon name="file" size={13} /></span>}
        </span>
        <span className="muted">{[platformLabel, account.name, account.note].filter(Boolean).join(' · ')}</span>
      </span>
    </button>
    <span className="acct-device" role="cell">
      {device ? <><span className={`dot${online ? ' dot-live' : ''}`} /><span className="grow ellipsis">{device.name}</span>
        {!online && <span className="hint">{statusLabel(device.status)}</span>}</>
        : <span className="tone-warn">{t('accounts.unbound')}</span>}
    </span>
    <span className="acct-sim hint" role="cell">{sim ? simText(sim) : '—'}</span>
    <span role="cell"><Menu items={[
      { label: t('accounts.controlPhone'), icon: 'phone', disabled: !online, onSelect: () => void run('focus', { deviceId: device!.id }) },
      ...(platform.packageName && device?.platform === 'android' ? [{ label: t('accounts.openPlatform', { name: platformLabel }), icon: 'launch' as const, disabled: !online,
        onSelect: () => void run('runJob', { kind: 'launch', deviceIds: [device!.id], packageName: platform.packageName }) }] : []),
      { label: t('common.edit'), icon: 'edit', onSelect: () => openAccount(account.id) },
      { label: t('common.delete'), icon: 'trash', danger: true, onSelect: () => openAccount(account.id, undefined, true) },
    ]} /></span>
  </div>;
}

/** Act on the phones behind the picked accounts. One phone may hold several accounts; it is counted once. */
function AccountBar({ ids, onClear }: { ids: string[]; onClear: () => void }) {
  const { t } = useLocale();
  const { state, run, startJob, openLaunch } = useApp();
  const chosen = state.accounts.filter(account => ids.includes(account.id));
  const deviceIds = [...new Set(chosen.map(account => account.deviceId).filter((id): id is string => Boolean(id)))];
  const online = deviceIds.filter(id => state.devices.find(device => device.id === id)?.status === 'online');
  const android = online.filter(id => state.devices.find(device => device.id === id)?.platform === 'android');
  const kinds = [...new Set(chosen.map(account => account.platform))];
  const only = kinds.length === 1 ? platformOf(kinds[0], state.customPlatforms) : null;
  const onlyLabel = only ? (only.id.startsWith('custom-') ? only.name : translatePlatformName(only.id, only.name)) : '';
  const quickLaunch = android.length === online.length ? only?.packageName : null;
  const skipped = deviceIds.length - online.length;
  return <div className="selbar" role="toolbar" aria-label={t('accounts.barAria')}>
    <span className="selbar-count">{t('accounts.pickedCount', { count: chosen.length })}</span>
    <span className="muted selbar-note">{t('accounts.onlinePhones', { count: online.length })}{skipped ? ` ${t('accounts.offlineSkipped', { count: skipped })}` : ''}{deviceIds.length < chosen.length && chosen.every(a => a.deviceId) ? ` ${t('accounts.dedupedNote')}` : ''}</span>
    <span className="sep" />
    {quickLaunch && only && <Button size="sm" variant="ghost" icon="launch" disabled={!online.length}
      onClick={() => void run('runJob', { kind: 'launch', deviceIds: online, packageName: quickLaunch }, t('accounts.openingPlatform', { name: onlyLabel }))}>{t('accounts.openPlatform', { name: onlyLabel })}</Button>}
    {!quickLaunch && <Button size="sm" variant="ghost" icon="launch" disabled={!online.length} onClick={() => openLaunch(online)}>{t('wall.openApp')}</Button>}
    <Button size="sm" variant="ghost" icon="image" disabled={!android.length} onClick={() => void startJob('pictures', android)}>{t('wall.sendPictures')}</Button>
    <Button size="sm" variant="ghost" icon="camera" disabled={!online.length} onClick={() => void startJob('screenshot', online)}>{t('wall.screenshot')}</Button>
    <Button size="sm" variant="ghost" icon="close" aria-label={t('wall.clearSelection')} title={t('wall.clearSelection')} onClick={onClear} />
  </div>;
}
