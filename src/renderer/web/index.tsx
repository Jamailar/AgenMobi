import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Root } from '../App';
import { BrandMark } from '../icons';
import { Button } from '../ui';
import { getLocale, setLocale, t } from '../i18n';
import { api, connect, request } from './bridge';
import { Login } from './Login';
import { LatencyProvider } from './Latency';
import { Consent } from './Agents';
import '../styles/tokens.css';
import '../styles/app.css';
import '../styles/access.css';
import '../styles/motion.css';
import './web.css';

document.documentElement.classList.remove('mac');
localStorage.removeItem('agenmobi:web:session');
if (!localStorage.getItem('agenmobi:locale')) setLocale('zh-CN');
const fragment = location.hash.slice(1);
const ticket = /^[a-f0-9]{48}$/.test(fragment) ? fragment : '';
const consent = /^authorize=([\w-]{43})$/.exec(fragment)?.[1];
const setup = /^setup=([\w-]{43})$/.exec(fragment)?.[1];
if (fragment) history.replaceState(null, '', location.pathname);
window.addEventListener('hashchange', () => {
  if (/^#(?:(?:setup|authorize)=[\w-]{43}|[a-f0-9]{48})$/.test(location.hash)) location.reload();
});
type Mode = 'checking' | 'login' | 'connected' | 'busy' | 'lost' | 'offline' | 'disabled' | 'consent';

function Gateway() {
  const [mode, setMode] = useState<Mode>(setup ? 'login' : 'checking');
  const [reason, setReason] = useState('');
  const [attempt, setAttempt] = useState({ replace: false, code: ticket, setup: Boolean(setup) });
  const [, changeLanguage] = useState(getLocale);
  const supported = window.isSecureContext && (Boolean(consent || setup) || typeof VideoDecoder !== 'undefined');

  useEffect(() => {
    if (!supported || attempt.setup) return;
    let stopped = false;
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let delay = 1500;
    function retry() {
      if (stopped) return;
      setMode('offline');
      timer = window.setTimeout(() => void start(false), delay);
      delay = Math.min(15_000, delay * 2);
    }
    async function start(replace: boolean, key?: string) {
      try {
        if (key) await request('login', key, { 'X-AgenMobi-Launch': '1' });
        const { recent } = await api<{ recent: boolean }>('session');
        if (stopped) return;
        if (consent) {
          if (!recent) setReason(t('web.recent'));
          return setMode(recent ? 'consent' : 'login');
        }
        socket = connect(replace, api => {
          if (stopped) return;
          window.agenmobi = api;
          delay = 1500;
          setMode('connected');
        }, status => {
          if (stopped) return;
          if (status === 4009 || status === 4010) setMode(status === 4009 ? 'busy' : 'lost');
          else if (status === 4011) setMode('disabled');
          else if (status === 4001) setMode('login');
          else retry();
        });
      } catch (error) {
        if (stopped) return;
        if (error instanceof Error && 'status' in error && (error.status === 401 || error.status === 429)) {
          setReason(key ? error.message : '');
          setMode('login');
        } else retry();
      }
    }
    void start(attempt.replace, attempt.code);
    return () => { stopped = true; clearTimeout(timer); socket?.close(); };
  }, [attempt, supported]);

  if (mode === 'connected') return <LatencyProvider><Root /></LatencyProvider>;
  const waiting = mode === 'checking' || mode === 'offline';
  function start(replace = false) {
    setReason('');
    setMode('checking');
    setAttempt({ replace, code: '', setup: false });
  }
  return <main className={'web-gateway' + (mode === 'consent' ? ' consent' : '')}>
    <section>
      <div className="row"><BrandMark size={40} /><h1>AgenMobi</h1></div>
      {!supported ? <p>{t('web.unsupported')}</p> : mode === 'disabled' ? <p role="status">{t('web.disabled')}</p> : waiting ?
        <p role="status" className="row muted"><span className="spinner" />{t(mode === 'checking' ? 'web.connecting' : 'web.disconnected')}</p> :
        mode === 'consent' && consent ? <Consent id={consent} /> :
        mode === 'login' ? <Login setup={attempt.setup ? setup : undefined} consent={Boolean(consent)} reason={reason} done={() => start()} /> :
        <><p>{t(mode === 'busy' ? 'web.busy' : 'web.lost')}</p>
          <Button variant="primary" onClick={() => start(true)}>{t('web.replace')}</Button></>}
      <button type="button" className="link" onClick={() => {
        setLocale(getLocale() === 'en' ? 'zh-CN' : 'en');
        changeLanguage(getLocale());
      }}>{getLocale() === 'en' ? '简体中文' : 'English'}</button>
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Gateway />);
