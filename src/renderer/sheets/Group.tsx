import { useState } from 'react';
import { useApp } from '../app-context';
import { Button, Confirm, Modal, useToast } from '../ui';
import { deviceSubtitle, statusText } from '../text';

export function GroupEditor({ groupId, initialIds, onClose }: { groupId?: string; initialIds?: string[]; onClose: () => void }) {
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
  if (confirmDelete && existing) return <Confirm title={`删除分组「${existing.name}」？`} danger confirmLabel="删除"
    body={<p>只删除分组，设备不受影响。</p>} onClose={onClose} onConfirm={() => run('deleteGroup', { groupId: existing.id })} />;
  return <Modal title={groupId ? '编辑分组' : '新建分组'} onClose={onClose} width={420}
    footer={<>
      {groupId && <Button variant="ghost" className="danger-text" onClick={() => setConfirmDelete(true)}>删除分组</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!name.trim() || !members.length} onClick={() => void save()}>保存</Button>
    </>}>
    <input aria-label="分组名称" value={name} maxLength={60} placeholder="分组名称" onChange={event => setName(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') void save(); }} />
    <div className="pick-list" role="group" aria-label="成员">
      {devices.map(device => <label key={device.id} className={members.includes(device.id) ? 'on' : ''}>
        <input type="checkbox" checked={members.includes(device.id)} onChange={() => toggle(device.id)} />
        <span className="grow">{device.name}</span>
        <small>{device.status === 'online' ? deviceSubtitle(device) : statusText[device.status]}</small>
      </label>)}
      {!devices.length && <p className="muted pad">还没有设备</p>}
    </div>
    <p className="hint">{members.length} 台</p>
  </Modal>;
}

/** Choose the device the person will operate; the others follow it. */
export function SyncSheet({ groupId, onClose }: { groupId: string; onClose: () => void }) {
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
    } catch (error) { toast.error(error, '无法开始同步'); } finally { setBusy(false); }
  };
  return <Modal title="同步操作" subtitle="你在主控设备上的点击、滑动和按键，会同时作用于其余设备。适合界面布局一致的页面。" onClose={onClose} width={420}
    footer={<><Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={!leaderId || online.length < 2} onClick={() => void start()}>开始同步</Button></>}>
    <p className="label">选择主控</p>
    <div className="pick-list" role="radiogroup" aria-label="主控设备">
      {online.map(device => <label key={device.id} className={leaderId === device.id ? 'on' : ''}>
        <input type="radio" name="leader" checked={leaderId === device.id} onChange={() => setLeaderId(device.id)} />
        <span className="grow">{device.name}</span>
        <small>{leaderId === device.id ? '主控' : '跟随'}</small>
      </label>)}
    </div>
    {group && online.length < group.deviceIds.length && <p className="hint">{group.deviceIds.length - online.length} 台离线，不会参与。</p>}
  </Modal>;
}
