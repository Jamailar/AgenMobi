import { useRef, useState } from 'react';
import { useApp } from '../app-context';
import { translatePlatformName, useLocale } from '../i18n';
import { Icon } from '../icons';
import { PlatformIcon } from '../platform-icons';
import { canRemove, deviceSubtitle, statusLabel } from '../text';
import { Button, Menu, useToast } from '../ui';
import { useScanDevice } from '../use-scan-device';
import { AccountPlatformSheet } from '../sheets/AccountPlatform';
import { platformOf, platforms } from '../../shared/platforms.mjs';
import type { CustomPlatform } from '../../shared/platforms.mjs';
import type { Account, Device, PlatformId, SimBalance } from '../types';

const defaultPlatforms: PlatformId[] = ['xiaohongshu', 'douyin', 'wechat'];
const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });

export function DeviceTable({ devices, onToggle }: { devices: Device[]; onToggle: (id: string) => void }) {
  const { t } = useLocale();
  const { state, openBalanceQuery } = useApp();
  const [showAll, setShowAll] = useState(false);
  const [editingColumn, setEditingColumn] = useState<CustomPlatform | 'new' | null>(null);
  const accountsByDevice = new Map<string, Map<PlatformId, Account[]>>(devices.map(device => [device.id, new Map()]));
  const visiblePlatforms = new Set(defaultPlatforms);

  for (const account of state.accounts) {
    const entries = account.deviceId ? accountsByDevice.get(account.deviceId) : undefined;
    if (!entries) continue;
    const accounts = entries.get(account.platform);
    if (accounts) accounts.push(account);
    else entries.set(account.platform, [account]);
    visiblePlatforms.add(account.platform);
  }
  const columns = [...platforms.filter(platform => showAll || visiblePlatforms.has(platform.id)), ...state.customPlatforms];

  return <>
    <div className="device-table-tools">
      {!window.agenmobi.web && <Button size="sm" variant="ghost" icon="search" onClick={openBalanceQuery}>{t('table.queryBalance')}</Button>}
      <Button size="sm" variant="ghost" icon="table" aria-pressed={showAll} onClick={() => setShowAll(current => !current)}>
        {showAll ? t('table.collapseEmpty') : t('table.showAllPlatforms')}
      </Button>
      <Button size="sm" variant="ghost" icon="plus" onClick={() => setEditingColumn('new')}>{t('table.addAppColumn')}</Button>
    </div>
    <table className="device-table" aria-label={t('table.aria')} style={{ minWidth: 496 + 132 * columns.length }}>
      <colgroup>
        <col className="device-table-phone-col" />
        <col className="device-table-sim-col" />
        {columns.map(platform => <col key={platform.id} />)}
        <col className="device-table-actions-col" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="device-table-phone-pin"><span className="device-table-heading"><Icon name="phone" size={16} />{t('table.phone')}</span></th>
          <th scope="col" className="device-table-sim-pin"><span className="device-table-heading"><Icon name="sim" size={16} />{t('table.simCards')}</span></th>
          {columns.map(platform => {
            const custom = state.customPlatforms.find(item => item.id === platform.id);
            const displayName = custom ? platform.name : translatePlatformName(platform.id, platform.name);
            const heading = <><span aria-hidden="true"><PlatformIcon platform={platform.id} size={24} /></span><span className="ellipsis">{displayName}</span></>;
            return <th scope="col" key={platform.id}>
              {custom ? <button type="button" className="device-table-value device-table-heading" title={t('table.editAppColumnTitle', { name: displayName })}
                onClick={() => setEditingColumn(custom)}>{heading}<Icon name="edit" size={12} /></button>
                : <span className="device-table-heading">{heading}</span>}
            </th>;
          })}
          <th scope="col" className="device-table-actions" aria-label={t('table.actionsAria')} />
        </tr>
      </thead>
      <tbody>
        {devices.map(device => <DeviceRow key={device.id} device={device} columns={columns}
          accounts={accountsByDevice.get(device.id)!} onToggle={() => onToggle(device.id)} />)}
      </tbody>
    </table>
    {editingColumn && <AccountPlatformSheet platform={editingColumn === 'new' ? undefined : editingColumn} onClose={() => setEditingColumn(null)} />}
  </>;
}

