import { useEffect, useState } from 'react';
import { AirplayCard, AirplayControls } from '../AirplayCard';
import { DeviceAgent } from '../DeviceAgent';
import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon } from '../icons';
import { Menu } from '../ui';
import type { AirplayDevice } from '../types';

export function AirplayDetail({ device }: { device: AirplayDevice }) {
  const { t } = useLocale();
  const { run, rename, forget, openDeviceContext } = useApp();
  const ready = device.status === 'online' && device.paired && device.verified && Boolean(device.pointerReady);
  const [panel, setPanel] = useState<'control' | 'ai'>(ready ? 'ai' : 'control');
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input, textarea, select') && !document.querySelector('.modal-backdrop')) {
        void run('focus', { deviceId: null });
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [run]);
  const available = device.status === 'online' && device.paired && device.verified && Boolean(device.pointerReady);
  return <section className="page detail">
    <header className="page-head drag"><div className="crumbs">
      <button type="button" className="back" onClick={() => void run('focus', { deviceId: null })}><Icon name="chevronLeft" size={16} />{t('nav.backDeviceWall')}</button>
      <button type="button" className="crumb-name" title={t('app.renameTitle')} onClick={() => rename(device.id)}>{device.name}</button>
    </div>
    <Menu items={[
      { label: t('detail.deviceContext'), icon: 'file', onSelect: () => openDeviceContext(device.id) },
      { label: t('app.renameTitle'), icon: 'edit', onSelect: () => rename(device.id) },
      { label: t('table.removeDevice'), icon: 'trash', danger: true, onSelect: () => forget(device.id) },
    ]} /></header>
    <div className="detail-body">
      <div className="stage airplay-detail-stage"><AirplayCard device={device} expanded /></div>
      <aside className={`inspect${panel === 'ai' ? ' inspect-ai' : ''}`}>
        <div className="inspect-tabs" role="tablist" aria-label={t('detail.deviceTabsAria')}>
          <button type="button" role="tab" className={panel === 'control' ? 'active' : ''} aria-selected={panel === 'control'} onClick={() => setPanel('control')}>{t('detail.tabControl')}</button>
          <button type="button" role="tab" className={panel === 'ai' ? 'active' : ''} aria-selected={panel === 'ai'} onClick={() => setPanel('ai')}>{t('detail.tabAi')}</button>
        </div>
        {panel === 'ai' ? <DeviceAgent deviceId={device.id} available={available} canSchedule
          unavailableReason={device.status !== 'online' ? t('airplay.needMirrorFirst') : t('airplay.needBtFirst')} />
          : <AirplayControls device={device} />}
      </aside>
    </div>
  </section>;
}
