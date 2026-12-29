import { useEffect, useState, type FormEvent } from 'react';
import { browserSupportsWebAuthn, startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { t } from '../i18n';
import { Button } from '../ui';
import { api, request } from './bridge';

export async function addPasskey(name: string, setup?: string) {
  if (!browserSupportsWebAuthn()) throw new Error(t('web.keyFailed'));
  const path = setup ? 'setup' : 'security';
  const challenge = await api<{ id: string; options: PublicKeyCredentialCreationOptionsJSON }>(path + '/key', { setup });
  const credential = await startRegistration({ optionsJSON: challenge.options });
  return api(path + '/verify', { id: challenge.id, credential, name });
}

export async function signInWithPasskey(trustBrowser: boolean) {
  const challenge = await api<{ id: string; options: PublicKeyCredentialRequestOptionsJSON }>('login/key');
  const credential = await startAuthentication({ optionsJSON: challenge.options });
  await api('login/verify', { id: challenge.id, credential, trustBrowser });
}

type Method = 'passkey' | 'password' | 'code';
type Options = Record<Method, boolean> & { trustedUntil?: number };

export function Login({ setup, consent, reason, done }: { setup?: string; consent: boolean; reason: string; done(): void }) {
  const [options, setOptions] = useState<Options>();
  const [method, setMethod] = useState<Method>('code');
  const [code, setCode] = useState('');
  const [error, setError] = useState(reason);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stopped = false;
    void api<Options>('options').then(next => {
      if (stopped) return;
      setOptions(next);
      setMethod(next.passkey && browserSupportsWebAuthn() ? 'passkey' : next.password ? 'password' : next.code ? 'code' : 'passkey');
    }).catch(() => setError(t('web.requestFailed')));
    return () => { stopped = true; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      if (setup) await addPasskey(String(form.get('name') || ''), setup);
      else if (method === 'code') await request('login', code);
      else if (method === 'password') await api('login/password', Object.fromEntries(form));
      else await signInWithPasskey(form.has('trustBrowser'));
      done();
    } catch (error) {
      setError(error instanceof Error && 'status' in error ? error.message : t('web.keyFailed'));
      setBusy(false);
    }
  }
  const methods = (['passkey', 'password', 'code'] as const).filter(name => options?.[name]);
  const labels = { passkey: t('web.passkey'), password: t('web.passwordMethod'), code: t('web.code') };
  return <>
    {consent && <p>{t('web.authorizeHint')}</p>}
    {options && !setup && methods.length > 1 && <select value={method} aria-label={t('web.signIn')}
      onChange={e => { setMethod(e.target.value as Method); setError(''); setCode(''); }}>
      {methods.map(key => <option key={key} value={key}>{labels[key]}</option>)}
    </select>}
    {options && !setup && !methods.length ? <p>{t('web.unconfigured')}</p> : options &&
      <form onSubmit={submit} className="web-login">
        {setup ? <>
          <p>{t('web.initialKey')}</p>
          <label>{t('web.keyLabel')}<input name="name" maxLength={60} defaultValue={t('web.passkey')} required /></label>
        </> : method === 'code' ? <>
          <label htmlFor="code">{t('web.code')}</label>
          <input id="code" className="mono" autoComplete="one-time-code" inputMode="numeric" autoFocus
            value={code} placeholder="00000 00000" onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 10))} />
        </> : method === 'password' ? <>
          <label>{t('web.username')}<input name="username" autoComplete="username" autoFocus required maxLength={64} /></label>
          <label>{t('web.password')}<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
          <label>{t('web.otp')}<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
        </> : !options.code && <label className="web-check">
          <input type="checkbox" name="trustBrowser" disabled={busy} defaultChecked={Boolean(options.trustedUntil)} />{t('web.trustBrowser')}
        </label>}
        <Button type="submit" variant="primary" loading={busy} disabled={!setup && method === 'code' && code.length !== 10}>
          {setup ? t('web.addKey') : method === 'passkey' ? t('web.useKey') :
            consent ? t('web.connecting') : method === 'code' ? t('web.enter') : t('web.signIn')}
        </Button>
        {!setup && method === 'code' && <p className="muted">{t('web.issueHint')}</p>}
      </form>}
    {error && <p role="alert" className="tone-danger">{error}</p>}
  </>;
}
