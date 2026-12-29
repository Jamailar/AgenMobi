import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, useToast } from '../ui';
import { useLocale } from '../i18n';
import { api } from './bridge';
import { addPasskey, signInWithPasskey } from './Login';
import { Copy, type AccessSettings } from './Agents';

type Setup = { id: string; seed: string; qr: string };
function PasswordForm({ close, saved }: { close(): void; saved(): void }) {
  const { t } = useLocale();
  const toast = useToast();
  const [setup, setSetup] = useState<Setup>();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  useEffect(() => {
    if (!setup) return;
    const timer = setTimeout(() => { setSetup(undefined); setCode(''); }, 300000);
    return () => clearTimeout(timer);
  }, [setup]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (busy) return;
    setBusy(true);
    try {
      if (setup) {
        await api('security/confirm', { id: setup.id, code });
        saved();
      } else {
        if (data.get('password') !== data.get('repeat')) throw new Error(t('web.mismatch'));
        const result = await api<Setup>('security/password', { username: data.get('username'), password: data.get('password') });
        setSetup(result);
      }
    } catch (e) { toast.error(e); }
    finally { setBusy(false); }
  }
  return <form className="web-form web-inset" onSubmit={submit}>
    {!setup ? <>
      <p className="muted">{t('web.passwordHint')}</p>
      <label>{t('web.username')}<input name="username" autoComplete="username" maxLength={64} required /></label>
      <div className="web-fields">
        <label>{t('web.password')}<input name="password" autoComplete="new-password" type="password" minLength={12} maxLength={256} required /></label>
        <label>{t('web.repeat')}<input name="repeat" autoComplete="new-password" type="password" minLength={12} maxLength={256} required /></label>
      </div>
    </> : <>
      <p>{t('web.scan')}</p>
      <img src={setup.qr} width="216" height="216" alt="TOTP" />
      <details><summary>{t('web.manual')}</summary><div className="row web-copy"><code>{setup.seed}</code><Copy value={setup.seed} /></div></details>
      <label>{t('web.otp')}<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" value={code}
        onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} required /></label>
    </>}
    <div className="row between">
      <Button disabled={busy} onClick={close}>{t('common.cancel')}</Button>
      <Button type="submit" variant="primary" loading={busy}>{t(setup ? 'web.verify' : 'web.next')}</Button>
    </div>
  </form>;
}

