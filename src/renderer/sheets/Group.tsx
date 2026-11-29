import { useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Button, Confirm, Modal, useToast } from '../ui';
import { deviceSubtitle, statusLabel } from '../text';

export function GroupEditor({ groupId, initialIds, onClose }: { groupId?: string; initialIds?: string[]; onClose: () => void }) {
  const { t } = useLocale();
  const { state, run } = useApp();
  const toast = useToast();
  const existing = state.groups.find(group => group.id === groupId);
  const [name, setName] = useState(existing?.name ?? '');
  const [members, setMembers] = useState<string[]>(existing?.deviceIds ?? initialIds ?? []);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const devices = state.devices.filter(device => device.registered !== false);
  const toggle = (id: string) => setMembers(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const save = async () => {
    if (!name.trim() || !members.length) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('saveGroup', { id: groupId, name: name.trim(), deviceIds: members });
      onClose();
    } catch (error) { toast.error(error); } finally { setBusy(false); }
  };
  if (confirmDelete && existing) return <Confirm title={t('group.deleteTitle', { name: existing.name })} danger confirmLabel={t('common.delete')}
    body={<p>{t('group.deleteBody')}</p>} onClose={onClose} onConfirm={() => run('deleteGroup', { groupId: existing.id })} />;
  return <Modal title={groupId ? t('group.editTitle') : t('group.newTitle')} onClose={onClose} width={420}
    footer={<>
      {groupId && <Button variant="ghost" className="danger-text" onClick={() => setConfirmDelete(true)}>{t('group.deleteBtn')}</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!name.trim() || !members.length} onClick={() => void save()}>{t('common.save')}</Button>
    </>}>
    <input aria-label={t('group.nameAria')} value={name} maxLength={60} placeholder={t('group.namePlaceholder')} onChange={event => setName(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') void save(); }} />
    <div className="pick-list" role="group" aria-label={t('group.membersAria')}>
      {devices.map(device => <label key={device.id} className={members.includes(device.id) ? 'on' : ''}>
        <input type="checkbox" checked={members.includes(device.id)} onChange={() => toggle(device.id)} />
        <span className="grow">{device.name}</span>
        <small>{device.status === 'online' ? deviceSubtitle(device) : statusLabel(device.status)}</small>
      </label>)}
      {!devices.length && <p className="muted pad">{t('group.noDevices')}</p>}
    </div>
    <p className="hint">{t('group.memberCount', { count: members.length })}</p>
  </Modal>;
}

/** Choose the device the person will operate; the others follow it. */
export function SyncSheet({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const group = state.groups.find(item => item.id === groupId);
  const online = (group?.deviceIds ?? []).map(id => state.devices.find(device => device.id === id))
    .filter(device => device?.status === 'online') as NonNullable<ReturnType<typeof state.devices.find>>[];
  const [leaderId, setLeaderId] = useState(online[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await window.agenmobi.invoke('startGroup', { groupId, leaderId });
      onClose();
    } catch (error) { toast.error(error, t('group.cannotStartSync')); } finally { setBusy(false); }
  };
  return <Modal title={t('group.syncTitle')} subtitle={t('group.syncSubtitle')} onClose={onClose} width={420}
    footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!leaderId || online.length < 2} onClick={() => void start()}>{t('group.startSync')}</Button></>}>
    <p className="label">{t('group.chooseLeader')}</p>
    <div className="pick-list" role="radiogroup" aria-label={t('group.leaderAria')}>
      {online.map(device => <label key={device.id} className={leaderId === device.id ? 'on' : ''}>
        <input type="radio" name="leader" checked={leaderId === device.id} onChange={() => setLeaderId(device.id)} />
        <span className="grow">{device.name}</span>
        <small>{leaderId === device.id ? t('group.roleLeader') : t('group.roleFollower')}</small>
      </label>)}
    </div>
    {group && online.length < group.deviceIds.length && <p className="hint">{t('group.offlineExcluded', { count: group.deviceIds.length - online.length })}</p>}
  </Modal>;
}
