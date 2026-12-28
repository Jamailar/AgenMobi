import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale, type MessageKey } from '../i18n';
import { Badge, Button, Empty, Modal } from '../ui';
import { BackHome } from './BackHome';
import '../styles/media.css';

interface Channel {
  id: string;
  name: string;
  status: 'idle' | 'queued' | 'preparing' | 'connecting' | 'sending' | 'completed' | 'stopped' | 'stopping' | 'interrupted' | 'failed';
  duration?: number;
  external?: boolean;
  error?: string;
  preview?: boolean;
  thumbnail?: string;
  cacheCleared?: boolean;
  analysis: { seconds?: number; estimateMB?: number; issue?: string; file?: string };
  files: { name: string; subtitle?: string }[];
  progress?: { seconds: number; received?: number; bytes: number; fps: number; stalled?: boolean };
}
type Snapshot = { rows: Channel[]; available: boolean; alert?: string };
type Invoke = (command: string, data?: object) => Promise<void>;
const active = (r: Channel) => ['queued', 'preparing', 'connecting', 'sending', 'stopping'].includes(r.status);
const stamp = (s = 0) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
  .map(n => String(n).padStart(2, '0')).join(':');
function errorKey(code: string) {
  return ('media.' + (code === 'subtitle' ? 'subtitleError' : code)) as MessageKey;
}

export function MediaPage() {
  const { run } = useApp();
  const { t } = useLocale();
  const [state, setState] = useState<Snapshot>();
  const [destinations, setDestinations] = useState<Channel[]>([]);
  const [alert, setAlert] = useState('');
  const seq = useRef(0);
  const invoke: Invoke = useCallback(async (name: string, data?: object) => {
    const request = ++seq.current;
    const result = await run<Snapshot>(name, data);
    if (!result) return;
    if (request === seq.current) setState(result);
    if (name !== 'mediaSnapshot') setAlert(result.alert || (name === 'mediaClearCache' ? 'cleaned' : ''));
  }, [run]);
  const rows = state?.rows ?? [];
  const live = rows.some(active);
  useEffect(() => {
    void invoke('mediaSnapshot');
    if (!live) return;
    const timer = window.setInterval(() => void invoke('mediaSnapshot'), 500);
    return () => window.clearInterval(timer);
  }, [invoke, live]);
  const add = <Button icon="plus" disabled={!state?.available || rows.length >= 4}
    onClick={() => void invoke('mediaPick')}>{t('media.add')}</Button>;
  return <section className="page media-page">
    <header className="page-head drag">
      <div className="title"><BackHome /><h1>{t('media.title')}</h1></div>
      <div className="row">
        {rows.length > 0 && add}
        {!live && rows.length > 1 && <Button disabled={!state?.available}
          onClick={() => setDestinations(rows)}>{t('media.test')}</Button>}
        {live ? <Button variant="danger" icon="stop" onClick={() => void invoke('mediaStop')}>{t('media.halt')}</Button>
          : rows.length > 1 && <Button variant="primary" disabled={!state?.available}
            onClick={() => void invoke('mediaStart', { ids: rows.map(r => r.id) })}>{t('media.all')}</Button>}
      </div>
    </header>
    <div className="page-body media-body">
      {alert && <p role="alert" className={alert === 'cleaned' ? 'muted' : 'text-danger'}>{t(errorKey(alert))}</p>}
      {state && !state.available && <p role="alert" className="text-danger">{t('media.tools')}</p>}
      {state && !rows.length && <Empty icon="broadcast" title={t('media.empty')} action={add}>{t('media.help')}</Empty>}
      {rows.map(row => <ChannelRow key={row.id} row={row} invoke={invoke} available={!!state?.available} test={() => setDestinations([row])} />)}
      {state && <div className="row end">
        <Button size="sm" variant="ghost" disabled={live} onClick={() => void invoke('mediaClearCache')}>{t('media.clear')}</Button>
      </div>}
    </div>
    {!!destinations.length && <TestTargets channels={destinations} invoke={invoke} close={() => setDestinations([])} />}
  </section>;
}

