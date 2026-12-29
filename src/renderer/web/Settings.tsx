import { useEffect, useState } from 'react';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Button, Switch, useTabIndicator, useToast } from '../ui';
import { Mcp } from '../pages/Ai';
import { api } from './bridge';
import { Address, Agents, Copy, remoteOrigins, type AccessSettings } from './Agents';
import { Security, useAccessSettings, VerifyRecent } from './Security';

function BrowserAddress({ data }: { data: AccessSettings }) {
  const { t } = useLocale();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState('');
  const urls = remoteOrigins(data);
  const url = urls.includes(choice) ? choice : urls[0];
  const isDomain = url === 'https://' + data.domain;
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(() => setCode(''), 5 * 60_000);
    return () => clearTimeout(timer);
  }, [code]);
  async function issue() {
    setBusy(true);
    try { setCode((await api<{ code: string }>('code')).code); }
    catch (error) { toast.error(error); }
    finally { setBusy(false); }
  }
  return <section className="block access-panel">
    <h2>{t('access.browserAddress')}</h2>
    {url ? <>
      <Address value={url} options={urls} label={t('access.browserAddress')}
        onChange={next => { setChoice(next); setCode(''); }} />
      {isDomain ? <p className="muted">{t(data.keys.some(k => k.rp === data.domain) || data.username ?
        'access.domainReady' : 'web.domainLocked')}</p> : <>
        <div className="row between">
          <p className="muted">{t('web.otherHint')}</p>
          {code ? <div className="row"><code>{code.slice(0, 5)} {code.slice(5)}</code><Copy value={code} /></div> :
            <Button size="sm" loading={busy} onClick={() => void issue()}>{t('web.issue')}</Button>}
        </div>
        {data.fingerprint && <details className="web-fingerprint">
          <summary>{t('web.cert')}</summary><code>{data.fingerprint}</code>
        </details>}
      </>}
    </> : <p className="muted">{t('access.noAddress')}</p>}
  </section>;
}

export function RemoteAccess() {
  const { state } = useApp();
  const { t } = useLocale();
  const toast = useToast();
  const web = window.agenmobi.web;
  const [busy, setBusy] = useState(false);
  const { data, error, reload } = useAccessSettings(state.webEnabled);
  const enabled = Boolean(state.webEnabled);
  async function toggle(next: boolean) {
    if (!next && web && (location.protocol === 'https:' || data?.desktop) &&
        !window.confirm(t(data?.desktop ? 'access.stopDesktop' : 'web.modeConfirm'))) return;
    setBusy(true);
    try { await window.agenmobi.invoke('setWebMode', { enabled: next }); reload(); }
    catch (error) { toast.error(error); }
    finally { setBusy(false); }
  }
  return <>
    <section className="block access-panel">
      <div className="row between web-switch">
        <div>
          <h2>{t('web.mode')}</h2>
          <p className="hint">{t(enabled ? 'web.modeHint' : 'access.localOnly')}</p>
        </div>
        <Switch checked={enabled} onChange={toggle} disabled={busy || state.webUnavailable} label={t('web.mode')} />
      </div>
      {!web && enabled && <div>
        <Button size="sm" onClick={() => void window.agenmobi.invoke('openLocalWeb').catch(e => toast.error(e))}>
          {t('access.open')}
        </Button>
      </div>}
    </section>
    {state.webUnavailable || error ? <p role="alert" className="tone-danger">{error || t('web.requestFailed')}</p> :
      data && enabled && data.enabled && <>
        <VerifyRecent data={data} reload={reload} />
        <BrowserAddress data={data} />
        <Security data={data} reload={reload} />
      </>}
  </>;
}

function HttpMcp({ remote }: { remote: boolean }) {
  const { state, openSettings } = useApp();
  const { t } = useLocale();
  const { data, error, reload } = useAccessSettings(state.webEnabled);
  if (error) return <p role="alert" className="tone-danger">{error}</p>;
  if (!data) return <span className="spinner" />;
  if (!remote && data.desktop) {
    return <section className="block"><h2>{t('access.localMcp')}</h2><p className="hint">{t('access.inApp')}</p></section>;
  }
  return <>
    {data.enabled && <VerifyRecent data={data} reload={reload} />}
    {(!data.enabled || remote && !remoteOrigins(data).length) && <section className="block">
      <div className="row between">
        <p>{t(data.enabled ? 'access.noAddress' : 'access.enableFirst')}</p>
        <Button size="sm" onClick={() => openSettings('remote')}>{t('access.remote')}</Button>
      </div>
    </section>}
    {(data.enabled && (!remote || remoteOrigins(data).length > 0) ||
      data.grants.some(grant => grant.origin.startsWith('https://') === remote)) &&
      <Agents data={data} remote={remote} reload={reload} />}
  </>;
}

export function McpAccess() {
  const { t } = useLocale();
  const web = window.agenmobi.web;
  const [remote, setRemote] = useState(Boolean(web && location.protocol === 'https:'));
  const ref = useTabIndicator<HTMLDivElement>();
  return <>
    <div className="mcp-mode">
      <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label={t('access.location')} ref={ref}>
        {[false, true].map(mode => <button type="button" key={String(mode)} role="tab"
          aria-selected={remote === mode} className={remote === mode ? 'active' : ''} onClick={() => setRemote(mode)}>
          {t(mode ? 'access.remoteMode' : 'access.localMode')}
        </button>)}
      </div>
      <p className="hint">{t(remote ? 'access.remoteAgent' : 'access.localAgent')}</p>
    </div>
    {!web && !remote ? <Mcp /> : <HttpMcp key={String(remote)} remote={remote} />}
  </>;
}
