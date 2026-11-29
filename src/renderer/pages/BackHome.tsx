import { useApp } from '../app-context';
import { Icon } from '../icons';

/** Returns to the device wall, which is the app's only home. */
export function BackHome() {
  const { setPage } = useApp();
  return <button type="button" className="back back-home" onClick={() => setPage('devices')} title="返回设备 (Esc)" aria-label="返回设备">
    <Icon name="chevronLeft" size={18} />
  </button>;
}
