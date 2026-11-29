import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useApp } from './app-context';
import { useLocale } from './i18n';
import { Button, Menu } from './ui';
import type { AirplayDevice } from './types';

type Command = 'w' | 'a' | 's' | 'd' | 'c';
type ScreenPoint = { x: number; y: number };
type Press = ScreenPoint & { pointerId: number; clientX: number; clientY: number; frameTimestamp: number };

function pointOnVideo(target: HTMLCanvasElement, clientX: number, clientY: number): ScreenPoint | null {
  const bounds = target.getBoundingClientRect();
  if (!bounds.width || !bounds.height || !target.width || !target.height) return null;
  const scale = Math.min(bounds.width / target.width, bounds.height / target.height);
  const width = target.width * scale;
  const height = target.height * scale;
  const left = bounds.left + (bounds.width - width) / 2;
  const top = bounds.top + (bounds.height - height) / 2;
  if (clientX < left || clientX > left + width || clientY < top || clientY > top + height) return null;
  return { x: Math.max(0, Math.min(1, (clientX - left) / width)), y: Math.max(0, Math.min(1, (clientY - top) / height)) };
}

export function AirplayCard({ device, expanded = false, order = 0 }: { device: AirplayDevice; expanded?: boolean; order?: number }) {
  const { t } = useLocale();
  const { state, ports, run, rename, forget } = useApp();
  const online = device.status === 'online';
  const port = ports[device.id]?.port;
  const canvas = useRef<HTMLCanvasElement>(null);
  const lastFrameTimestamp = useRef<number | null>(null);
  const press = useRef<Press | null>(null);
  const busyRef = useRef(false);
  const [pointerBusy, setPointerBusy] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [frameError, setFrameError] = useState('');
  const agentBusy = state.deviceAgent.runs.some(run => run.deviceId === device.id && (run.status === 'running' || run.confirmation));
  const busy = Boolean(device.pointerBusy) || pointerBusy || agentBusy;
  const canTransport = online && hasFrame && Boolean(device.controllerId) && device.paired && !busy;
  const canMove = canTransport;
  const canClick = canMove && device.verified && device.fresh;
  const canPoint = canMove && device.verified && device.pointerReady && lastFrameTimestamp.current !== null;

  useEffect(() => {
    setHasFrame(false);
    setFrameError('');
    lastFrameTimestamp.current = null;
    press.current = null;
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (target) {
      target.width = 1;
      target.height = 1;
    }
    if (!online || !port || !target || !context) return;

    let closed = false;
    port.onmessage = async ({ data }: MessageEvent<{ jpeg: Uint8Array | ArrayBuffer; timestamp: number }>) => {
      const { jpeg, timestamp } = data;
      if (!(jpeg instanceof Uint8Array) && !(jpeg instanceof ArrayBuffer)) return;
      let decoded = false;
      try {
        const bytes = jpeg instanceof ArrayBuffer ? jpeg : new Uint8Array(jpeg).buffer;
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        if (!closed) {
          if (target.width !== bitmap.width || target.height !== bitmap.height) {
            target.width = bitmap.width;
            target.height = bitmap.height;
          }
          context.drawImage(bitmap, 0, 0);
          lastFrameTimestamp.current = timestamp;
          setHasFrame(true);
          setFrameError('');
          decoded = true;
        }
        bitmap.close();
      } catch {
        if (!closed) { setHasFrame(false); setFrameError(t('airplay.decodeFailed')); }
      } finally {
        if (!closed) port.postMessage({ ack: timestamp, decoded });
      }
    };
    port.start();
    port.postMessage({ ready: true });
    return () => {
      closed = true;
      lastFrameTimestamp.current = null;
      press.current = null;
      port.onmessage = null;
      port.postMessage({ ready: false });
    };
  }, [online, port]);

  const send = (command: Command) => {
    if (command === 'c' ? canClick : canMove) void run('airplayMouse', { id: device.id, command });
  };
  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!canPoint || busyRef.current || event.button !== 0) return;
    const point = pointOnVideo(event.currentTarget, event.clientX, event.clientY);
    const frameTimestamp = lastFrameTimestamp.current;
    if (!point || frameTimestamp === null) return;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { ...point, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, frameTimestamp };
  };
  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = press.current;
    if (!start || start.pointerId !== event.pointerId) return;
    press.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!canPoint || busyRef.current) return;
    const end = pointOnVideo(event.currentTarget, event.clientX, event.clientY);
    const frameTimestamp = lastFrameTimestamp.current;
    if (!end || frameTimestamp === null) return;
    const moved = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 6;
    if (moved && !device.pointerDragReady) return;
    busyRef.current = true;
    setPointerBusy(true);
    const action = moved
      ? run('airplayDrag', { id: device.id, x: start.x, y: start.y, toX: end.x, toY: end.y, frameTimestamp: start.frameTimestamp })
      : run('airplayTap', { id: device.id, x: end.x, y: end.y, frameTimestamp });
    void action.finally(() => { busyRef.current = false; setPointerBusy(false); });
  };
  const onPointerCancel = (event: PointerEvent<HTMLCanvasElement>) => {
    if (press.current?.pointerId === event.pointerId) press.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!canMove || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if ((event.target as HTMLElement).closest('button, input, textarea, select')) return;
    const command = event.key.toLowerCase();
    if (command === 'w' || command === 'a' || command === 's' || command === 'd' || command === 'c') {
      event.preventDefault();
      send(command);
    }
  };
  const placeholder = device.status === 'error' ? t('airplay.connectFailed') : device.status === 'waiting' ? t('airplay.waitingMirror')
    : online ? t('airplay.waitingPlaceholder') : t('airplay.idlePlaceholder');
  const statusText = device.status === 'error' ? t('airplay.connectFailed') : device.status === 'waiting' ? t('airplay.waitingShort')
    : online && !device.fresh ? t('airplay.frameFrozen') : canClick ? t('status.online') : online ? t('airplay.screenOnline') : t('airplay.notConnected');

  const setupNeeded = online && !(device.paired && device.verified && device.pointerReady);
  const open = () => void run('focus', { deviceId: device.id });

  return <article className={`card airplay-card${expanded ? ' airplay-expanded' : ''}${online ? '' : ' dim'}`} tabIndex={0} onKeyDown={onKeyDown}
    style={{ '--i': Math.min(order, 16) } as CSSProperties}
    aria-label={t('airplay.cardAria', { name: device.name })}>
    <div className="card-screen">
      <div className={`video-frame${hasFrame && online ? ' video-ready' : ''}${canPoint ? ' pointer-ready' : ''}`}>
        <canvas ref={canvas} tabIndex={canPoint ? 0 : -1} aria-label={t('wall.screenAria', { name: device.name })}
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel} />
        {(!hasFrame || !online) && <span className="video-placeholder">{frameError || placeholder}</span>}
      </div>
      {!expanded && !canPoint && <button type="button" className="card-open" onClick={open} aria-label={t('airplay.openDeviceAria', { name: device.name })} />}
    </div>
    {!expanded && <>
      <div className="card-foot">
        <div className="card-name">
          <strong>{device.name}</strong>
          <span className={`card-state ${online && !setupNeeded ? 'tone-live' : device.status === 'error' ? 'tone-danger' : 'tone-muted'}`}>
            iPhone · {setupNeeded ? t('airplay.setupControlNeeded') : statusText}</span>
        </div>
        <Menu items={[
          { label: t('common.open'), icon: 'phone', onSelect: open },
          device.status === 'idle' || device.status === 'error'
            ? { label: t('airplay.startMirroring'), icon: 'wifi', onSelect: () => void run('startAirplay', { id: device.id }) }
            : { label: t('airplay.stopMirroring'), icon: 'stop', onSelect: () => void run('stopAirplay', { id: device.id }) },
          { label: t('app.renameTitle'), icon: 'edit', onSelect: () => rename(device.id) },
          { label: t('common.remove'), icon: 'trash', danger: true, onSelect: () => forget(device.id) },
        ]} />
      </div>
      {device.status === 'waiting' && device.password ? <p className="card-hint">{t('airplay.mirrorCodeHint', { name: device.name })}<strong className="mono">{device.password}</strong></p>
        : device.status === 'waiting' ? <p className="card-hint muted-hint">{t('airplay.mirrorSelectHint', { name: device.name })}</p>
        : device.error ? <p className="card-hint tone-danger" title={device.error}>{device.error}</p>
        : device.status === 'idle' ? <div className="card-action"><Button size="sm" variant="secondary" onClick={() => void run('startAirplay', { id: device.id })}>{t('airplay.startMirroring')}</Button></div>
        : setupNeeded && <div className="card-action"><Button size="sm" variant="ghost" onClick={open}>{t('airplay.setupControl')}</Button></div>}
    </>}
  </article>;
}

