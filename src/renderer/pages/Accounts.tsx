import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-context';
import { BackHome } from './BackHome';
import { Icon } from '../icons';
import { Button, Empty, Menu, useTabIndicator } from '../ui';
import { PlatformIcon } from '../platform-icons';
import { platforms, platformOf } from '../../shared/platforms.mjs';
import { simText, statusText } from '../text';
import type { Account, Device, PlatformId } from '../types';

const ALL = '';

/** Accounts are the unit people publish with, so they get their own page: pick accounts, act on the phones that hold them. */
export function AccountsPage() {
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
    .filter(account => !term || [account.handle, account.name, account.note, deviceOf(account)?.name ?? '', platformOf(account.platform, state.customPlatforms).name]
      .some(value => value.toLowerCase().includes(term)))
    .sort((a, b) => allPlatforms.findIndex(item => item.id === a.platform) - allPlatforms.findIndex(item => item.id === b.platform)
      || a.handle.localeCompare(b.handle));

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
        <h1>账号</h1>
        <span className="muted">{state.accounts.length ? `${state.accounts.length} 个` : ''}</span>
      </div>
      {state.accounts.length > 0 && <Button size="sm" variant="primary" icon="plus" onClick={() => openAccount(undefined, tab ? { platform: tab } : undefined)}>添加账号</Button>}
    </header>

    {state.accounts.length > 0 && <div className="tabs-row wide">
      <div className="tabs tabs-pill" role="tablist" aria-label="平台" ref={tabsRef}>
        <button type="button" role="tab" aria-selected={!tab} className={!tab ? 'active' : ''} onClick={() => setTab(ALL)}>全部</button>
        {tabs.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
          className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>
          <PlatformIcon platform={item.id} size={16} />{item.name}<span className="tab-count">{counts.get(item.id) ?? 0}</span>
        </button>)}
      </div>
      <label className="search tabs-search"><Icon name="search" size={14} />
        <input value={query} placeholder="搜索账号、昵称、设备" aria-label="搜索账号" onChange={event => setQuery(event.target.value)} />
      </label>
    </div>}

    <div className="page-body wide">
      {!state.accounts.length ? <Empty icon="user" title="登记第一个账号"
        action={<Button variant="primary" icon="plus" onClick={() => openAccount()}>添加账号</Button>}>
        <p>记下每台手机上登录的小红书、抖音、微信、X 等账号。之后发布内容时直接选账号，AgenMobi 会找到对应的手机。</p>
        <p className="hint">也可以在安卓设备详情里点「从手机读取」，自动识别 Google、WhatsApp 等系统账号和已装的应用。</p>
      </Empty> : !accounts.length ? <p className="muted">没有匹配的账号。</p> : <div className="acct-table" role="table" aria-label="账号">
        <div className="acct-row acct-head" role="row">
          <label className="acct-check" role="columnheader">
            <input type="checkbox" checked={allShown} aria-label="全选"
              onChange={() => setPicked(allShown ? picked.filter(id => !accounts.some(account => account.id === id))
                : [...new Set([...picked, ...accounts.map(account => account.id)])])} />
          </label>
          <span role="columnheader">账号</span><span role="columnheader">所在设备</span><span role="columnheader" className="acct-sim">注册卡</span><span />
        </div>
        {accounts.map(account => <AccountRow key={account.id} account={account} device={deviceOf(account)}
          picked={picked.includes(account.id)} onToggle={() => toggle(account.id)} />)}
      </div>}
    </div>

    {picked.length > 0 && <AccountBar ids={picked} onClear={() => setPicked([])} />}
  </section>;
}

