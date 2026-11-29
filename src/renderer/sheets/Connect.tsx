import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon } from '../icons';
import { Button, Modal, useToast } from '../ui';
import { messageOf, qrStatusLabel } from '../text';

export function ConnectSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const [manual, setManual] = useState(false);
  const qr = state.qrPair;
  if (!state.adbPath) return <Modal title={t('connect.title')} onClose={onClose} width={440}><AdbMissing /></Modal>;
  const active = qr && ['waiting', 'pairing', 'connecting'].includes(qr.status);
  const cancelQr = () => { if (active && qr) void window.agenmobi.invoke('cancelQrPair', { id: qr.id }).catch(() => {}); };
  const close = () => { cancelQr(); onClose(); };
  return <Modal title={t('connect.title')} onClose={close} width={440}>
    {manual ? <ManualForm onBack={() => setManual(false)} />
      : <QrView onDone={onClose} onManual={() => { cancelQr(); setManual(true); }} />}
  </Modal>;
}

// Pairing, IP connect and USB discovery all go through adb, so guide setup before trying any of them.
function AdbMissing() {
  const { t } = useLocale();
  const { run } = useApp();
  return <div className="connect">
    <div className="qr missing"><Icon name="alert" size={32} /></div>
    <p className="connect-status tone-danger">{t('connect.needTools')}</p>
    <p className="muted center">{t('connect.needToolsDesc')}</p>
    <div className="connect-actions">
      <Button variant="primary" onClick={() => void run('setAdbPath')}>{t('settings.adbSelect')}</Button>
      <Button variant="secondary" onClick={() => void run('openAdbDownload')}>{t('connect.downloadTools')}</Button>
    </div>
    <div className="connect-foot">
      <span className="hint">{t('connect.autoDetectHint')}</span>
    </div>
  </div>;
}

function QrView({ onDone, onManual }: { onDone: () => void; onManual: () => void }) {
  const { t } = useLocale();
  const { state } = useApp();
  const qr = state.qrPair;
  const [error, setError] = useState('');
  const started = useRef(false);
  const start = async () => {
    setError('');
    try { await window.agenmobi.invoke('startQrPair'); } catch (reason) { setError(messageOf(reason)); }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!qr || !['waiting', 'pairing', 'connecting'].includes(qr.status)) void start();
  }, []);
  const done = qr?.status === 'connected' || qr?.status === 'paired';
  const failed = Boolean(error) || qr?.status === 'error';
  const busy = qr?.status === 'pairing' || qr?.status === 'connecting';

  return <div className="connect">
    <div className={`qr${done ? ' done' : ''}`}>
      {qr?.status === 'waiting' && qr.image ? <img src={qr.image} alt={t('connect.qrAlt')} />
        : done ? <Icon name="check" size={40} /> : failed ? <Icon name="alert" size={32} /> : <span className="spinner" aria-hidden="true" />}
    </div>
    <p className={`connect-status${failed ? ' tone-danger' : done ? ' tone-live' : ''}`}>
      {error ? t('connect.qrFailed') : qr ? qrStatusLabel(qr.status) : t('connect.qrGenerating')}{busy && '…'}
    </p>
    {(error || (failed && qr?.message)) && <p className="hint center">{error || qr?.message}</p>}
    {!done && !failed && <p className="muted center">{t('connect.qrSteps1')}<br /><strong>{t('connect.qrSteps2')}</strong></p>}
    <div className="connect-actions">
      {done ? <Button variant="primary" onClick={onDone}>{t('common.done')}</Button>
        : failed ? <Button variant="secondary" onClick={() => void start()}>{t('connect.regenerate')}</Button> : null}
    </div>
    <div className="connect-foot">
      <button type="button" className="link" onClick={onManual}>{t('connect.manualLink')}</button>
      <span className="hint">{t('connect.usbHint')}</span>
    </div>
  </div>;
}

function ManualForm({ onBack }: { onBack: () => void }) {
  const { t } = useLocale();
  const toast = useToast();
  const [pairAddress, setPairAddress] = useState('');
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState<'' | 'pair' | 'connect'>('');
  const [paired, setPaired] = useState(false);
  const act = async (kind: 'pair' | 'connect') => {
    setBusy(kind);
    try {
      if (kind === 'pair') {
        await window.agenmobi.invoke('pair', { address: pairAddress.trim(), code });
        setPaired(true);
      } else {
        await window.agenmobi.invoke('connect', { address: address.trim() });
        toast.success(t('connect.connectingToast'), t('connect.connectingDetail'));
      }
    } catch (error) { toast.error(error, kind === 'pair' ? t('connect.pairFailed') : t('connect.connectFailed')); } finally { setBusy(''); }
  };
  return <div className="form">
    <button type="button" className="link back-link" onClick={onBack}><Icon name="chevronLeft" size={14} />{t('connect.backScan')}</button>
    <fieldset>
      <legend>{t('connect.pairFirst')} <span className="hint">{t('connect.pairPathHint')}</span></legend>
      <div className="row">
        <input className="grow" aria-label={t('connect.pairAddressAria')} value={pairAddress} placeholder={t('connect.ipPortPlaceholder')} onChange={event => setPairAddress(event.target.value)} />
        <input className="code" aria-label={t('connect.pairCodeAria')} value={code} inputMode="numeric" maxLength={6} placeholder={t('connect.pairCodePlaceholder')}
          onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
        <Button variant="secondary" loading={busy === 'pair'} icon={paired ? 'check' : undefined}
          disabled={!pairAddress.trim() || code.length !== 6} onClick={() => void act('pair')}>{paired ? t('connect.pairedBtn') : t('connect.pairBtn')}</Button>
      </div>
    </fieldset>
    <fieldset>
      <legend>{t('connect.connectSection')} <span className="hint">{t('connect.connectPathHint')}</span></legend>
      <form className="row" onSubmit={event => { event.preventDefault(); if (address.trim()) void act('connect'); }}>
        <input className="grow" aria-label={t('connect.connectAddressAria')} value={address} placeholder={t('connect.ipPortPlaceholder')} onChange={event => setAddress(event.target.value)} />
        <Button type="submit" variant="primary" loading={busy === 'connect'} disabled={!address.trim()}>{t('connect.connectBtn')}</Button>
      </form>
    </fieldset>
  </div>;
}
