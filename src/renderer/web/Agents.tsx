import { useEffect, useState } from 'react';
import { t, useLocale } from '../i18n';
import { Button, useToast } from '../ui';
import { api } from './bridge';

type Phone = { id: string; name: string; model: string; status: string };
type Level = 'devices' | 'screen' | 'control';
type Policy = { deviceIds: string[]; level: Level; accounts: boolean; edit: boolean; media: boolean; days: number };
type Grant = Omit<Policy, 'days'> & {
  id: string; name: string; origin: string; oauth: boolean; expires: number; lastUsed?: number;
};
type Event = { name: string; action: string; deviceId?: string; success: number; time: number };
export type AccessSettings = {
  username: string; canRegister: boolean; keys: { id: string; name: string; rp: string; created: number }[];
  domain: string; enabled: boolean; origins: string[]; local: boolean; recent: boolean; trustedUntil?: number;
  hostOrigin?: string; proxyPort: number; fingerprint?: string; desktop: boolean;
  devices: Phone[]; grants: Grant[]; events: Event[];
};
type Pending = { devices: Phone[]; name: string; redirect: string; clientId: string };
const initial: Policy = { deviceIds: [], level: 'devices', accounts: false, edit: false, media: false, days: 90 };
const levels = ['devices', 'screen', 'control'] as const;
const date = (ms: number) => new Date(ms).toLocaleString();

function Permissions({ devices, value, onChange }: { devices: Phone[]; value: Policy; onChange(value: Policy): void }) {
  const { deviceIds, accounts, level, days } = value;
  return <div className="web-form permissions">
    <fieldset>
      <legend>{t('web.allowDevices')}</legend>
      <div className="web-devices">
        {devices.map(d => <label key={d.id} className="web-check">
          <input type="checkbox" checked={deviceIds.includes(d.id)} onChange={e => onChange({ ...value,
            deviceIds: e.target.checked ? [...deviceIds, d.id] : deviceIds.filter(id => id !== d.id) })} />
          <span>{d.name}<small className="muted">{[d.name === d.model ? '' : d.model,
            d.status === 'online' ? t('status.online') : t('status.offline')].filter(Boolean).join(' · ')}</small></span>
        </label>)}
        {!devices.length && <span className="muted">{t('web.noDevices')}</span>}
      </div>
    </fieldset>
    <div className="web-fields">
      <label>{t('web.permission')}<select aria-label={t('web.permission')} value={level} onChange={e => onChange({ ...value, level: e.target.value as Level, media: e.target.value === 'control' && value.media })}>
        {levels.map(level => <option key={level} value={level}>{t(('web.' + level) as 'web.devices' | 'web.screen' | 'web.control')}</option>)}
      </select></label>
      <label>{t('web.duration')}<select aria-label={t('web.duration')} value={days} onChange={e => onChange({ ...value, days: Number(e.target.value) })}>
        {[1, 30, 90, 365].map(n => <option key={n} value={n}>{t('web.days', { days: n })}</option>)}
      </select></label>
    </div>
    {level !== 'devices' && <p className="muted">{t(level === 'screen' ? 'web.screenHint' : 'web.controlHint')}</p>}
    {level === 'control' && <label className="web-check"><input type="checkbox" checked={value.media}
      onChange={e => onChange({ ...value, media: e.target.checked })} />{t('web.mediaScope')}</label>}
    <label className="web-check"><input type="checkbox" checked={accounts}
      onChange={e => onChange({ ...value, accounts: e.target.checked, edit: e.target.checked && value.edit })} />{t('web.accountScope')}</label>
    {accounts && <label className="web-check"><input type="checkbox" checked={value.edit}
      onChange={e => onChange({ ...value, edit: e.target.checked })} />{t('web.editScope')}</label>}
  </div>;
}

