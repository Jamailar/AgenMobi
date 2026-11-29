import { useState } from 'react';
import { useApp } from '../app-context';
import { Icon } from '../icons';
import { PlatformIcon } from '../platform-icons';
import { canRemove, deviceSubtitle, statusText } from '../text';
import { Button, Menu } from '../ui';
import { useScanDevice } from '../use-scan-device';
import { AccountPlatformSheet } from '../sheets/AccountPlatform';
import { platformOf, platforms } from '../../shared/platforms.mjs';
import type { CustomPlatform } from '../../shared/platforms.mjs';
import type { Account, Device, PlatformId, SimBalance } from '../types';

const defaultPlatforms: PlatformId[] = ['xiaohongshu', 'douyin', 'wechat'];
const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const balanceTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function DeviceTable({ devices, onToggle }: { devices: Device[]; onToggle: (id: string) => void }) {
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
      <Button size="sm" variant="ghost" icon="search" onClick={openBalanceQuery}>查余额</Button>
      <Button size="sm" variant="ghost" icon="table" aria-pressed={showAll} onClick={() => setShowAll(current => !current)}>
        {showAll ? '收起空列' : '显示全部平台'}
      </Button>
      <Button size="sm" variant="ghost" icon="plus" onClick={() => setEditingColumn('new')}>添加应用列</Button>
    </div>
    <table className="device-table" aria-label="设备资料" style={{ minWidth: 496 + 132 * columns.length }}>
      <colgroup>
        <col className="device-table-phone-col" />
        <col className="device-table-sim-col" />
        {columns.map(platform => <col key={platform.id} />)}
        <col className="device-table-actions-col" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="device-table-phone-pin"><span className="device-table-heading"><Icon name="phone" size={16} />手机</span></th>
          <th scope="col" className="device-table-sim-pin"><span className="device-table-heading"><Icon name="sim" size={16} />SIM 卡</span></th>
          {columns.map(platform => {
            const custom = state.customPlatforms.find(item => item.id === platform.id);
            const heading = <><span aria-hidden="true"><PlatformIcon platform={platform.id} size={24} /></span><span className="ellipsis">{platform.name}</span></>;
            return <th scope="col" key={platform.id}>
              {custom ? <button type="button" className="device-table-value device-table-heading" title={`编辑${platform.name}应用列`}
                onClick={() => setEditingColumn(custom)}>{heading}<Icon name="edit" size={12} /></button>
                : <span className="device-table-heading">{heading}</span>}
            </th>;
          })}
          <th scope="col" className="device-table-actions" aria-label="操作" />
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
  const { selected, run, openSims, openAccount, rename, forget } = useApp();
  const { scan, scanning } = useScanDevice(device.id);
  const online = device.status === 'online';
  const picked = selected.includes(device.id);
  const sims = device.sims ?? [];
  const subtitle = deviceSubtitle(device);
  return <tr className={picked ? 'picked' : undefined}>
    <th scope="row" className="device-table-phone-pin">
      <div className="device-table-phone">
        <input type="checkbox" aria-label={`选择 ${device.name}`} disabled={!online} checked={picked} onChange={onToggle} />
        <div className="device-table-identity">
          {online ? <button type="button" className="device-table-value device-table-name" title={subtitle}
            onClick={() => void run('focus', { deviceId: device.id })}>{device.name}</button>
            : <span className="device-table-name" title={subtitle}>{device.name}</span>}
          <span className="device-table-status"><span className={`dot${online ? ' dot-live' : ''}`} />{statusText[device.status]}</span>
        </div>
      </div>
    </th>
    <td className="device-table-sim-pin">
      {sims.length ? <button type="button" className="device-table-value device-table-sims"
        title={`编辑 ${device.name} 的 SIM 卡`} onClick={() => openSims(device.id)}>
        {sims.map(sim => <span className="device-table-sim" key={sim.slot} title={sim.note || undefined}>
          <span className="device-table-slot">卡 {sim.slot}</span>
          <span className="device-table-number">{sim.number || '—'}</span>
          {sim.number && <BalanceValue value={device.simBalances?.[sim.slot]} />}
          {sim.carrier && <span className="device-table-carrier">{sim.carrier}</span>}
        </span>)}
      </button> : <AddEntry empty label={`为 ${device.name} 添加 SIM 卡`} onClick={() => openSims(device.id)} />}
    </td>
    {columns.map(platform => <td key={platform.id}>
      <AccountCell device={device} accounts={accounts.get(platform.id) ?? []} platform={platform.id} />
    </td>)}
    <td className="device-table-actions">
      <Menu label={`${device.name} 的更多操作`} items={[
        { label: '添加账号', icon: 'plus', onSelect: () => openAccount(undefined, { deviceId: device.id }) },
        ...(device.platform === 'android' ? [{ label: scanning ? '正在读取…' : '从手机读取', icon: 'scan' as const,
          disabled: !online || scanning, onSelect: () => void scan() }] : []),
        { label: '重命名', icon: 'edit', onSelect: () => rename(device.id) },
        { label: '移除设备', icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />
    </td>
  </tr>;
}

function BalanceValue({ value }: { value?: SimBalance }) {
  const amount = value?.amountFen === undefined ? '—' : yuan.format(value.amountFen / 100);
  const checkedAt = value?.receivedAt ? new Date(value.receivedAt).toLocaleString('zh-CN') : '';
  const status = value?.status && {
    sending: '正在发送', waiting: '等待回执', no_reply: '本次无回执', failed: '发送失败',
  }[value.status];
  const label = [checkedAt ? `可用余额 ${amount} · 查询时间 ${checkedAt}` : '可用余额尚未查到',
    value?.error ?? status].filter(Boolean).join(' · ');
  return <span className={`device-table-balance${amount === '—' ? ' muted' : ''}`} title={label} aria-label={label}>
    {amount}
    {value?.receivedAt && <time dateTime={new Date(value.receivedAt).toISOString()}>{balanceTime.format(value.receivedAt)}</time>}
    {status && <small>{status}</small>}
  </span>;
}

function AccountCell({ device, accounts, platform }: { device: Device; accounts: Account[]; platform: PlatformId }) {
  const { state, openAccount } = useApp();
  const name = platformOf(platform, state.customPlatforms).name;
  return <div className={accounts.length ? 'device-table-accounts' : undefined}>
    {accounts.map(account => <button type="button" className="device-table-value device-table-account" key={account.id}
      title={[name, account.handle, account.name, account.note].filter(Boolean).join(' · ')}
      onClick={() => openAccount(account.id)}>
      <span className="ellipsis">{account.handle}</span>
      {account.name && account.name !== account.handle && <span className="device-table-nickname ellipsis">{account.name}</span>}
    </button>)}
    <AddEntry empty={!accounts.length} label={`为 ${device.name} 添加${name}账号`}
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
