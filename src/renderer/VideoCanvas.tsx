import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ScrcpyVideoCodecId } from '@yume-chan/scrcpy';
import { BitmapVideoFrameRenderer, WebCodecsVideoDecoder } from '@yume-chan/scrcpy-decoder-webcodecs';
import { HevcCanvasDecoder, isHevcPacket } from './hevc-decoder';
import { useLocale } from './i18n';

export interface VideoGeometry {
  width: number;
  height: number;
  rotation: number;
  revision: number;
}

interface PacketMessage {
  id?: number;
  packet: unknown;
  rotation: number | null;
  revision: number;
}

export interface PointerPosition extends VideoGeometry {
  x: number;
  y: number;
}

interface Props {
  port?: MessagePort;
  interactive?: boolean;
  onFocusInteract?: (point: { clientX: number; clientY: number }) => void;
  onPointer?: (phase: 'down' | 'move' | 'up' | 'cancel', point: PointerPosition) => void;
  onScroll?: (point: PointerPosition, dx: number, dy: number) => void | Promise<unknown>;
  onError?: (message: string) => void;
  label: string;
  placeholder?: string;
}

const SCROLL_INTERVAL_MS = 45;
const PIXELS_PER_NOTCH = 50;

export function VideoCanvas({ port, interactive = false, onFocusInteract, onPointer, onScroll, onError, label, placeholder }: Props) {
  const { t } = useLocale();
  const placeholderText = placeholder ?? t('detail.waitingScreen');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometryRef = useRef<VideoGeometry | undefined>(undefined);
  const pointerRef = useRef<number | undefined>(undefined);
  const lastMoveRef = useRef(0);
  const lastPointRef = useRef<PointerPosition | undefined>(undefined);
  const scrollRef = useRef({ dx: 0, dy: 0, at: 0, inFlight: false, timer: 0 as unknown as ReturnType<typeof setTimeout> | undefined });
  const [ready, setReady] = useState(false);

  // React registers wheel listeners as passive; a native listener lets us keep the page still.
  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  const pointForRef = useRef<typeof pointFor>(() => undefined);
  const scrollEnabled = interactive && Boolean(onScroll);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scrollEnabled) return;
    let disposed = false;
    const state = scrollRef.current;
    let last: { clientX: number; clientY: number } = { clientX: 0, clientY: 0 };
    const flush = () => {
      state.timer = undefined;
      if (disposed || state.inFlight) return;
      const point = pointForRef.current(last);
      const { dx, dy } = state;
      state.dx = 0; state.dy = 0; state.at = performance.now();
      if (!point || Math.hypot(dx, dy) < 0.05) return;
      const pending = onScrollRef.current?.(point, Math.max(-16, Math.min(16, dx)), Math.max(-16, Math.min(16, dy)));
      if (pending && typeof (pending as Promise<unknown>).finally === 'function') {
        state.inFlight = true;
        void Promise.resolve(pending).catch(() => {}).finally(() => {
          state.inFlight = false;
          if (!disposed && (state.dx || state.dy) && state.timer === undefined) {
            state.timer = setTimeout(flush, 15);
          }
        });
      }
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? PIXELS_PER_NOTCH / 3 : event.deltaMode === 2 ? PIXELS_PER_NOTCH * 10 : 1;
      state.dx += -event.deltaX * unit / PIXELS_PER_NOTCH;
      state.dy += -event.deltaY * unit / PIXELS_PER_NOTCH;
      last = event;
      if (!state.inFlight && state.timer === undefined) {
        state.timer = setTimeout(flush, Math.max(0, SCROLL_INTERVAL_MS - (performance.now() - state.at)));
      }
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      disposed = true;
      canvas.removeEventListener('wheel', onWheel);
      clearTimeout(state.timer);
      state.timer = undefined;
      state.dx = 0;
      state.dy = 0;
      state.inFlight = false;
    };
  }, [scrollEnabled]);

  useEffect(() => {
    if (!port || !canvasRef.current) {
      geometryRef.current = undefined;
      setReady(false);
      return;
    }
    let disposed = false;
    let previous = Promise.resolve();
    const canvas = canvasRef.current;
    // Android sends scrcpy H.264 packets; iPhones send HEVC access units with an hvcC description.
    type Sink = { write(packet: unknown): Promise<void>; width: number; height: number; framesRendered: number; dispose(): void };
    let decoder: Sink | undefined;
    function sinkFor(packet: unknown): Sink {
      if (decoder) return decoder;
      if (isHevcPacket(packet)) {
        decoder = new HevcCanvasDecoder(canvas);
      } else {
        const scrcpy = new WebCodecsVideoDecoder({ codec: ScrcpyVideoCodecId.H264, renderer: new BitmapVideoFrameRenderer(canvas) });
        const writer = scrcpy.writable.getWriter();
        decoder = {
          write: chunk => writer.write(chunk as never),
          get width() { return scrcpy.width; },
          get height() { return scrcpy.height; },
          get framesRendered() { return scrcpy.framesRendered; },
          dispose() { writer.releaseLock(); scrcpy.dispose(); },
        };
      }
      return decoder;
    }
    let animation = requestAnimationFrame(checkFirstFrame);
    function checkFirstFrame() {
      if (disposed) return;
      if (decoder?.framesRendered && geometryRef.current) setReady(true);
      else animation = requestAnimationFrame(checkFirstFrame);
    }
    port.onmessage = ({ data }: MessageEvent<PacketMessage>) => {
      previous = previous.then(async () => {
        try {
          if (disposed) return;
          const decoder = sinkFor(data.packet);
          await decoder.write(data.packet);
          if (decoder.width && decoder.height && data.rotation !== null) {
            geometryRef.current = {
              width: decoder.width,
              height: decoder.height,
              rotation: data.rotation,
              revision: data.revision,
            };
            if (decoder.framesRendered) setReady(true);
          }
        } catch (error) {
          geometryRef.current = undefined;
          setReady(false);
          onError?.(error instanceof Error ? error.message : String(error));
        } finally {
          if (data.id !== undefined) {
            try { port.postMessage({ ack: data.id }); } catch { /* The port was replaced. */ }
          }
        }
      });
    };
    port.start();
    port.postMessage({ ready: true });
    return () => {
      disposed = true;
      cancelAnimationFrame(animation);
      pointerRef.current = undefined;
      lastPointRef.current = undefined;
      geometryRef.current = undefined;
      port.onmessage = null;
      void previous.finally(() => decoder?.dispose());
    };
  }, [port, onError]);

  function pointFor(event: { clientX: number; clientY: number }): PointerPosition | undefined {
    const canvas = canvasRef.current;
    const geometry = geometryRef.current;
    if (!canvas || !geometry || !ready) return;
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / geometry.width, rect.height / geometry.height);
    if (!Number.isFinite(scale) || scale <= 0) return;
    const x = Math.floor((event.clientX - rect.left - (rect.width - geometry.width * scale) / 2) / scale);
    const y = Math.floor((event.clientY - rect.top - (rect.height - geometry.height * scale) / 2) / scale);
    if (x < 0 || y < 0 || x >= geometry.width || y >= geometry.height) return;
    return { ...geometry, x, y };
  }

  pointForRef.current = pointFor;

  function emit(phase: 'down' | 'move' | 'up' | 'cancel', event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!interactive || !onPointer) return;
    const point = pointFor(event);
    if (point) lastPointRef.current = point;
    if (point || phase === 'up' || phase === 'cancel') {
      const result = point ?? lastPointRef.current;
      if (result) onPointer(point ? phase : 'cancel', result);
    }
  }

  return <div className={`video-frame${ready ? ' video-ready' : ''}`}>
    <canvas
      ref={canvasRef}
      width={1}
      height={1}
      aria-label={label}
      onMouseDown={event => {
        if (!interactive || !onFocusInteract) return;
        event.preventDefault();
        onFocusInteract({ clientX: event.clientX, clientY: event.clientY });
      }}
      onPointerDown={event => {
        if (pointerRef.current !== undefined || !pointFor(event)) return;
        pointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        emit('down', event);
      }}
      onPointerMove={event => {
        if (pointerRef.current !== event.pointerId || event.timeStamp - lastMoveRef.current < 50) return;
        lastMoveRef.current = event.timeStamp;
        emit('move', event);
      }}
      onPointerUp={event => {
        if (pointerRef.current !== event.pointerId) return;
        emit('up', event);
        pointerRef.current = undefined;
        lastPointRef.current = undefined;
      }}
      onPointerCancel={event => {
        if (pointerRef.current !== event.pointerId) return;
        emit('cancel', event);
        pointerRef.current = undefined;
        lastPointRef.current = undefined;
      }}
    />
    {!ready && <span className="video-placeholder">{port && <span className="spinner" aria-hidden="true" />}{placeholderText}</span>}
  </div>;
}
