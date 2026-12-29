import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useApp } from '../app-context';
import { translatePlatformName, useLocale } from '../i18n';
import { Icon, type IconName } from '../icons';
import { AutoTextarea, Button, Kbd, Menu, useTabIndicator, useToast } from '../ui';
import { VideoCanvas, type PointerPosition } from '../VideoCanvas';
import { DeviceAgent } from '../DeviceAgent';
import { WebLatency } from '../web/Latency';
import { canRemove, connectionText, deviceSubtitle, simText, statusLabel, timeAgo } from '../text';
import type { Device, DeviceKey } from '../types';
import { PlatformIcon } from '../platform-icons';
import { useScanDevice } from '../use-scan-device';
import { platformOf } from '../../shared/platforms.mjs';
import { createKeyboardQueue, isImeEvent, mapPhoneKeyEvent, type KeyboardQueue } from '../../shared/phone-keyboard.mjs';

const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl+';

function typingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element || element.dataset.phoneKeyboard === 'true') return false;
  return Boolean(element.closest('input, textarea, select, [contenteditable="true"]'));
}

export function DetailPage({ device }: { device: Device }) {
  const { t } = useLocale();
  const { state, ports, run, startJob, openLaunch, rename, forget } = useApp();
  const toast = useToast();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const web = window.agenmobi.web;
  const [panel, setPanel] = useState<'control' | 'ai'>('control');
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [imeAnchor, setImeAnchor] = useState({ left: '50%', top: '82%' });
  const tabsRef = useTabIndicator<HTMLDivElement>();
  const phoneRef = useRef<HTMLDivElement>(null);
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const queueRef = useRef<KeyboardQueue | null>(null);
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const online = device.status === 'online';
  const isLeader = state.group?.leaderId === device.id;
  const manual = online && (device.control === 'human' || (device.control === 'group' && isLeader));
  const touchBrowser = Boolean(web && window.matchMedia('(pointer: coarse)').matches);
  const canKeyboard = !touchBrowser && manual && device.platform !== 'ios';
  const aiHolds = device.control === 'ai' || device.control === 'taking_over';

  const close = useCallback(() => void run('focus', { deviceId: null }), [run]);
  const press = useCallback((key: DeviceKey, shift = false) => {
    void window.agenmobi.invoke('pressKey', { deviceId: device.id, key, ...(shift ? { shift: true } : {}) }).catch(error => toast.error(error));
  }, [device.id, toast]);
  const paste = useCallback(async (value: string, done?: string) => {
    if (!value) return false;
    try {
      await window.agenmobi.invoke('paste', { deviceId: device.id, text: value });
      if (done) toast.success(done);
      return true;
    } catch (error) { toast.error(error, t('detail.sendFailed')); return false; }
  }, [device.id, toast, t]);
  const send = () => {
    setSending(true);
    void paste(text).then(ok => { if (ok) setText(''); }).finally(() => setSending(false));
  };

  useEffect(() => {
    const queue = createKeyboardQueue({
      sendText: value => window.agenmobi.invoke('typeText', { deviceId: device.id, text: value }),
      sendKey: (key, shift) => window.agenmobi.invoke('pressKey', { deviceId: device.id, key, ...(shift ? { shift: true } : {}) }),
      onError: error => toastErrorRef.current(error, t('detail.sendFailed')),
    });
    queueRef.current = queue;
    return () => {
      queue.clear();
      if (queueRef.current === queue) queueRef.current = null;
    };
  }, [device.id]);

  useEffect(() => {
    if (!canKeyboard) queueRef.current?.clear();
  }, [canKeyboard]);

  const focusKeyboardAt = useCallback((point?: { clientX: number; clientY: number }) => {
    if (!canKeyboard) return;
    const phone = phoneRef.current;
    if (point && phone) {
      const rect = phone.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const pad = Math.min(24, rect.width / 2, rect.height / 2);
        const x = Math.max(pad, Math.min(rect.width - pad, point.clientX - rect.left));
        const y = Math.max(pad, Math.min(rect.height - pad, point.clientY - rect.top));
        setImeAnchor({ left: `${Math.round(x)}px`, top: `${Math.round(y)}px` });
      }
    }
    keyboardRef.current?.focus({ preventScroll: true });
  }, [canKeyboard]);

  useEffect(() => {
    if (!canKeyboard || document.querySelector('.modal-backdrop')) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && typingTarget(active)) return;
    keyboardRef.current?.focus({ preventScroll: true });
  }, [canKeyboard, device.id]);

  const flushKeyboardText = (target: HTMLTextAreaElement) => {
    const value = target.value;
    if (!value) return;
    target.value = '';
    if (!canKeyboard) return;
    queueRef.current?.enqueueText(value);
  };

  const onKeyboardKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || isImeEvent(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (document.querySelector('.modal-backdrop')) return;
    const mapped = mapPhoneKeyEvent(event.nativeEvent, { isMac });
    if (mapped.action === 'close') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (mapped.action === 'key') {
      if (!canKeyboard) return;
      event.preventDefault();
      event.stopPropagation();
      queueRef.current?.enqueueKey({ key: mapped.key, shift: mapped.shift, repeat: mapped.repeat });
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target === keyboardRef.current) return;
      if (document.querySelector('.modal-backdrop')) return;
      if (event.key === 'Escape' && !typingTarget(event.target)) { event.preventDefault(); close(); return; }
      if (!manual || typingTarget(event.target)) return;
      const target = event.target as HTMLElement | null;
      const inInteractiveControl = Boolean(target?.closest('button, a, [role="tab"], [role="menuitem"]'));
      if (canKeyboard && !inInteractiveControl) {
        const mapped = mapPhoneKeyEvent(event, { isMac });
        if (mapped.action === 'key') {
          event.preventDefault();
          queueRef.current?.enqueueKey({ key: mapped.key, shift: mapped.shift, repeat: mapped.repeat });
          return;
        }
      }
      const primary = isMac ? event.metaKey : event.ctrlKey;
      const keys: Record<string, DeviceKey> = { '1': 'BACK', '2': 'HOME', '3': 'RECENTS', ArrowUp: 'VOLUME_UP', ArrowDown: 'VOLUME_DOWN' };
      if (primary && keys[event.key]) { event.preventDefault(); press(keys[event.key]); return; }
      if (!primary && !event.altKey && event.key === 'Enter') { event.preventDefault(); press('ENTER'); }
    };
    const onPaste = (event: ClipboardEvent) => {
      if (event.target === keyboardRef.current) return;
      if (!manual || typingTarget(event.target) || document.querySelector('.modal-backdrop')) return;
      const value = event.clipboardData?.getData('text/plain');
      if (!value) return;
      event.preventDefault();
      void paste(value.slice(0, 4096), t('detail.pastedToast'));
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('paste', onPaste); };
  }, [manual, canKeyboard, close, press, paste, t]);

  const pointer = (action: 'down' | 'move' | 'up' | 'cancel', point: PointerPosition) => {
    void window.agenmobi.invoke('pointer', { deviceId: device.id, action, ...point }).catch(error => toast.error(error));
  };
  const scroll = (point: PointerPosition, dx: number, dy: number) =>
    window.agenmobi.invoke('scroll', { deviceId: device.id, ...point, dx, dy }).catch(error => toast.error(error));
  const onError = useCallback((message: string) => toast.push({ tone: 'warn', title: t('detail.decodeErrorTitle'), detail: message }), [toast, t]);
  const takeOver = () => void run('takeover', { deviceId: device.id });

  const veil = !online ? statusLabel(device.status)
    : device.control === 'busy' ? t('detail.busyVeil')
    : device.control === 'group' && !isLeader ? t('detail.syncVeil') : '';

  return <section className="page detail">
    <header className="page-head drag">
      <div className="crumbs">
        <button type="button" className="back" onClick={close} title={t('nav.backDevicesTitle')}><Icon name="chevronLeft" size={16} />{t('nav.backDeviceWall')}</button>
        <button type="button" className="crumb-name" onClick={() => rename(device.id)} title={t('app.renameTitle')}>{device.name}</button>
      </div>
      {web && <WebLatency />}
      {device.registered !== false && <Menu items={[
        { label: t('app.renameTitle'), icon: 'edit', onSelect: () => rename(device.id) },
        { label: t('table.removeDevice'), icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />}
    </header>

    <div className="detail-body">
      <div className="stage">
        <div className="stage-fit">
          <div ref={phoneRef} className={`phone${aiHolds ? ' ai' : ''}${keyboardActive && canKeyboard && !aiHolds ? ' kbd-active' : ''}${device.rotation === 90 || device.rotation === 270 ? ' landscape' : ''}`}>
            <VideoCanvas key={`${device.id}:${ports[device.id]?.generation ?? 0}`} port={ports[device.id]?.port}
              interactive={manual} onFocusInteract={canKeyboard ? focusKeyboardAt : undefined} onPointer={pointer} onScroll={scroll} onError={onError} label={t('wall.screenAria', { name: device.name })}
              placeholder={online ? (device.mirror === 'error' ? t('detail.screenInterrupted') : '') : statusLabel(device.status)} />
            {canKeyboard && <textarea
              ref={keyboardRef}
              data-phone-keyboard="true"
              className="phone-keyboard"
              aria-label={t('detail.keyboardAria', { name: device.name })}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              tabIndex={0}
              style={imeAnchor}
              onFocus={() => setKeyboardActive(true)}
              onBlur={event => {
                composingRef.current = false;
                event.currentTarget.value = '';
                setKeyboardActive(false);
              }}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={event => {
                composingRef.current = false;
                flushKeyboardText(event.currentTarget);
              }}
              onInput={event => {
                if (composingRef.current || (event.nativeEvent as InputEvent).isComposing) return;
                flushKeyboardText(event.currentTarget);
              }}
              onKeyDown={onKeyboardKeyDown}
              onPaste={event => {
                const value = event.clipboardData?.getData('text/plain');
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.value = '';
                if (!canKeyboard || !value) return;
                void paste(value.slice(0, 4096), t('detail.pastedToast'));
              }}
            />}
            {aiHolds && <div className="ai-band" role="status">
              <span className="ai-band-label"><Icon name="ai" size={13} />{device.control === 'taking_over' ? t('detail.takingOverEllipsis') : t('control.ai')}</span>
              <button type="button" className="ai-band-btn" disabled={device.control === 'taking_over'} onClick={takeOver}>{t('detail.takeOver')}</button>
            </div>}
            {!aiHolds && veil && <div className="veil"><p>{veil}</p></div>}
          </div>
        </div>
        <div className="keys" role="toolbar" aria-label={t('detail.phoneKeysAria')}>
          <Key icon="back" label={t('detail.keyBack')} hint={`${mod}1`} disabled={!manual} onClick={() => press('BACK')} />
          <Key icon="home" label={t('detail.keyHome')} hint={`${mod}2`} disabled={!manual} onClick={() => press('HOME')} />
          <Key icon="recents" label={t('detail.keyRecents')} hint={`${mod}3`} disabled={!manual} onClick={() => press('RECENTS')} />
        </div>
      </div>

      <aside className={`inspect${panel === 'ai' ? ' inspect-ai' : ''}`}>
        {!web && <div className="inspect-tabs">
          <div className="tabs tabs-pill tabs-seg tabs-fill" role="tablist" aria-label={t('detail.deviceTabsAria')} ref={tabsRef}>
            <button type="button" role="tab" aria-selected={panel === 'control'} className={panel === 'control' ? 'active' : ''} onClick={() => setPanel('control')}>
              <Icon name="hand" size={14} />{t('detail.tabControl')}</button>
            <button type="button" role="tab" aria-selected={panel === 'ai'} className={panel === 'ai' ? 'active' : ''} onClick={() => setPanel('ai')}>
              <Icon name="ai" size={14} />{t('detail.tabAi')}{aiHolds && <span className="dot dot-ai" />}</button>
          </div>
        </div>}
        {panel === 'ai' ? <DeviceAgent key={device.id} deviceId={device.id} available={online && device.registered !== false && device.control !== 'group' && device.control !== 'busy' && device.control !== 'taking_over'}
          canSchedule={device.registered !== false}
          unavailableReason={!online ? statusLabel(device.status) : device.registered === false ? t('detail.unavailableUnregistered') : device.control === 'group' ? t('detail.unavailableGroup') : device.control === 'busy' ? t('detail.unavailableBusy') : t('detail.unavailableGeneric')} /> : <div className="inspect-pane" key="control">
        <section>
          <h2>{t('detail.typeText')}</h2>
          <div className={`composer compact${manual ? '' : ' disabled'}`}>
            <AutoTextarea value={text} maxHeight={140} disabled={!manual} placeholder={t('detail.typePlaceholder')}
              onChange={event => setText(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && text) { event.preventDefault(); send(); } }} />
            <div className="composer-bar">
              <span className="hint">{device.platform !== 'ios' ? t(touchBrowser ? 'web.touch' : web ? 'web.keyboard' : 'detail.typeHintAndroid') : <>{t('detail.typeHintIos', { mod: '' })}<Kbd>{mod}V</Kbd></>}</span>
              <button type="submit" className="composer-send" disabled={!text || !manual || sending} onClick={send}
                aria-label={t('detail.sendToPhoneAria')} title={t('detail.sendTitle', { mod })}>{sending ? <span className="spinner" /> : <Icon name="send" size={14} />}</button>
            </div>
          </div>
        </section>

        <section>
          <h2>{t('detail.actions')}</h2>
          <div className="rows">
            {web && <Row icon="phone" label={t('web.wake')} disabled={!manual} onClick={() => void run('wake', { deviceId: device.id })} />}
            <Row icon="launch" label={t('wall.openApp')} disabled={!online} onClick={() => openLaunch([device.id])} />
            <Row icon="camera" label={t(web ? 'wall.screenshot' : 'detail.screenshotToMac')} disabled={!online} onClick={() => void startJob('screenshot', [device.id])} />
            <Row icon="image" label={t('wall.sendPictures')} disabled={!online} onClick={() => void startJob('pictures', [device.id])} />
            {web && <Row icon="file" label={t('job.kind.videos')} disabled={!online} onClick={() => void startJob('videos', [device.id])} />}
            <Row icon="apk" label={t('wall.installApk')} disabled={!online} onClick={() => void startJob('install', [device.id])} />
            <Row icon="volUp" label={t('detail.volUp')} hint={`${mod}↑`} disabled={!manual} onClick={() => press('VOLUME_UP')} />
            <Row icon="volDown" label={t('detail.volDown')} hint={`${mod}↓`} disabled={!manual} onClick={() => press('VOLUME_DOWN')} />
            <Row icon="refresh" label={t('detail.refreshScreen')} disabled={!online} onClick={() => void run('resync', { deviceId: device.id })} />
          </div>
        </section>

        <DeviceData device={device} />

        <section>
          <h2>{t('detail.deviceInfo')}</h2>
          <dl className="facts">
            <dt>{t('detail.model')}</dt><dd>{deviceSubtitle(device)}</dd>
            {device.connection && <><dt>{t('detail.connection')}</dt><dd>{connectionText[device.connection]}</dd></>}
            {device.address && <><dt>{t('detail.address')}</dt><dd className="mono">{device.address}</dd></>}
          </dl>
          {device.error && <p className="hint tone-danger">{device.error}</p>}
        </section>
        </div>}
      </aside>
    </div>
  </section>;
}

function Key({ icon, label, hint, disabled, onClick }: { icon: IconName; label: string; hint: string; disabled: boolean; onClick: () => void }) {
  return <button type="button" className="key" disabled={disabled} onClick={onClick} title={`${label}  ${hint}`} aria-label={label}>
    <Icon name={icon} size={18} />
  </button>;
}

function Row({ icon, label, hint, disabled, onClick }: { icon: IconName; label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="row-btn" disabled={disabled} onClick={onClick}>
    <Icon name={icon} size={16} /><span className="grow">{label}</span>{hint && <span className="hint">{hint}</span>}
  </button>;
}

/** Who is signed in on this phone, and which SIM cards it holds. */
function DeviceData({ device }: { device: Device }) {
  const { t } = useLocale();
  const { state, run, openLaunch, openAccount, openDeviceContext, openSims } = useApp();
  const { scan, scanning } = useScanDevice(device.id);
  const accounts = state.accounts.filter(account => account.deviceId === device.id);
  const missing = (device.installedPlatforms ?? []).filter(id => !accounts.some(account => account.platform === id));
  const sims = device.sims ?? [];
  const online = device.status === 'online';
  const hasDeviceContext = Boolean(device.note?.trim() || device.context?.trim());

  return <>
    <section>
      <div className="row between">
        <h2>{t('detail.deviceContext')}</h2>
        <Button size="sm" variant="ghost" disabled={device.registered === false} onClick={() => openDeviceContext(device.id)}>
          {hasDeviceContext ? t('common.edit') : t('common.add')}
        </Button>
      </div>
      {device.note?.trim() && <p className="device-context-note">{device.note}</p>}
      {device.context?.trim()
        ? <p className="context-preview">{device.context}</p>
        : !device.note?.trim() && <p className="hint">{t('detail.noDeviceContextHint')}</p>}
    </section>

    <section>
      <div className="row between">
        <h2>{t('detail.accounts')}</h2>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => openAccount(undefined, { deviceId: device.id })}>{t('common.add')}</Button>
      </div>
      {accounts.length ? <div className="rows">
        {accounts.map(account => {
          const pf = platformOf(account.platform, state.customPlatforms);
          const pfLabel = pf.id.startsWith('custom-') ? pf.name : translatePlatformName(pf.id, pf.name);
          const canDirectLaunch = Boolean(online && device.platform !== 'ios' && pf.packageName);
          return <div key={account.id} className="acct-mini-row">
            <button
              type="button"
              className="row-btn acct-mini"
              disabled={!online}
              onClick={() => {
                if (canDirectLaunch) {
                  void run('runJob', { kind: 'launch', deviceIds: [device.id], packageName: pf.packageName! },
                    t('accounts.openingPlatform', { name: pfLabel }));
                } else {
                  openLaunch([device.id]);
                }
              }}
              title={[canDirectLaunch ? t('accounts.openPlatform', { name: pfLabel }) : t('wall.openApp'), account.name, account.note].filter(Boolean).join(' · ')}
            >
              <PlatformIcon platform={account.platform} size={20} />
              <span className="ellipsis acct-mini-handle">{account.handle}</span>
              {account.note ? <span className="hint ellipsis grow">{account.note}</span> : <span className="grow" />}
              {account.context?.trim() && <Icon name="file" size={13} className="acct-doc-flag" />}
              {account.simSlot && <span className="hint acct-mini-slot">{t('common.slot', { slot: account.simSlot })}</span>}
            </button>
            <button
              type="button"
              className="acct-mini-edit"
              aria-label={t('detail.editAccountAria', { handle: account.handle })}
              title={t('common.edit')}
              onClick={() => openAccount(account.id)}
            >
              <Icon name="edit" size={14} />
            </button>
          </div>;
        })}
      </div> : <p className="hint">{t('detail.noAccountsHint')}</p>}
      {missing.length > 0 && <div className="acct-missing">
        <span className="hint">{t('detail.installedUnregistered')}</span>
        <span className="pf-strip">{missing.map(id => <button key={id} type="button" className="pf-btn" title={t('detail.registerPlatformAccount', { name: translatePlatformName(id, platformOf(id).name) })}
          onClick={() => openAccount(undefined, { platform: id, deviceId: device.id })}><PlatformIcon platform={id} size={20} /></button>)}</span>
      </div>}
    </section>

    <section>
      <div className="row between">
        <h2>{t('detail.simCards')}</h2>
        <Button size="sm" variant="ghost" onClick={() => openSims(device.id)}>{sims.length ? t('common.edit') : t('common.add')}</Button>
      </div>
      {sims.length ? <div className="sim-facts">
        {sims.map(sim => <div key={sim.slot} className="row"><Icon name="sim" size={15} className="muted" />
          <span className="grow">{simText(sim)}</span>{sim.note && <span className="hint">{sim.note}</span>}</div>)}
      </div> : <p className="hint">{t('detail.notRegistered')}</p>}
      {device.platform === 'android' && <div className="row between">
        <Button size="sm" variant="secondary" icon="scan" loading={scanning} disabled={!online} onClick={() => void scan()}>{t('table.scanDevice')}</Button>
        {device.scannedAt && <span className="hint">{t('detail.lastScanned', { time: timeAgo(device.scannedAt) })}</span>}
      </div>}
    </section>
  </>;
}
