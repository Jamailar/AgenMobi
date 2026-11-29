import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useApp } from './app-context';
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

const controls: { command: Command; label: string }[] = [
  { command: 'w', label: '上' },
  { command: 'a', label: '左' },
  { command: 's', label: '下' },
  { command: 'd', label: '右' },
  { command: 'c', label: '点击' },
];

export function AirplayCard({ device, expanded = false, order = 0 }: { device: AirplayDevice; expanded?: boolean; order?: number }) {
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
        if (!closed) { setHasFrame(false); setFrameError('画面解码失败'); }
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
  const placeholder = device.status === 'error' ? '连接失败' : device.status === 'waiting' ? '等待 iPhone 投屏'
    : online ? '等待画面' : '尚未开始投屏';
  const statusText = device.status === 'error' ? '连接失败' : device.status === 'waiting' ? '等待投屏'
    : online && !device.fresh ? '画面静止' : canClick ? '在线' : online ? '画面在线' : '未连接';

  const setupNeeded = online && !(device.paired && device.verified && device.pointerReady);
  const open = () => void run('focus', { deviceId: device.id });

  return <article className={`card airplay-card${expanded ? ' airplay-expanded' : ''}${online ? '' : ' dim'}`} tabIndex={0} onKeyDown={onKeyDown}
    style={{ '--i': Math.min(order, 16) } as CSSProperties}
    aria-label={`${device.name} iPhone 卡片`}>
    <div className="card-screen">
      <div className={`video-frame${hasFrame && online ? ' video-ready' : ''}${canPoint ? ' pointer-ready' : ''}`}>
        <canvas ref={canvas} tabIndex={canPoint ? 0 : -1} aria-label={`${device.name} 画面`}
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel} />
        {(!hasFrame || !online) && <span className="video-placeholder">{frameError || placeholder}</span>}
      </div>
      {!expanded && !canPoint && <button type="button" className="card-open" onClick={open} aria-label={`打开 ${device.name}`} />}
    </div>
    {!expanded && <>
      <div className="card-foot">
        <div className="card-name">
          <strong>{device.name}</strong>
          <span className={`card-state ${online && !setupNeeded ? 'tone-live' : device.status === 'error' ? 'tone-danger' : 'tone-muted'}`}>
            iPhone · {setupNeeded ? '需设置控制' : statusText}</span>
        </div>
        <Menu items={[
          { label: '打开', icon: 'phone', onSelect: open },
          device.status === 'idle' || device.status === 'error'
            ? { label: '开始投屏', icon: 'wifi', onSelect: () => void run('startAirplay', { id: device.id }) }
            : { label: '停止投屏', icon: 'stop', onSelect: () => void run('stopAirplay', { id: device.id }) },
          { label: '重命名', icon: 'edit', onSelect: () => rename(device.id) },
          { label: '移除', icon: 'trash', danger: true, onSelect: () => forget(device.id) },
        ]} />
      </div>
      {device.status === 'waiting' && device.password ? <p className="card-hint">在 iPhone 屏幕镜像中选「{device.name}」，配对码 <strong className="mono">{device.password}</strong></p>
        : device.status === 'waiting' ? <p className="card-hint muted-hint">在 iPhone 屏幕镜像中选「{device.name}」</p>
        : device.error ? <p className="card-hint tone-danger" title={device.error}>{device.error}</p>
        : device.status === 'idle' ? <div className="card-action"><Button size="sm" variant="secondary" onClick={() => void run('startAirplay', { id: device.id })}>开始投屏</Button></div>
        : setupNeeded && <div className="card-action"><Button size="sm" variant="ghost" onClick={open}>设置控制</Button></div>}
    </>}
  </article>;
}