export function Security({ data, reload }: { data: AccessSettings; reload(): void }) {
  const { t } = useLocale();
  const toast = useToast();
  const [domain, setDomain] = useState<string>();
  const [editing, setEditing] = useState<'password' | 'key'>();
  const [keyName, setKeyName] = useState('');
  const [setup, setSetup] = useState('');
  const [busy, setBusy] = useState(false);
  const hasKey = data.keys.some(key => key.rp === data.domain);
  const value = domain ?? data.domain;
  useEffect(() => {
    setSetup('');
  }, [data.domain, data.enabled, hasKey]);
  useEffect(() => {
    if (!setup) return;
    const timer = setTimeout(() => setSetup(''), 300000);
    return () => clearTimeout(timer);
  }, [setup]);
  const saved = () => {
    setEditing(undefined);
    setDomain(undefined);
    setKeyName('');
    setSetup('');
    toast.success(t('web.saved'));
    reload();
  };
  async function save(task: () => Promise<unknown>, confirm?: string) {
    if (busy || (confirm && !window.confirm(confirm))) return;
    setBusy(true);
    try { await task(); saved(); }
    catch (e) { toast.error(e); }
    finally { setBusy(false); }
  }
  const remove = (id?: string) => void save(() => api('security/' + (id ? 'remove-key' : 'remove-password'), { id }),
    t('web.removeCredential'));
  return <section className="block access-panel" aria-label={t('web.security')}>
    <details className="access-disclosure">
      <summary><strong>{t('web.security')}</strong><span className="muted">{data.domain || t('access.optional')}</span></summary>
      <div className="web-list">
    <div className="web-form">
      <strong>{t('web.domain')}</strong>
      {data.local ? <>
        <form className="row web-copy" onSubmit={e => {
          e.preventDefault();
          if (value.trim() === data.domain) return;
          void save(() => api('security/domain', { domain: value.trim() }), data.domain ? t('web.domainChange') : undefined);
        }}>
          <input type="text" aria-label={t('web.domain')} value={value} autoCapitalize="none" spellCheck={false}
            onChange={e => setDomain(e.target.value)} placeholder="phones.example.com" maxLength={253} />
          <Button type="submit" disabled={busy || value.trim() === data.domain}>{t('common.save')}</Button>
        </form>
        <p className="muted">{t('web.domainHint')}</p>
      </> : <><code>{data.domain}</code><p className="muted">{t('web.domainLocal')}</p></>}
      {data.domain && !hasKey && !data.username && <p className="tone-warn">{t('web.domainLocked')}</p>}
    </div>
    {data.local && data.domain && <div className="web-form">
      <strong>{t('access.proxy')}</strong>
      <div className="row web-copy"><code>127.0.0.1:{data.proxyPort}</code><Copy value={'127.0.0.1:' + data.proxyPort} /></div>
    </div>}
    <p className="muted">{t('web.authHint')}</p>
    <div className="web-list">
      <div className="row between">
        <strong>{t('web.passkey')}</strong>
        {data.canRegister && <Button disabled={busy} onClick={() => setEditing('key')}>{t('web.addKey')}</Button>}
        {data.local && data.enabled && data.domain && !hasKey && <Button onClick={async () => {
          try { setSetup((await api<{ url: string }>('security/setup')).url); }
          catch (e) { toast.error(e); }
        }}>{t('web.setupKey')}</Button>}
      </div>
      {!data.canRegister && <p className="muted">{t('web.keyHint')}</p>}
      {setup && <div className="web-form web-inset">
        <p>{t('web.setupHint')}</p>
        <div className="row web-copy"><input readOnly type="password" autoComplete="off" aria-label={t('web.setupKey')} value={setup} /><Copy value={setup} /></div>
        <Button onClick={() => setSetup('')}>{t('common.done')}</Button>
      </div>}
      {data.keys.map(key => <div className="row between web-item" key={key.id}>
        <div><p>{key.name}</p><p className="muted">{key.rp} · {new Date(key.created).toLocaleDateString()}</p></div>
        <Button size="sm" disabled={busy} onClick={() => remove(key.id)}>{t('common.delete')}</Button>
      </div>)}
      {editing === 'key' && <form className="web-form web-inset" onSubmit={e => {
        e.preventDefault();
        void save(() => addPasskey(keyName));
      }}>
        <label>{t('web.keyLabel')}<input maxLength={60} value={keyName} onChange={e => setKeyName(e.target.value)} required /></label>
        <div className="row between">
          <Button disabled={busy} onClick={() => setEditing(undefined)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>{t('web.addKey')}</Button>
        </div>
      </form>}
    </div>
    <div className="row between">
      <div><strong>{t('web.passwordMethod')}</strong>{data.username && <p className="muted">{data.username}</p>}</div>
      <div className="row">
        {data.username && <Button disabled={busy} onClick={() => remove()}>{t('web.disable')}</Button>}
        <Button disabled={busy} onClick={() => setEditing('password')}>{t(data.username ? 'common.edit' : 'web.addPassword')}</Button>
      </div>
    </div>
    {editing === 'password' && <PasswordForm close={() => setEditing(undefined)} saved={saved} />}
      </div>
    </details>
    <div className="row between current-trust">
      {data.trustedUntil && <span className="muted">{t('web.trustedUntil', { date: new Date(data.trustedUntil).toLocaleDateString() })}</span>}
      <Button onClick={() => void save(() => api('security/sessions'), t('web.sessionsConfirm'))}>{t('web.signOutOthers')}</Button>
    </div>
  </section>;
}

export function useAccessSettings(enabled?: boolean) {
  const [data, setData] = useState<AccessSettings>();
  const [error, setError] = useState('');

  const reload = useCallback(() => {
    void api<AccessSettings>('settings').then(data => { setData(data); setError(''); }).catch(e => setError(e.message));
  }, []);
  useEffect(() => {
    reload();
    const refresh = () => { if (!document.hidden) reload(); };
    const interval = setInterval(refresh, 12000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, reload]);
  return { data, error, reload };
}

export function VerifyRecent({ data, reload }: { data: AccessSettings; reload(): void }) {
  const [verifying, setVerifying] = useState(false);
  const { t } = useLocale();
  const toast = useToast();
  return <>
      {!data.recent && <div className="row between verify-recent">
        <p className="hint">{t('web.recent')}</p>
        {!data.local && data.keys.some(key => key.rp === data.domain) && <Button loading={verifying} onClick={async () => {
          setVerifying(true);
          try { await signInWithPasskey(Boolean(data.trustedUntil)); reload(); }
          catch { toast.error(t('web.keyFailed')); }
          finally { setVerifying(false); }
        }}>{t('web.verifyKey')}</Button>}
      </div>}
  </>;
}
