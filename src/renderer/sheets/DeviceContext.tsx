import { useState } from 'react';
import { useApp } from '../app-context';
import { translatePlatformName, useLocale } from '../i18n';
import { PlatformIcon } from '../platform-icons';
import { platformOf } from '../../shared/platforms.mjs';
import { Button, Modal, useToast } from '../ui';

/** Edit free-form operational context for a phone (shared with external AI agents). */
export function DeviceContextSheet({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { t } = useLocale();
  const { state, openAccount } = useApp();
  const toast = useToast();
  const device = state.devices.find(item => item.id === deviceId) ?? state.airplayDevices.find(item => item.id === deviceId);
  const [note, setNote] = useState(device?.note ?? '');
  const [context, setContext] = useState(device?.context ?? '');
  const [busy, setBusy] = useState(false);

  const boundAccounts = state.accounts.filter(account => account.deviceId === deviceId);

  const save = async () => {
    if (busy || !device) return;
    setBusy(true);
    try {
      await window.agenmobi.invoke('saveDeviceContext', {
        deviceId,
        note: note.trim(),
        context,
      });
      toast.success(t('deviceContext.saved'));
      onClose();
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  };

  return <Modal
    title={t('deviceContext.title')}
    subtitle={device ? t('deviceContext.subtitle', { name: device.name }) : undefined}
    onClose={onClose}
    width={560}
    footer={<>
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy} disabled={!device} onClick={() => void save()}>{t('common.save')}</Button>
    </>}>
    <form className="fields" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label>
        <span>{t('deviceContext.labelNote')}</span>
        <input
          value={note}
          maxLength={200}
          data-autofocus
          placeholder={t('deviceContext.notePlaceholder')}
          onChange={event => setNote(event.target.value)}
        />
      </label>
      <button type="submit" hidden />
    </form>
    <div className="context-field">
      <div className="row between">
        <label htmlFor="device-context-editor" className="label">{t('deviceContext.labelContext')}</label>
        <span className="hint">{context.length > 0 ? `${context.length} / 32000` : t('deviceContext.markdownHint')}</span>
      </div>
      <textarea
        id="device-context-editor"
        className="context-editor"
        rows={9}
        maxLength={32_000}
        value={context}
        placeholder={t('deviceContext.contextPlaceholder')}
        onChange={event => setContext(event.target.value)}
      />
    </div>
    {boundAccounts.length > 0 && <div className="context-field">
      <span className="label">{t('deviceContext.boundAccounts', { count: boundAccounts.length })}</span>
      <div className="device-context-accounts">
        {boundAccounts.map(account => {
          const pf = platformOf(account.platform, state.customPlatforms);
          const pfLabel = pf.id.startsWith('custom-') ? pf.name : translatePlatformName(pf.id, pf.name);
          return <button key={account.id} type="button" className="row-btn acct-mini" onClick={() => openAccount(account.id)}>
            <PlatformIcon platform={account.platform} size={18} />
            <span className="ellipsis">{account.handle}</span>
            <span className="hint ellipsis grow">{[pfLabel, account.name, account.note].filter(Boolean).join(' · ')}</span>
          </button>;
        })}
      </div>
    </div>}
  </Modal>;
}
