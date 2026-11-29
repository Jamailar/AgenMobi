// Decodes the iPhone screen stream (HEVC, hvcC-framed access units) with WebCodecs
// and paints each frame onto the device canvas.
import { t } from './i18n';

interface HevcConfiguration {
  type: 'configuration';
  codec: 'hevc';
  codecString: string;
  description: Uint8Array;
  width: number;
  height: number;
}

interface HevcData {
  type: 'data';
  codec: 'hevc';
  keyframe: boolean;
  data: Uint8Array;
}

type HevcPacket = HevcConfiguration | HevcData;

export function isHevcPacket(packet: unknown): packet is HevcPacket {
  return typeof packet === 'object' && packet !== null && (packet as { codec?: unknown }).codec === 'hevc';
}

const FRAME_US = 16_666;

export class HevcCanvasDecoder {
  width = 0;
  height = 0;
  framesRendered = 0;
  private decoder?: VideoDecoder;
  private config?: VideoDecoderConfig;
  private needsKey = true;
  private timestamp = 0;
  private pending?: VideoFrame;
  private scheduled = false;
  private disposed = false;
  private readonly context: CanvasRenderingContext2D | null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d', { alpha: false, desynchronized: true });
  }

  async write(packet: unknown): Promise<void> {
    if (this.disposed || !isHevcPacket(packet)) return;
    if (packet.type === 'configuration') {
      const config: VideoDecoderConfig = {
        codec: packet.codecString, description: packet.description, optimizeForLatency: true,
        codedWidth: packet.width, codedHeight: packet.height,
      };
      const support = await VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
      if (!support.supported) throw new Error(t('airplay.hevcUnsupported'));
      this.config = config;
      this.width = packet.width;
      this.height = packet.height;
      this.rebuild();
      return;
    }
    if (!this.decoder || this.decoder.state !== 'configured') this.rebuild();
    if (this.needsKey && !packet.keyframe) return;
    this.needsKey = false;
    try {
      this.decoder?.decode(new EncodedVideoChunk({ type: packet.keyframe ? 'key' : 'delta', timestamp: this.timestamp, data: packet.data }));
      this.timestamp += FRAME_US;
    } catch {
      this.needsKey = true;
    }
  }

  private rebuild() {
    if (!this.config) return;
    try { this.decoder?.close(); } catch { /* Already closed after an error. */ }
    this.needsKey = true;
    this.decoder = new VideoDecoder({
      output: frame => this.present(frame),
      error: () => { this.needsKey = true; },
    });
    this.decoder.configure(this.config);
  }

  private present(frame: VideoFrame) {
    if (this.disposed) {
      frame.close();
      return;
    }
    this.pending?.close();
    this.pending = frame;
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      const next = this.pending;
      this.pending = undefined;
      if (!next || this.disposed) {
        next?.close();
        return;
      }
      const width = next.displayWidth;
      const height = next.displayHeight;
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.context?.drawImage(next, 0, 0, width, height);
      next.close();
      this.framesRendered++;
    });
  }

  dispose() {
    this.disposed = true;
    this.pending?.close();
    this.pending = undefined;
    try { this.decoder?.close(); } catch { /* Already closed. */ }
  }
}
