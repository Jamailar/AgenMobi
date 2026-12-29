import { useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Button, Empty, Modal, useToast } from '../ui';

const all = 'all';

export function BalanceQuerySheet({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const toast = useToast();
  const choices = state.devices.flatMap(device => {
    if (device.platform !== 'android' || device.status !== 'online') return [];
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
      const results: { deviceId: string; slot: number; source?: 'app' | 'sms' | 'pending'; error?: string }[] =
        await window.agenmobi.invoke('querySimBalances', {
          targets: targets.map(({ device, sim }) => ({ deviceId: device.id, slot: sim.slot })),
        });
      const failures = results.filter(result => result.error).map(result => {
        const target = targets.find(({ device, sim }) => device.id === result.deviceId && sim.slot === result.slot);
        return `${target?.sim.number ?? t('common.slot', { slot: result.slot })} · ${result.error}`;
      });
      if (failures.length) setErrors(failures);
      const updated = results.filter(result => result.source === 'app').length;
      const started = results.length - failures.length - updated;
      if (updated) toast.success(t('balance.appUpdated', { count: updated }),
        started ? t('balance.startedToast', { count: started }) : undefined);
      else if (started) toast.success(t('balance.startedToast', { count: started }), t('balance.startedDetail'));
      if (!failures.length) onClose();
    } catch (error) {
      toast.error(error);
    } finally {
      setStarting(false);
    }
  };

  return <Modal title={t('balance.title')} width={480} onClose={onClose}>
    {choices.length ? <form className="form" onSubmit={event => { event.preventDefault(); void query(); }}>
      <label>{t('balance.phoneNumber')}
        <select value={selected} disabled={starting} onChange={event => { setSelected(event.target.value); setErrors([]); }}>
          <option value={all}>{t('balance.allOnline', { count: choices.length })}</option>
          {choices.map(({ id, device, sim }) => <option key={id} value={id}>
            {sim.number} · {device.name} / {t('common.slot', { slot: sim.slot })}
          </option>)}
        </select>
      </label>
      {errors.length > 0 && <ul className="hint" role="status">
        {errors.map(error => <li key={error}>{error}</li>)}
      </ul>}
      <div className="row end">
        <Button size="sm" variant="ghost" onClick={onClose}>{t('common.close')}</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!targets.length} loading={starting}>{t('balance.submit')}</Button>
      </div>
    </form> : <Empty icon="sim" title={t('balance.emptyTitle')}>
      <p>{t('balance.emptyDesc')}</p>
    </Empty>}
  </Modal>;
}