export function Consent({ id }: { id: string }) {
  const [pending, setPending] = useState<Pending>();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<Pending>('oauth/pending', { id }).then(setPending).catch(e => setError(e.message));
  }, [id]);
  async function decide(allow: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const { redirect } = await api<{ redirect: string }>('oauth/decision', { id, allow, policy: value });
      location.assign(redirect);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  if (!pending) return error ? <p role="alert">{error}</p> : <span className="spinner" />;
  return <>
    <div className="web-form">
      <h2>{t('web.authorize')} · <bdi>{pending.name}</bdi></h2>
      <p className="muted">{t('web.originHint')}</p>
      <div className="web-client"><strong>{t('web.callback')}</strong><code>{pending.redirect}</code></div>
    </div>
    <Permissions devices={pending.devices} value={value} onChange={setValue} />
    {error && <p role="alert" className="tone-danger">{error}</p>}
    <div className="row between">
      <Button disabled={busy} onClick={() => void decide(false)}>{t('web.deny')}</Button>
      <Button variant="primary" loading={busy} disabled={!value.deviceIds.length} onClick={() => void decide(true)}>{t('web.allow')}</Button>
    </div>
  </>;
}

export function Copy({ value }: { value: string }) {
  const toast = useToast();
  return <Button size="sm" onClick={async () => {
    try { await navigator.clipboard.writeText(value); toast.success(t('web.copyDone')); }
    catch { toast.error(new Error(t('common.copyFailed'))); }
  }}>{t('common.copy')}</Button>;
}

function CreateToken({ origin, devices, reload, close }: { origin: string; devices: Phone[]; reload(): void; close(): void }) {
  const [value, setValue] = useState(initial);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function issue() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api<{ token: string }>('agents/issue', { origin, name: name.trim(), policy: value });
      setToken(result.token);
      reload();
    } catch (error) { toast.error(error); }
    finally { setBusy(false); }
  }
  if (token) return <div className="web-form web-inset">
    <strong>{name}</strong><p>{t('web.tokenOnce')}</p>
    <div className="row web-copy"><input type="password" autoComplete="off" readOnly value={token} aria-label="Bearer" /><Copy value={token} /></div>
    <code>codex mcp add {origin.startsWith('https:') ? 'agenmobi-remote' : 'agenmobi'} --url {origin}/mcp --bearer-token-env-var AGENMOBI_MCP_TOKEN</code>
    <Button onClick={close}>{t('common.done')}</Button>
  </div>;
  return <form className="web-form web-inset" onSubmit={e => { e.preventDefault(); void issue(); }}>
    <p className="muted">{t('web.tokenHint')}</p>
    <label>{t('web.tokenName')}<input value={name} onChange={e => setName(e.target.value)} required maxLength={80} placeholder="Agent" /></label>
    <Permissions devices={devices} value={value} onChange={setValue} />
    <div className="row between">
      <Button disabled={busy} onClick={close}>{t('common.cancel')}</Button>
      <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || !value.deviceIds.length}>{t('web.issueToken')}</Button>
    </div>
  </form>;
}
export function remoteOrigins(data: AccessSettings) {
  const urls = data.origins.filter(value => value.startsWith('https://'));
  const domain = 'https://' + data.domain;
  return urls.includes(domain) ? [domain, ...urls.filter(value => value !== domain)] : urls;
}

// Keep the full address readable on small screens while retaining the
// platform's native keyboard and touch picker when there is a choice.
export function Address({ value, options, label, onChange, disabled, suffix = '' }: {
  value: string; options: string[]; label: string; onChange(value: string): void; disabled?: boolean; suffix?: string;
}) {
  const url = value + suffix;
  return <div className="row web-copy">
    {options.length > 1 ? <div className="address-picker">
      <span aria-hidden="true">{url}</span>
      <select value={value} aria-label={label} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {options.map(item => <option key={item} value={item}>{item + suffix}</option>)}
      </select>
    </div> : <code>{url}</code>}
    <Copy value={url} />
  </div>;
}

function actionText(action: string) {
  if (action === 'media_enabled') return t('web.mediaEnabled');
  if (action === 'media_disabled') return t('web.mediaDisabled');
  if (action === 'expired') return t('web.expiredGrant');
  if (action === 'authorized' || action === 'issued' || action === 'reused' || action === 'revoked') {
    return t(('web.' + action) as 'web.authorized' | 'web.issued' | 'web.reused' | 'web.revoked');
  }
  return action;
}