function ChannelRow({ row, invoke, available, test }: { row: Channel; invoke: Invoke; available: boolean; test: () => void }) {
  const { t } = useLocale();
  const { id, progress: p, status, analysis } = row;
  const [expanded, setExpanded] = useState(false);
  const edit = (fields: object) => void invoke('mediaEdit', { id, ...fields });
  const running = active(row);
  return <article className="media-row">
    {row.thumbnail && <img className="media-shot" alt="" src={'data:image/jpeg;base64,' + row.thumbnail} />}
    <div className="media-data">
    <div className="row">
      <strong className="grow media-name" title={row.name}>{row.name}</strong>
      <Badge dot tone={status === 'failed' ? 'danger' : running || status === 'completed' ? 'live' : 'neutral'}>
        {t(`media.${status}`)}
      </Badge>
      <Button size="sm" variant="ghost" icon={expanded ? 'chevronUp' : 'chevronDown'}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t('media.clips')} · {row.files.length}</Button>
      {running
        ? <Button size="sm" icon="stop" disabled={status === 'stopping'} onClick={() => void invoke('mediaStop', { id })}>{t('common.stop')}</Button>
        : <Button size="sm" variant="primary" disabled={!available}
          onClick={() => void invoke('mediaStart', { ids: [id] })}>{t('media.run')}</Button>}
    </div>
    {status === 'idle' && (analysis.issue
      ? <span className="text-danger">{analysis.file} · {t(errorKey(analysis.issue))}</span>
      : <div className="row media-stats">
        <span>{stamp(analysis.seconds)}</span>
        <span>{analysis.estimateMB ? t('media.convert') + ' · ~' + analysis.estimateMB + ' MB' : t('media.direct')}</span>
      </div>)}
    {status !== 'idle' && <>
      {row.duration ? <progress max={row.duration} value={p?.seconds || 0} aria-label={row.name}/> : null}
      <div className="row media-stats">
        <span>{t(row.external ? 'media.external' : 'media.local')}</span>
        <span>{stamp(p?.seconds)}{row.duration ? ' / ' + stamp(row.duration) : ''}</span>
        {!!p?.received && <span>{t('media.received')} {stamp(p.received)}</span>}
        {!!p?.fps && <span>{p.fps.toFixed(1)} fps</span>}
        {!!p?.bytes && p.seconds > 0 && <span>{Math.round(p.bytes * 8 / p.seconds / 1000)} kbps</span>}
        {row.preview && <><span className="tone-live">{t('media.verified')}</span>
          <Button size="sm" variant="ghost" onClick={() => void invoke('mediaReplay', { id })}>{t('media.replay')}</Button></>}
      </div>
      {(row.error || p?.stalled) && <p className="text-danger">{t(errorKey(row.error || 'stalled'))}</p>}
    </>}
    </div>
    {expanded && <div className="media-editor">
      <input key={row.name} defaultValue={row.name} maxLength={100} disabled={running}
        aria-label={t('media.name')} onBlur={e => {
          const name = e.target.value.trim();
          if (name && name !== row.name) edit({ name });
          else e.target.value = row.name;
        }} />
      {row.files.map((file, i) => <div className="row" key={i}>
        <span className="media-name grow" title={file.name}>{i + 1}. {file.name}</span>
        {file.subtitle ? <Button size="sm" variant="ghost" disabled={running} onClick={() => edit({ clearSubtitle: i })}>
          {t('common.remove')} · {file.subtitle}</Button>
          : <Button size="sm" variant="ghost" disabled={running}
            onClick={() => void invoke('mediaPick', { id, subtitleIndex: i })}>{t('media.subtitle')}</Button>}
        {i > 0 && <Button variant="ghost" size="sm" icon="chevronUp" aria-label={t('media.up')} disabled={running}
          onClick={() => edit({ moveUp: i })} />}
        {row.files.length > 1 && <Button variant="ghost" size="sm" disabled={running}
          onClick={() => edit({ remove: i })}>{t('common.remove')}</Button>}
      </div>)}
      <div className="row">
        <Button size="sm" icon="plus" disabled={running || row.files.length >= 16}
          onClick={() => void invoke('mediaPick', { id })}>{t('media.extra')}</Button>
        <Button size="sm" variant="ghost" disabled={!available || running} onClick={test}>{t('media.test')}</Button>
        {row.preview && !row.cacheCleared && <Button size="sm" variant="ghost"
          onClick={() => void invoke('mediaReplay', { id, full: true })}>{t('media.full')}</Button>}
        <span className="grow" />
        <Button size="sm" variant="ghost" disabled={running} onClick={() => void invoke('mediaRemove', { id })}>{t('common.remove')}</Button>
      </div>
    </div>}
  </article>;
}

function TestTargets({ channels, invoke, close }: { channels: Channel[]; invoke: Invoke; close: () => void }) {
  const { t } = useLocale();
  const [addresses, setAddresses] = useState(() => channels.map(() => ''));
  const targets = addresses.map(a => a.trim());
  return <Modal title={t('media.test')} onClose={close}
    footer={<>
      <Button onClick={close}>{t('common.cancel')}</Button>
      <Button variant="primary" disabled={targets.some(a => !a) || new Set(targets).size !== channels.length} onClick={() => {
        void invoke('mediaStart', { ids: channels.map(r => r.id), targets });
        close();
      }}>{t('media.send')}</Button>
    </>}>
    <p>{t('media.notice')}</p>
    {channels.map((row, i) => <label key={row.id} className="media-address">
      <span className="media-name">{i + 1}. {row.name}</span>
      <input aria-label={t('media.address') + ' ' + (i + 1)} placeholder="rtmp://host:port/app/stream" autoComplete="off"
        value={addresses[i]} onChange={event => setAddresses(addresses.map((a, j) => i === j ? event.target.value : a))} />
    </label>)}
  </Modal>;
}
