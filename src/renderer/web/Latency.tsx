import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n';
import { Icon } from '../icons';

type Reading = number | 'waiting' | 'timeout';
const Latency = createContext<Reading | null>(null);

// One sampler per connected page, independent of navigation and video renders.
export function LatencyProvider({ children }: { children: ReactNode }) {
  const [reading, setReading] = useState<Reading>('waiting');
  useEffect(() => {
    const web = window.agenmobi.web!;
    let timer: number | undefined;
    let generation = 0;
    async function sample(current: number) {
      const start = performance.now();
      let next: Reading;
      try {
        await web.ping();
        next = Math.round(performance.now() - start);
      } catch {
        next = 'timeout';
      }
      if (current !== generation || document.hidden) return;
      setReading(next);
      timer = window.setTimeout(() => void sample(current), Math.max(500, 2000 - (performance.now() - start)));
    }
    function visibility() {
      generation++;
      clearTimeout(timer);
      setReading('waiting');
      if (!document.hidden) void sample(generation);
    }
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      generation++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return <Latency.Provider value={reading}>{children}</Latency.Provider>;
}

export function WebLatency() {
  const reading = useContext(Latency);
  const { t } = useLocale();
  const value = reading === 'timeout' ? t('web.latencyTimeout')
    : typeof reading === 'number' ? (reading || '<1') + ' ms' : '— ms';
  useEffect(() => {
    if (reading === null || reading === 'waiting') return;
    const original = document.title;
    document.title = original + ' · ' + value;
    return () => { document.title = original; };
  }, [reading, value]);
  if (reading === null) return null;
  const tone = reading === 'waiting' ? 'muted' : reading === 'timeout' || reading >= 250 ? 'danger'
    : reading >= 100 ? 'warn' : 'live';
  return <span className={'web-latency tone-' + tone} title={t('web.latencyHint')}>
    <Icon name="pulse" size={16} />
    <span>{t('web.latency')}</span>
    <strong>{value}</strong>
  </span>;
}
