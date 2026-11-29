import { useState } from 'react';
import { useApp } from '../app-context';
import { Button, Empty, Modal, useToast } from '../ui';

const all = 'all';

export function BalanceQuerySheet({ onClose }: { onClose: () => void }) {
  const { state } = useApp();
  const toast = useToast();
  const choices = state.devices.flatMap(device => {
    if (device.platform !== 'android' || device.status !== 'online' || !device.sms) return [];
    return (device.sims ?? []).flatMap(sim => {
      const balance = device.simBalances?.[sim.slot];
      return balance?.destination ? [{ id: `${device.id}:${sim.slot}`, device, sim }] : [];
    });
  });
  const [selected, setSelected] = useState(all);
  const [starting, setStarting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const targets = selected === all ? choices : choices.filter(choice => choice.id === selected);

  const query = async () => {
    if (!targets.length || starting) return;
    setStarting(true);
    setErrors([]);
    try {
      const results: { deviceId: string; slot: number; error?: string }[] =
        await window.agenmobi.invoke('querySimBalances', {
          targets: targets.map(({ device, sim }) => ({ deviceId: device.id, slot: sim.slot })),
        });
      const failures = results.filter(result => result.error).map(result => {
        const target = targets.find(({ device, sim }) => device.id === result.deviceId && sim.slot === result.slot);
        return `${target?.sim.number ?? 'SIM ' + result.slot} · ${result.error}`;
      });
      if (failures.length) setErrors(failures);
      const started = results.length - failures.length;
      if (started) toast.success(`${started} 张卡正在查余额`, '收到回执后会更新设备表格');
      if (!failures.length) onClose();
    } catch (error) {
      toast.error(error);
    } finally {
      setStarting(false);
    }
  };

  return <Modal title="查余额" width={480} onClose={onClose}>
    {choices.length ? <form className="form" onSubmit={event => { event.preventDefault(); void query(); }}>
      <label>手机号
        <select value={selected} disabled={starting} onChange={event => { setSelected(event.target.value); setErrors([]); }}>
          <option value={all}>全部在线号码（{choices.length}）</option>
          {choices.map(({ id, device, sim }) => <option key={id} value={id}>
            {sim.number} · {device.name} / SIM {sim.slot}
          </option>)}
        </select>
      </label>
      {errors.length > 0 && <ul className="hint" role="status">
        {errors.map(error => <li key={error}>{error}</li>)}
      </ul>}
      <div className="row end">
        <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!targets.length} loading={starting}>后台查询</Button>
      </div>
    </form> : <Empty icon="sim" title="暂无可查询的卡槽">
      <p>连接已配对的安卓手机，并登记卡槽的手机号和运营商。</p>
    </Empty>}
  </Modal>;
}
