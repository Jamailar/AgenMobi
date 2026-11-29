import { useState } from 'react';
import type { CustomPlatform, CustomPlatformId } from '../../shared/platforms.mjs';
import { useLocale } from '../i18n';
import { Button, Modal, useToast } from '../ui';

export function AccountPlatformSheet({ platform, onClose, onSave }: {
  platform?: CustomPlatform;
  onClose: () => void;
  onSave?: (id: CustomPlatformId) => void;
}) {
  const { t } = useLocale();
  const toast = useToast();
  const [name, setName] = useState(platform?.name ?? '');
  const [icon, setIcon] = useState(platform?.icon);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);

  const chooseIcon = async (file: File) => {
    setReading(true);
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error(t('accountPlatform.fileTooLarge'));
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 96;
        const context = canvas.getContext('2d');
        if (!context) throw new Error(t('accountPlatform.cannotProcess'));
        const edge = Math.min(bitmap.width, bitmap.height);
        context.drawImage(bitmap, (bitmap.width - edge) / 2, (bitmap.height - edge) / 2, edge, edge, 0, 0, 96, 96);
        setIcon(canvas.toDataURL('image/png'));
      } finally {
        bitmap.close();
      }
    } catch (error) {
      toast.error(error, t('accountPlatform.readIconFailed'));
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    if (!name.trim() || reading || saving) return;
    setSaving(true);
    try {
      const { platformId } = await window.agenmobi.invoke<{ platformId: CustomPlatformId }>('saveAccountPlatform', {
        id: platform?.id, name: name.trim(), icon,
      });
      onSave?.(platformId);
      onClose();
    } catch (error) {
      toast.error(error);
    } finally {
      setSaving(false);
    }
  };

  return <Modal title={platform ? t('accountPlatform.editTitle') : t('accountPlatform.addTitle')} onClose={onClose} width={440}
    footer={<><span className="grow" /><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={saving} disabled={reading || !name.trim()} onClick={() => void save()}>{t('common.save')}</Button></>}>
    <form className="fields" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label><span>{t('accountPlatform.appName')}</span><input data-autofocus maxLength={40} value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="account-column-icon">
        <span className="pf pf-custom" aria-hidden="true">{icon ? <img src={icon} alt="" /> : Array.from(name.trim())[0] ?? 'A'}</span>
        <label><span>{t('accountPlatform.appIcon')}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={reading || saving} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void chooseIcon(file);
          }} />
        </label>
        {icon && <Button size="sm" variant="ghost" disabled={reading || saving} onClick={() => setIcon(undefined)}>{t('common.remove')}</Button>}
      </div>
      <button type="submit" hidden />
    </form>
  </Modal>;
}