/** Mirroring, Bluetooth pointer setup and system buttons for one iPhone card, shown on its detail page. */
export function AirplayControls({ device }: { device: AirplayDevice }) {
  const { t } = useLocale();
  const { state, run } = useApp();
  const controls: { command: Command; label: string }[] = [
    { command: 'w', label: t('airplay.dirUp') },
    { command: 'a', label: t('airplay.dirLeft') },
    { command: 's', label: t('airplay.dirDown') },
    { command: 'd', label: t('airplay.dirRight') },
    { command: 'c', label: t('airplay.click') },
  ];
  const [acting, setActing] = useState(false);
  const online = device.status === 'online';
  const agentBusy = state.deviceAgent.runs.some(item => item.deviceId === device.id && (item.status === 'running' || item.confirmation));
  const busy = Boolean(device.pointerBusy) || acting || agentBusy;
  const canMove = online && Boolean(device.controllerId) && device.paired && !busy;
  const canClick = canMove && device.verified && device.fresh;
  const canSystemAction = canMove && device.verified && device.systemActionsReady;
  const controllers = state.airplayControllers ?? [];
  const selectedController = controllers.find(item => item.id === device.controllerId);
  const macBluetooth = state.airplayMacBluetooth;
  const macProblem = macBluetooth?.state === 'permissionRequired' ? t('airplay.btPermissionRequired') : macBluetooth?.state === 'unavailable' ? t('airplay.btUnavailable') : '';
  const ready = online && device.paired && device.verified && device.pointerReady;
  const step = (action: Promise<unknown>) => { setActing(true); void action.finally(() => setActing(false)); };
  const send = (command: Command) => { if (command === 'c' ? canClick : canMove) void run('airplayMouse', { id: device.id, command }); };

  return <>
    <section>
      <div className="row between"><h2>{t('airplay.mirrorSection')}</h2>
        {device.status === 'idle' || device.status === 'error'
          ? <Button size="sm" variant="primary" onClick={() => void run('startAirplay', { id: device.id })}>{t('airplay.startMirroring')}</Button>
          : <Button size="sm" variant="secondary" onClick={() => void run('stopAirplay', { id: device.id })}>{t('airplay.stopMirroring')}</Button>}
      </div>
      <p className="hint">{online ? t('airplay.mirroringActive') : device.status === 'waiting'
        ? <>{t('airplay.mirrorControlCenterHint', { name: device.name })}{device.password ? <>{t('airplay.mirrorEnterCode')}<strong className="mono">{device.password}</strong></> : ''}.</>
        : t('airplay.mirrorLanHint')}</p>
      {device.error && <p className="hint tone-danger">{device.error}</p>}
    </section>

    <section>
      <div className="row between"><h2>{t('airplay.btSection')}</h2>{ready && <span className="badge badge-live">{t('airplay.readyBadge')}</span>}</div>
      <div className="row">
        <select className="grow" aria-label={t('airplay.btEndpointAria')} value={device.controllerId ?? ''} disabled={busy}
          onChange={event => void run('setAirplayController', { id: device.id, controllerId: event.target.value || null })}>
          <option value="">{t('airplay.chooseEndpoint')}</option>
          {device.controllerId && !selectedController && <option value={device.controllerId}>{t('airplay.disconnectedEndpoint', { id: device.controllerId })}</option>}
          {controllers.map(controller => <option key={controller.id} value={controller.id} title={controller.id}
            disabled={Boolean(controller.cardId && controller.cardId !== device.id)}>
            {controller.label}{controller.cardId && controller.cardId !== device.id ? ` · ${t('airplay.assigned')}` : ''}
          </option>)}
        </select>
        <Button size="sm" variant="ghost" icon="refresh" aria-label={t('airplay.refreshEndpoints')} title={t('airplay.refreshEndpoints')} onClick={() => void run('refreshAirplayControllers')} />
      </div>
      {macProblem && <p className="hint tone-danger">{macProblem}{macBluetooth?.detail ? ` · ${macBluetooth.detail}` : ''}</p>}
      {!device.controllerId && <p className="hint">{t('airplay.assistiveGuide')}</p>}
      {device.controllerId && !device.paired && <p className="hint">{t('airplay.waitingPair', { label: selectedController?.label ?? t('airplay.controlEndpointFallback') })}</p>}
      {canMove && !device.verified && <div className="airplay-verify">
        <p className="hint">{t('airplay.testMoveHint')}</p>
        <div className="row"><Button size="sm" variant="secondary" onClick={() => send('d')}>{t('airplay.testMove')}</Button>
          {device.verificationReady && <Button size="sm" variant="primary" onClick={() => void run('confirmAirplayController', { id: device.id })}>{t('airplay.confirmMovesHere')}</Button>}</div>
      </div>}
      {ready && <p className="hint">{t('airplay.directControlReady')}</p>}
    </section>

    {device.verified && <section>
      <h2>{t('airplay.systemKeys')}</h2>
      <div className="row">
        <Button size="sm" variant="secondary" icon="home" disabled={!canSystemAction} onClick={() => step(run('airplaySystemAction', { id: device.id, action: 'home' }))}>{t('detail.keyHome')}</Button>
        <Button size="sm" variant="secondary" icon="recents" disabled={!canSystemAction} onClick={() => step(run('airplaySystemAction', { id: device.id, action: 'appSwitcher' }))}>{t('airplay.appSwitcher')}</Button>
      </div>
      {device.paired && !device.systemActionsReady && selectedController?.transport !== 'macBluetooth' && <p className="hint">{t('airplay.upgradeC3Hint')}</p>}
    </section>}

    {device.controllerId && <details className="airplay-debug">
      <summary>{t('airplay.mouseDebug')}</summary>
      {device.systemActionsReady && <p className="hint">{t('airplay.systemActionSetupHint')}</p>}
      <div className="airplay-controls">
        {controls.map(({ command, label }) => <Button key={command} size="sm" variant="ghost"
          disabled={command === 'c' ? !canClick : !canMove} onClick={() => send(command)}
          title={command === 'c' && canMove && device.verified && !device.fresh ? t('airplay.moveToRefreshTitle') : `${label} (${command})`}>{label}</Button>)}
      </div>
    </details>}
  </>;
}
