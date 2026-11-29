import { useApp } from '../app-context';
import { useLocale } from '../i18n';
import { Icon } from '../icons';

/** Returns to the device wall, which is the app's only home. */
export function BackHome() {
  const { setPage } = useApp();
  const { t } = useLocale();
  return <button type="button" className="back back-home" onClick={() => setPage('devices')} title={t('nav.backDevicesTitle')} aria-label={t('nav.backDevicesAria')}>
    <Icon name="chevronLeft" size={18} />
  </button>;
}
