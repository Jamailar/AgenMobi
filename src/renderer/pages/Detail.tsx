import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useApp } from '../app-context';
import { Icon, type IconName } from '../icons';
import { AutoTextarea, Button, Kbd, Menu, useTabIndicator, useToast } from '../ui';
import { VideoCanvas, type PointerPosition } from '../VideoCanvas';
import { DeviceAgent } from '../DeviceAgent';
import { canRemove, connectionText, deviceSubtitle, simText, statusText, timeAgo } from '../text';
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
  const { state, ports, run, startJob, openLaunch, rename, forget } = useApp();
  const toast = useToast();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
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
  const canKeyboard = manual && device.platform !== 'ios';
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
    } catch (error) { toast.error(error, '没有发送成功'); return false; }
  }, [device.id, toast]);
  const send = () => {
    setSending(true);
    void paste(text).then(ok => { if (ok) setText(''); }).finally(() => setSending(false));
  };

  useEffect(() => {
    const queue = createKeyboardQueue({
      sendText: value => window.agenmobi.invoke('typeText', { deviceId: device.id, text: value }),
      sendKey: (key, shift) => window.agenmobi.invoke('pressKey', { deviceId: device.id, key, ...(shift ? { shift: true } : {}) }),
      onError: error => toastErrorRef.current(error, '没有发送成功'),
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
      void paste(value.slice(0, 4096), '已粘贴到手机');
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('paste', onPaste); };
  }, [manual, canKeyboard, close, press, paste]);

  const pointer = (action: 'down' | 'move' | 'up' | 'cancel', point: PointerPosition) => {
    void window.agenmobi.invoke('pointer', { deviceId: device.id, action, ...point }).catch(error => toast.error(error));
  };
  const scroll = (point: PointerPosition, dx: number, dy: number) =>
    window.agenmobi.invoke('scroll', { deviceId: device.id, ...point, dx, dy }).catch(error => toast.error(error));
  const onError = useCallback((message: string) => toast.push({ tone: 'warn', title: '画面解码异常', detail: message }), [toast]);
  const takeOver = () => void run('takeover', { deviceId: device.id });

  const veil = !online ? statusText[device.status]
    : device.control === 'busy' ? '正在执行任务，稍后可操作'
    : device.control === 'group' && !isLeader ? '正在跟随主控同步' : '';

  return <section className="page detail">
    <header className="page-head drag">
      <div className="crumbs">
        <button type="button" className="back" onClick={close} title="返回 (Esc)"><Icon name="chevronLeft" size={16} />设备</button>
        <button type="button" className="crumb-name" onClick={() => rename(device.id)} title="重命名">{device.name}</button>
      </div>
      {device.registered !== false && <Menu items={[
        { label: '重命名', icon: 'edit', onSelect: () => rename(device.id) },
        { label: '移除设备', icon: 'trash', danger: true, disabled: !canRemove(device), onSelect: () => forget(device.id) },
      ]} />}
    </header>

    <div className="detail-body">
      <div className="stage">
        <div className="stage-fit">
          <div ref={phoneRef} className={`phone${aiHolds ? ' ai' : ''}${keyboardActive && canKeyboard && !aiHolds ? ' kbd-active' : ''}${device.rotation === 90 || device.rotation === 270 ? ' landscape' : ''}`}>
            <VideoCanvas key={`${device.id}:${ports[device.id]?.generation ?? 0}`} port={ports[device.id]?.port}
              interactive={manual} onFocusInteract={canKeyboard ? focusKeyboardAt : undefined} onPointer={pointer} onScroll={scroll} onError={onError} label={`${device.name} 画面`}
              placeholder={online ? (device.mirror === 'error' ? '画面中断' : '') : statusText[device.status]} />
            {canKeyboard && <textarea
              ref={keyboardRef}
              data-phone-keyboard="true"
              className="phone-keyboard"
              aria-label={`${device.name} 键盘输入`}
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
                void paste(value.slice(0, 4096), '已粘贴到手机');
              }}
            />}
            {aiHolds && <div className="ai-band" role="status">
              <span className="ai-band-label"><Icon name="ai" size={13} />{device.control === 'taking_over' ? '正在收回…' : 'AI 控制中'}</span>
              <button type="button" className="ai-band-btn" disabled={device.control === 'taking_over'} onClick={takeOver}>手动接管</button>
            </div>}
            {!aiHolds && veil && <div className="veil"><p>{veil}</p></div>}
          </div>
        </div>
        <div className="keys" role="toolbar" aria-label="手机按键">
          <Key icon="back" label="返回" hint={`${mod}1`} disabled={!manual} onClick={() => press('BACK')} />
          <Key icon="home" label="主页" hint={`${mod}2`} disabled={!manual} onClick={() => press('HOME')} />
          <Key icon="recents" label="最近任务" hint={`${mod}3`} disabled={!manual} onClick={() => press('RECENTS')} />
        </div>
      </div>

      <aside className={`inspect${panel === 'ai' ? ' inspect-ai' : ''}`}>
        <div className="inspect-tabs">
          <div className="tabs tabs-pill tabs-seg tabs-fill" role="tablist" aria-label="设备操作" ref={tabsRef}>
            <button type="button" role="tab" aria-selected={panel === 'control'} className={panel === 'control' ? 'active' : ''} onClick={() => setPanel('control')}>
              <Icon name="hand" size={14} />操控</button>
            <button type="button" role="tab" aria-selected={panel === 'ai'} className={panel === 'ai' ? 'active' : ''} onClick={() => setPanel('ai')}>
              <Icon name="ai" size={14} />AI{aiHolds && <span className="dot dot-ai" />}</button>
          </div>
        </div>
        {panel === 'ai' ? <DeviceAgent key={device.id} deviceId={device.id} available={online && device.registered !== false && device.control !== 'group' && device.control !== 'busy' && device.control !== 'taking_over'}
          canSchedule={device.registered !== false}
          unavailableReason={!online ? statusText[device.status] : device.registered === false ? '请先登记设备' : device.control === 'group' ? '设备正在跟随主控同步' : device.control === 'busy' ? '设备正在执行任务' : '设备暂时不可用'} /> : <div className="inspect-pane" key="control">
        <section>
          <h2>输入文字</h2>
          <div className={`composer compact${manual ? '' : ' disabled'}`}>
            <AutoTextarea value={text} maxHeight={140} disabled={!manual} placeholder="发送到手机当前的输入框"
              onChange={event => setText(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && text) { event.preventDefault(); send(); } }} />
            <div className="composer-bar">
              <span className="hint">{device.platform !== 'ios' ? <>点画面可打字/滚轮滑动，剪贴板双向同步</> : <>也可以直接 <Kbd>{mod}V</Kbd> 粘贴</>}</span>
              <button type="submit" className="composer-send" disabled={!text || !manual || sending} onClick={send}
                aria-label="发送到手机" title={`发送 ${mod}Enter`}>{sending ? <span className="spinner" /> : <Icon name="send" size={14} />}</button>
            </div>
          </div>
        </section>

        <section>
          <h2>操作</h2>
          <div className="rows">
            <Row icon="launch" label="打开应用" disabled={!online} onClick={() => openLaunch([device.id])} />
            <Row icon="camera" label="截图保存到 Mac" disabled={!online} onClick={() => void startJob('screenshot', [device.id])} />
            <Row icon="image" label="发送图片" disabled={!online} onClick={() => void startJob('pictures', [device.id])} />
            <Row icon="apk" label="安装 APK" disabled={!online} onClick={() => void startJob('install', [device.id])} />
            <Row icon="volUp" label="音量 +" hint={`${mod}↑`} disabled={!manual} onClick={() => press('VOLUME_UP')} />
            <Row icon="volDown" label="音量 −" hint={`${mod}↓`} disabled={!manual} onClick={() => press('VOLUME_DOWN')} />
            <Row icon="refresh" label="刷新画面" disabled={!online} onClick={() => void run('resync', { deviceId: device.id })} />
          </div>
        </section>

        <DeviceData device={device} />

        <section>
          <h2>设备</h2>
          <dl className="facts">
            <dt>型号</dt><dd>{deviceSubtitle(device)}</dd>
            {device.connection && <><dt>连接</dt><dd>{connectionText[device.connection]}</dd></>}
            {device.address && <><dt>地址</dt><dd className="mono">{device.address}</dd></>}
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
  const { state, openAccount, openSims } = useApp();
  const { scan, scanning } = useScanDevice(device.id);
  const accounts = state.accounts.filter(account => account.deviceId === device.id);
  const missing = (device.installedPlatforms ?? []).filter(id => !accounts.some(account => account.platform === id));
  const sims = device.sims ?? [];
  const online = device.status === 'online';

  return <>
    <section>
      <div className="row between">
        <h2>账号</h2>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => openAccount(undefined, { deviceId: device.id })}>添加</Button>
      </div>
      {accounts.length ? <div className="rows">
        {accounts.map(account => <button key={account.id} type="button" className="row-btn acct-mini" onClick={() => openAccount(account.id)}
          title={[platformOf(account.platform, state.customPlatforms).name, account.name, account.note].filter(Boolean).join(' · ')}>
          <PlatformIcon platform={account.platform} size={20} />
          <span className="grow ellipsis">{account.handle}</span>
          {account.simSlot && <span className="hint">卡 {account.simSlot}</span>}
        </button>)}
      </div> : <p className="hint">还没有登记这台手机上登录的账号。</p>}
      {missing.length > 0 && <div className="acct-missing">
        <span className="hint">已安装、未登记</span>
        <span className="pf-strip">{missing.map(id => <button key={id} type="button" className="pf-btn" title={`登记${platformOf(id).name}账号`}
          onClick={() => openAccount(undefined, { platform: id, deviceId: device.id })}><PlatformIcon platform={id} size={20} /></button>)}</span>
      </div>}
    </section>

    <section>
      <div className="row between">
        <h2>SIM 卡</h2>
        <Button size="sm" variant="ghost" onClick={() => openSims(device.id)}>{sims.length ? '编辑' : '添加'}</Button>
      </div>
      {sims.length ? <div className="sim-facts">
        {sims.map(sim => <div key={sim.slot} className="row"><Icon name="sim" size={15} className="muted" />
          <span className="grow">{simText(sim)}</span>{sim.note && <span className="hint">{sim.note}</span>}</div>)}
      </div> : <p className="hint">未登记</p>}
      {device.platform === 'android' && <div className="row between">
        <Button size="sm" variant="secondary" icon="scan" loading={scanning} disabled={!online} onClick={() => void scan()}>从手机读取</Button>
        {device.scannedAt && <span className="hint">{timeAgo(device.scannedAt)}读取</span>}
      </div>}
    </section>
  </>;
}