function DeviceRow({ device, columns, accounts, onToggle }: {
  device: Device;
  columns: readonly { id: PlatformId; name: string }[];
  accounts: ReadonlyMap<PlatformId, Account[]>;
  onToggle: () => void;
}) {
  const { t } = useLocale();
  const { selected, run, openSims, openAccount, openDeviceContext, rename, forget } = useApp();
  const { scan, scanning } = useScanDevice(device.id);
  const online = device.status === 'online';
  const picked = selected.includes(device.id);
  const sims = device.sims ?? [];
  const subtitle = [deviceSubtitle(device), device.note].filter(Boolean).join(' · ');
  return <tr className={picked ? 'picked' : undefined}>
    <th scope="row" className="device-table-phone-pin">
      <div className="device-table-phone">
        <input type="checkbox" aria-label={t('wall.selectDeviceAria', { name: device.name })} disabled={!online} checked={picked} onChange={onToggle} />
        <div className="device-table-identity">
          {online ? <button type="button" className="device-table-value device-table-name" title={subtitle}
            onClick={() => void run('focus', { deviceId: device.id })}>{device.name}</button>
            : <span className="device-table-name" title={subtitle}>{device.name}</span>}
          <span className="device-table-status"><span className={`dot${online ? ' dot-live' : ''}`} />{statusLabel(device.status)}</span>
          {device.note?.trim() && <span className="device-table-note ellipsis" title={device.note}>{device.note}</span>}
        </div>
      </div>
    </th>
    <td className="device-table-sim-pin">
      {sims.length ? <button type="button" className="device-table-value device-table-sims"
        title={t('table.editSimsTitle', { name: device.name })} onClick={() => openSims(device.id)}>
        {sims.map(sim => <span className="device-table-sim" key={sim.slot} title={sim.note || undefined}>
          <span className="device-table-slot">{t('common.slot', { slot: sim.slot })}</span>
          <span className="device-table-number">{sim.number || '—'}</span>
          {sim.number && <BalanceValue value={device.simBalances?.[sim.slot]} />}
          {sim.carrier && <span className="device-table-carrier">{sim.carrier}</span>}
        </span>)}
      </button> : <AddEntry empty label={t('table.addSimsAria', { name: device.name })} onClick={() => openSims(device.id)} />}
    </td>
    {columns.map(platform => <td key={platform.id}>
      <AccountCell device={device} accounts={accounts.get(platform.id) ?? []} platform={platform.id} />
    </td>)}
    <td className="device-table-actions">
      <Menu label={t('table.moreActionsAria', { name: device.name })} items={[
        { label: t('detail.deviceContext'), icon: 'file', onSelect: () => openDeviceContext(device.id) },
        { label: t('table.addAccount'), icon: 'plus', onSelect: () => openAccount(undefined, { deviceId: device.id }) },
        ...(device.platform === 'android' ? [{ label: scanning ? t('table.scanning') : t('table.scanDevice'), icon: 'scan' as const,
          disabled: !online || scanning, onSelect: () => void scan() }] : []),
        { label: t('app.renameTitle'), icon: 'edit', onSelect: () => rename(device.id) },
        { label: t('table.removeDevice'), icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />
    </td>
  </tr>;
}

function BalanceValue({ value }: { value?: SimBalance }) {
  const { t, locale } = useLocale();
  const amount = value?.amountFen === undefined ? '—' : yuan.format(value.amountFen / 100);
  const checkedAt = value?.receivedAt ? new Date(value.receivedAt).toLocaleString(locale) : '';
  const statusMap = {
    sending: t('table.balanceSending'),
    waiting: t('table.balanceWaiting'),
    no_reply: t('table.balanceNoReply'),
    failed: t('table.balanceFailed'),
  } as const;
  const status = value?.status && statusMap[value.status];
  const amountLabel = value?.balanceType === 'account' ? 'table.balanceAccountLabel' : 'table.balanceLabel';
  const label = [checkedAt ? t(amountLabel, { amount, time: checkedAt }) : t('table.balanceUnknownLabel'),
    value?.error ?? status].filter(Boolean).join(' · ');
  const balanceTime = new Intl.DateTimeFormat(locale, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return <span className={`device-table-balance${amount === '—' ? ' muted' : ''}`} title={label} aria-label={label}>
    {amount}
    {value?.receivedAt && <time dateTime={new Date(value.receivedAt).toISOString()}>{balanceTime.format(value.receivedAt)}</time>}
    {status && <small>{status}</small>}
  </span>;
}

function AccountCell({ device, accounts, platform }: { device: Device; accounts: Account[]; platform: PlatformId }) {
  const { t } = useLocale();
  const { state, openAccount, openLaunch, run } = useApp();
  const toast = useToast();
  const launching = useRef(false);
  const pf = platformOf(platform, state.customPlatforms);
  const name = translatePlatformName(platform, pf.name);
  const online = device.status === 'online';
  const open = async (account: Account) => {
    if (!online || launching.current) return;
    launching.current = true;
    try {
      const result = await run<{ chooseApp?: boolean; multiple?: boolean }>('launchAccount',
        { deviceId: device.id, platform, accountId: account.id });
      if (!result) return;
      await window.agenmobi.invoke('focus', { deviceId: device.id });
      if (result.chooseApp) openLaunch([device.id]);
      if (result.multiple) toast.push({ tone: 'warn', title: t('table.checkLogin', { name, account: account.handle }) });
    } catch (error) { toast.error(error); }
    finally { launching.current = false; }
  };
  return <div className={accounts.length ? 'device-table-accounts' : undefined}>
    {accounts.map(account => {
      const action = online ? t('table.openLinkedApp', { device: device.name, name }) : statusLabel(device.status);
      return <div key={account.id} className="device-table-entry">
        <button type="button" className="device-table-value device-table-account" disabled={!online}
          aria-label={[action, account.handle, account.name].filter(Boolean).join(' · ')}
          title={[action, account.handle, account.name, account.note, account.context?.trim().split(/\r?\n/)[0]].filter(Boolean).join(' · ')}
          onClick={() => void open(account)}>
          <span className="acct-title-line">
            <span className="ellipsis">{account.handle}</span>
            {account.context?.trim() && <span className="acct-doc-flag"><Icon name="file" size={11} /></span>}
          </span>
          {(account.name && account.name !== account.handle) || account.note
            ? <span className="device-table-nickname ellipsis">{[account.name !== account.handle ? account.name : '', account.note].filter(Boolean).join(' · ')}</span>
            : null}
        </button>
        <button type="button" className="device-table-edit" title={t('common.edit')}
          aria-label={t('detail.editAccountAria', { handle: account.handle })} onClick={() => openAccount(account.id)}>
          <Icon name="edit" size={13} />
        </button>
      </div>;
    })}
    <AddEntry empty={!accounts.length} label={t('table.addPlatformAccount', { device: device.name, name })}
      onClick={() => openAccount(undefined, { platform, deviceId: device.id })} />
  </div>;
}

function AddEntry({ empty, label, onClick }: { empty: boolean; label: string; onClick: () => void }) {
  return <button type="button" className={`device-table-add${empty ? ' empty-cell' : ''}`}
    title={label} aria-label={label} onClick={onClick}>
    {empty && <span aria-hidden="true">—</span>}
    <Icon name="plus" size={14} />
  </button>;
}
