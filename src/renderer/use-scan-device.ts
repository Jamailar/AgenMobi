import { useState } from 'react';
import { useLocale } from './i18n';
import { useToast } from './ui';

export function useScanDevice(deviceId: string) {
  const { t, locale } = useLocale();
  const toast = useToast();
  const [scanning, setScanning] = useState(false);
  const scan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await window.agenmobi.invoke<{ sims: number; numbers: number; accounts: number; installed: number }>('scanDevice', { deviceId });
      const sep = locale === 'zh-CN' ? '、' : ', ';
      const found = [
        result.accounts && t('scan.accountsCount', { count: result.accounts }),
        result.sims && t('scan.simsCount', { count: result.sims }),
        result.numbers && t('scan.numbersCount', { count: result.numbers }),
      ].filter(Boolean).join(sep);
      toast.success(found ? t('scan.foundSummary', { summary: found }) : t('scan.noneFound'),
        result.installed ? t('scan.installedSocialApps', { count: result.installed }) : undefined);
    } catch (error) {
      toast.error(error, t('scan.failed'));
    } finally {
      setScanning(false);
    }
  };
  return { scan, scanning };
}
