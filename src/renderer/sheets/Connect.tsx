import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app-context';
import { Icon } from '../icons';
import { Button, Modal, useToast } from '../ui';
import { messageOf, qrStatusText } from '../text';

export function ConnectSheet({ onClose }: { onClose: () => void }) {
  const { state } = useApp();
  const [manual, setManual] = useState(false);
  const qr = state.qrPair;
  if (!state.adbPath) return <Modal title="接入设备" onClose={onClose} width={440}><AdbMissing /></Modal>;
  const active = qr && ['waiting', 'pairing', 'connecting'].includes(qr.status);
  const cancelQr = () => { if (active && qr) void window.agenmobi.invoke('cancelQrPair', { id: qr.id }).catch(() => {}); };
  const close = () => { cancelQr(); onClose(); };
  return <Modal title="接入设备" onClose={close} width={440}>
    {manual ? <ManualForm onBack={() => setManual(false)} />
      : <QrView onDone={onClose} onManual={() => { cancelQr(); setManual(true); }} />}
  </Modal>;
}

// Pairing, IP connect and USB discovery all go through adb, so guide setup before trying any of them.
function AdbMissing() {
  const { run } = useApp();
  return <div className="connect">
    <div className="qr missing"><Icon name="alert" size={32} /></div>
    <p className="connect-status tone-danger">需要 Android Platform Tools</p>
    <p className="muted center">扫码、配对码、IP 连接和 USB 接入都依赖 adb。<br />
      下载并解压 Platform Tools 后，选择其中的 <strong>adb</strong>，应用会自动重启。</p>
    <div className="connect-actions">
      <Button variant="primary" onClick={() => void run('setAdbPath')}>选择 adb…</Button>
      <Button variant="secondary" onClick={() => void run('openAdbDownload')}>下载 Platform Tools</Button>
    </div>
    <div className="connect-foot">
      <span className="hint">已装过 Android Studio 或 Homebrew 的 adb，重启应用即可自动识别</span>
    </div>
  </div>;
}

function QrView({ onDone, onManual }: { onDone: () => void; onManual: () => void }) {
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
      {qr?.status === 'waiting' && qr.image ? <img src={qr.image} alt="配对二维码" />
        : done ? <Icon name="check" size={40} /> : failed ? <Icon name="alert" size={32} /> : <span className="spinner" aria-hidden="true" />}
    </div>
    <p className={`connect-status${failed ? ' tone-danger' : done ? ' tone-live' : ''}`}>
      {error ? '无法生成二维码' : qr ? qrStatusText[qr.status] : '正在生成二维码'}{busy && '…'}
    </p>
    {(error || (failed && qr?.message)) && <p className="hint center">{error || qr?.message}</p>}
    {!done && !failed && <p className="muted center">在手机上打开<br /><strong>设置 › 开发者选项 › 无线调试 › 使用二维码配对设备</strong></p>}
    <div className="connect-actions">
      {done ? <Button variant="primary" onClick={onDone}>完成</Button>
        : failed ? <Button variant="secondary" onClick={() => void start()}>重新生成</Button> : null}
    </div>
    <div className="connect-foot">
      <button type="button" className="link" onClick={onManual}>用配对码或 IP 地址连接</button>
      <span className="hint">USB 连接：插线后在手机上允许调试即可</span>
    </div>
  </div>;
}

function ManualForm({ onBack }: { onBack: () => void }) {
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
        toast.success('正在连接', '上线后会出现在设备列表');
      }
    } catch (error) { toast.error(error, kind === 'pair' ? '配对失败' : '连接失败'); } finally { setBusy(''); }
  };
  return <div className="form">
    <button type="button" className="link back-link" onClick={onBack}><Icon name="chevronLeft" size={14} />扫码</button>
    <fieldset>
      <legend>首次使用先配对 <span className="hint">无线调试 › 使用配对码配对设备</span></legend>
      <div className="row">
        <input className="grow" aria-label="配对地址" value={pairAddress} placeholder="IP:端口" onChange={event => setPairAddress(event.target.value)} />
        <input className="code" aria-label="配对码" value={code} inputMode="numeric" maxLength={6} placeholder="配对码"
          onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
        <Button variant="secondary" loading={busy === 'pair'} icon={paired ? 'check' : undefined}
          disabled={!pairAddress.trim() || code.length !== 6} onClick={() => void act('pair')}>{paired ? '已配对' : '配对'}</Button>
      </div>
    </fieldset>
    <fieldset>
      <legend>连接 <span className="hint">无线调试主页上的「IP 地址和端口」</span></legend>
      <form className="row" onSubmit={event => { event.preventDefault(); if (address.trim()) void act('connect'); }}>
        <input className="grow" aria-label="连接地址" value={address} placeholder="IP:端口" onChange={event => setAddress(event.target.value)} />
        <Button type="submit" variant="primary" loading={busy === 'connect'} disabled={!address.trim()}>连接</Button>
      </form>
    </fieldset>
  </div>;
}