export function Agents({ data, reload, remote }: { data: AccessSettings; reload(): void; remote: boolean }) {
  const { devices, events, enabled } = data;
  const origins = remote ? remoteOrigins(data) : data.hostOrigin ? [data.hostOrigin] : [];
  const grants = data.grants.filter(grant => grant.origin.startsWith('https://') === remote);
  const { t } = useLocale();
  const [target, setTarget] = useState('');
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const origin = origins.includes(target) ? target : origins[0];
  const url = origin + '/mcp';
  const serverName = remote ? 'agenmobi-remote' : 'agenmobi';
  const command = 'codex mcp add ' + serverName + ' --url ' + url;
  const device = (id: string) => devices.find(d => d.id === id)?.name ?? id;
  async function setMedia(grant: Grant, enabled: boolean) {
    if (!window.confirm(t(enabled ? 'web.allowMedia' : 'web.stopMedia', { name: grant.name }))) return;
    try { await api('agents/media', { id: grant.id, enabled }); reload(); }
    catch (error) { toast.error(error); }
  }
  async function revoke(grant: Grant) {
    if (!window.confirm(t('web.revokeConfirm', { name: grant.name }))) return;
    try { await api('agents/revoke', { id: grant.id }); reload(); }
    catch (error) { toast.error(error); }
  }
  return <section className="block access-panel" aria-label={t('web.mcp')}>
    <h2>{t(remote ? 'access.remoteMcp' : 'access.localMcp')}</h2>
    {enabled && origin ? <>
      <p className="muted">{t('web.installMcp')}</p>
      <Address value={origin} options={origins} suffix="/mcp" label={t('web.endpoint')} disabled={creating} onChange={setTarget} />
      {origin !== 'https://' + data.domain && <p className="muted">{t(origin.startsWith('http:') ? 'web.loopback' : 'web.private')}</p>}
      <details className="access-disclosure"><summary>{t('web.codex')}</summary>
        <div className="row web-copy"><code>{command}</code><Copy value={command} /></div>
        <div className="row web-copy"><code>codex mcp login {serverName}</code><Copy value={'codex mcp login ' + serverName} /></div>
      </details>
      {data.origins.includes(origin) && (creating ? <CreateToken key={origin} origin={origin} devices={devices} reload={reload} close={() => setCreating(false)} /> :
        <details className="access-disclosure"><summary>{t('access.manualToken')}</summary>
          <Button onClick={() => setCreating(true)}>{t('web.issueToken')}</Button>
        </details>)}
    </> : <p className="muted">{t(enabled ? 'access.noAddress' : 'web.webOff')}</p>}
    <div className="web-list">
      <strong>{t('web.authorizations')} · {grants.length}</strong>
      {!grants.length && <p className="muted">{t('web.noAgents')}</p>}
      {grants.map(grant => <div key={grant.id} className="row between web-item">
        <div>
          <strong><bdi>{grant.name}</bdi> · {grant.oauth ? 'OAuth' : 'Bearer'}</strong>
          <p>{grant.deviceIds.map(device).join(' · ')}</p>
          <p>{t(('web.' + grant.level) as 'web.devices' | 'web.screen' | 'web.control')}{grant.accounts && ' · ' + t('web.accountScope')}</p>
          {grant.level === 'control' && <label className="web-check"><input type="checkbox" checked={!!grant.media}
            onChange={e => void setMedia(grant, e.target.checked)} />{t('web.mediaScope')}</label>}
          {grant.edit && <p>{t('web.editScope')}</p>}
          <p className="muted">{grant.origin}</p>
          <p className="muted">{grant.lastUsed ? t('web.lastUsed', { date: date(grant.lastUsed) }) : t('web.unused')}
            {' · '}{t('web.expires', { date: date(grant.expires) })}</p>
        </div>
        <Button size="sm" onClick={() => void revoke(grant)}>{t('web.revoke')}</Button>
      </div>)}
    </div>
    {events.length > 0 && <details className="access-disclosure"><summary>{t('web.audit')}</summary><div className="web-events">
      {events.map((event, i) => <div className="web-event" key={i}>
        <time className="muted">{date(event.time)}</time>
        <span><bdi>{event.name}</bdi>{event.deviceId && ' · ' + device(event.deviceId)}</span>
        <span className={!event.success ? 'tone-danger' : ''}>{actionText(event.action)}{!event.success && ' · ' + t('web.failed')}</span>
      </div>)}
    </div></details>}
  </section>;
}
