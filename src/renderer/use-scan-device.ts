import { useState } from 'react';
import { useToast } from './ui';

export function useScanDevice(deviceId: string) {
  const toast = useToast();
  const [scanning, setScanning] = useState(false);
  const scan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await window.agenmobi.invoke<{ sims: number; numbers: number; accounts: number; installed: number }>('scanDevice', { deviceId });
      const found = [
        result.accounts && `${result.accounts} 个账号`,
        result.sims && `${result.sims} 张 SIM 卡`,
        result.numbers && `${result.numbers} 个手机号`,
      ].filter(Boolean).join('、');
      toast.success(found ? `读到 ${found}` : '没有新的账号或 SIM 卡资料',
        result.installed ? `识别到 ${result.installed} 个已安装的社交应用` : undefined);
    } catch (error) {
      toast.error(error, '没有读到');
    } finally {
      setScanning(false);
    }
  };
  return { scan, scanning };
}