function AccountRow({ account, device, picked, onToggle }: { account: Account; device?: Device; picked: boolean; onToggle: () => void }) {
  const { state, run, openAccount } = useApp();
  const platform = platformOf(account.platform, state.customPlatforms);
  const online = device?.status === 'online';
  const sim = device?.sims?.find(item => item.slot === account.simSlot);
  return <div className={`acct-row${picked ? ' picked' : ''}`} role="row">
    <label className="acct-check" role="cell"><input type="checkbox" checked={picked} onChange={onToggle} aria-label={`选择 ${account.handle}`} /></label>
    <button type="button" className="acct-main" role="cell" onClick={() => openAccount(account.id)} title="编辑">
      <PlatformIcon platform={account.platform} size={28} />
      <span className="acct-id">
        <strong>{account.handle}</strong>
        <span className="muted">{[platform.name, account.name, account.note].filter(Boolean).join(' · ')}</span>
      </span>
    </button>
    <span className="acct-device" role="cell">
      {device ? <><span className={`dot${online ? ' dot-live' : ''}`} /><span className="grow ellipsis">{device.name}</span>
        {!online && <span className="hint">{statusText[device.status]}</span>}</>
        : <span className="tone-warn">未绑定设备</span>}
    </span>
    <span className="acct-sim hint" role="cell">{sim ? simText(sim) : '—'}</span>
    <span role="cell"><Menu items={[
      { label: '操控这台手机', icon: 'phone', disabled: !online, onSelect: () => void run('focus', { deviceId: device!.id }) },
      ...(platform.packageName && device?.platform === 'android' ? [{ label: `打开${platform.name}`, icon: 'launch' as const, disabled: !online,
        onSelect: () => void run('runJob', { kind: 'launch', deviceIds: [device!.id], packageName: platform.packageName }) }] : []),
      { label: '编辑', icon: 'edit', onSelect: () => openAccount(account.id) },
      { label: '删除', icon: 'trash', danger: true, onSelect: () => openAccount(account.id, undefined, true) },
    ]} /></span>
  </div>;
}

/** Act on the phones behind the picked accounts. One phone may hold several accounts; it is counted once. */
function AccountBar({ ids, onClear }: { ids: string[]; onClear: () => void }) {
  const { state, run, startJob, openLaunch } = useApp();
  const chosen = state.accounts.filter(account => ids.includes(account.id));
  const deviceIds = [...new Set(chosen.map(account => account.deviceId).filter((id): id is string => Boolean(id)))];
  const online = deviceIds.filter(id => state.devices.find(device => device.id === id)?.status === 'online');
  const android = online.filter(id => state.devices.find(device => device.id === id)?.platform === 'android');
  const kinds = [...new Set(chosen.map(account => account.platform))];
  const only = kinds.length === 1 ? platformOf(kinds[0], state.customPlatforms) : null;
  const quickLaunch = android.length === online.length ? only?.packageName : null;
  const skipped = deviceIds.length - online.length;
  return <div className="selbar" role="toolbar" aria-label="对选中账号操作">
    <span className="selbar-count">{chosen.length} 个账号</span>
    <span className="muted selbar-note">{online.length} 台手机在线{skipped ? ` · ${skipped} 台离线跳过` : ''}{deviceIds.length < chosen.length && chosen.every(a => a.deviceId) ? ' · 同一台手机只算一次' : ''}</span>
    <span className="sep" />
    {quickLaunch && only && <Button size="sm" variant="ghost" icon="launch" disabled={!online.length}
      onClick={() => void run('runJob', { kind: 'launch', deviceIds: online, packageName: quickLaunch }, `正在打开${only.name}`)}>打开{only.name}</Button>}
    {!quickLaunch && <Button size="sm" variant="ghost" icon="launch" disabled={!online.length} onClick={() => openLaunch(online)}>打开应用</Button>}
    <Button size="sm" variant="ghost" icon="image" disabled={!android.length} onClick={() => void startJob('pictures', android)}>发送图片</Button>
    <Button size="sm" variant="ghost" icon="camera" disabled={!online.length} onClick={() => void startJob('screenshot', online)}>截图</Button>
    <Button size="sm" variant="ghost" icon="close" aria-label="取消选择 (Esc)" title="取消选择 (Esc)" onClick={onClear} />
  </div>;
}