/** Mirroring, Bluetooth pointer setup and system buttons for one iPhone card, shown on its detail page. */
export function AirplayControls({ device }: { device: AirplayDevice }) {
  const { state, run } = useApp();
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
  const macProblem = macBluetooth?.state === 'permissionRequired' ? '需要蓝牙权限' : macBluetooth?.state === 'unavailable' ? 'Mac 蓝牙不可用' : '';
  const ready = online && device.paired && device.verified && device.pointerReady;
  const step = (action: Promise<unknown>) => { setActing(true); void action.finally(() => setActing(false)); };
  const send = (command: Command) => { if (command === 'c' ? canClick : canMove) void run('airplayMouse', { id: device.id, command }); };

  return <>
    <section>
      <div className="row between"><h2>投屏</h2>
        {device.status === 'idle' || device.status === 'error'
          ? <Button size="sm" variant="primary" onClick={() => void run('startAirplay', { id: device.id })}>开始投屏</Button>
          : <Button size="sm" variant="secondary" onClick={() => void run('stopAirplay', { id: device.id })}>停止投屏</Button>}
      </div>
      <p className="hint">{online ? '投屏中。' : device.status === 'waiting'
        ? <>在 iPhone「控制中心 → 屏幕镜像」中选「{device.name}」{device.password ? <>，输入配对码 <strong className="mono">{device.password}</strong></> : ''}。</>
        : 'iPhone 和 Mac 连同一个局域网，点「开始投屏」。'}</p>
      {device.error && <p className="hint tone-danger">{device.error}</p>}
    </section>

    <section>
      <div className="row between"><h2>蓝牙控制</h2>{ready && <span className="badge badge-live">已就绪</span>}</div>
      <div className="row">
        <select className="grow" aria-label="蓝牙控制端点" value={device.controllerId ?? ''} disabled={busy}
          onChange={event => void run('setAirplayController', { id: device.id, controllerId: event.target.value || null })}>
          <option value="">选择控制端点</option>
          {device.controllerId && !selectedController && <option value={device.controllerId}>已断开 · {device.controllerId}</option>}
          {controllers.map(controller => <option key={controller.id} value={controller.id} title={controller.id}
            disabled={Boolean(controller.cardId && controller.cardId !== device.id)}>
            {controller.label}{controller.cardId && controller.cardId !== device.id ? ' · 已分配' : ''}
          </option>)}
        </select>
        <Button size="sm" variant="ghost" icon="refresh" aria-label="刷新控制端点" title="刷新控制端点" onClick={() => void run('refreshAirplayControllers')} />
      </div>
      {macProblem && <p className="hint tone-danger">{macProblem}{macBluetooth?.detail ? ` · ${macBluetooth.detail}` : ''}</p>}
      {!device.controllerId && <p className="hint">在 iPhone「设置 → 辅助功能 → 触控 → 辅助触控」开启辅助触控，在「设备 → 蓝牙设备」中选择这台 Mac，然后在上面选择它。</p>}
      {device.controllerId && !device.paired && <p className="hint">等待 {selectedController?.label ?? '控制端点'} 与 iPhone 建立蓝牙连接…</p>}
      {canMove && !device.verified && <div className="airplay-verify">
        <p className="hint">点「试移指针」，确认指针只在这台 iPhone 上移动。</p>
        <div className="row"><Button size="sm" variant="secondary" onClick={() => send('d')}>试移指针</Button>
          {device.verificationReady && <Button size="sm" variant="primary" onClick={() => void run('confirmAirplayController', { id: device.id })}>指针在这台上移动</Button>}</div>
      </div>}
      {ready && <p className="hint">直接点击或拖动左侧画面即可操作。</p>}
    </section>

    {device.verified && <section>
      <h2>系统按键</h2>
      <div className="row">
        <Button size="sm" variant="secondary" icon="home" disabled={!canSystemAction} onClick={() => step(run('airplaySystemAction', { id: device.id, action: 'home' }))}>主页</Button>
        <Button size="sm" variant="secondary" icon="recents" disabled={!canSystemAction} onClick={() => step(run('airplaySystemAction', { id: device.id, action: 'appSwitcher' }))}>应用切换</Button>
      </div>
      {device.paired && !device.systemActionsReady && selectedController?.transport !== 'macBluetooth' && <p className="hint">升级 C3 固件后可使用主页和应用切换。</p>}
    </section>}

    {device.controllerId && <details className="airplay-debug">
      <summary>鼠标调试</summary>
      {device.systemActionsReady && <p className="hint">首次设置时，在 iPhone「辅助触控 → 设备」中选择 Mac 或 C3，再选「自定其他按钮」。分别点「主页」和「应用切换」，在手机上分配对应动作。</p>}
      <div className="airplay-controls">
        {controls.map(({ command, label }) => <Button key={command} size="sm" variant="ghost"
          disabled={command === 'c' ? !canClick : !canMove} onClick={() => send(command)}
          title={command === 'c' && canMove && device.verified && !device.fresh ? '移动指针以更新画面' : `${label} (${command})`}>{label}</Button>)}
      </div>
    </details>}
  </>;
}
