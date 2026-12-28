import { spawn, execFile } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

export const mediaError = code => Object.assign(new Error(code), { code });
export const mediaTools = contents => Object.fromEntries(['ffmpeg', 'ffprobe', 'media-guard']
  .map(name => [name, join(contents, 'Helpers', name)]));

export async function checkTools(tools) {
  const run = promisify(execFile);
  const options = { timeout: 10000 };
  const [filters, encoders, protocols] = await Promise.all([
    ...['-filters', '-encoders', '-protocols'].map(flag => run(tools.ffmpeg, ['-hide_banner', flag], options)),
    run(tools.ffprobe, ['-version'], options), run(tools['media-guard'], [tools.ffprobe, '-version'], options),
  ]);
  return {
    subtitles: /\bsubtitles\s+V->V/.test(filters.stdout),
    encode: encoders.stdout.includes('h264_videotoolbox') && /\saac\s/.test(encoders.stdout),
    rtmp: /^\s*rtmp\s*$/m.test(protocols.stdout),
  };
}

// The guard owns one worker. Closing stdin tears it down even when Electron is killed.
export function worker(tools, tool, args, { signal, cwd, onLine, onProgress, timeout, onErrorLine, onThumbnail } = {}) {
  signal?.throwIfAborted();
  const child = spawn(tools['media-guard'], [tools[tool], ...args], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe', onThumbnail ? 'pipe' : 'ignore'],
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: process.env.HOME },
  });
  child.stdin.on('error', () => {});
  let timer;
  let failure;
  const stop = () => child.stdin.end();
  const fail = error => { failure ??= error; stop(); };
  if (timeout) timer = setTimeout(() => fail(mediaError('timeout')), timeout);
  signal?.addEventListener('abort', stop, { once: true });
  function lines(stream, consume) {
    if (!consume) return stream.resume();
    createInterface({ input: stream }).on('line', line => {
      try { consume(line); } catch (error) { fail(error); }
    });
  }
  lines(child.stdout, onLine);
  lines(child.stderr, onErrorLine);
  // MJPEG frames are produced locally at thumbnail resolution. Never queue a video history.
  if (onThumbnail) {
    let jpeg = Buffer.alloc(0);
    const endMarker = Buffer.from([0xff, 0xd9]);
    child.stdio[4].on('data', chunk => {
      jpeg = Buffer.concat([jpeg, chunk]);
      for (let end; (end = jpeg.indexOf(endMarker)) >= 0;) {
        onThumbnail(jpeg.subarray(0, end + 2).toString('base64'));
        jpeg = jpeg.subarray(end + 2);
      }
      if (jpeg.length > 256 * 1024) jpeg = Buffer.alloc(0);
    });
  }
  const fields = {};
  lines(child.stdio[3], line => {
    const i = line.indexOf('=');
    if (i < 0) return;
    const key = line.slice(0, i);
    fields[key] = line.slice(i + 1);
    if (key === 'progress') onProgress?.({
      seconds: Math.max(0, Number(fields.out_time_us) / 1e6 || 0),
      bytes: Number(fields.total_size) || 0, fps: Number(fields.fps) || 0,
      frames: Number(fields.frame) || 0,
    });
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', () => fail(mediaError('tools')));
    // 'close' may wait indefinitely for inherited descriptors when the guard crashes.
    child.once('exit', (code, killed) => {
      if (killed) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
      }
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(signal.reason);
      else if (failure) reject(failure);
      else if (code !== 0) reject(mediaError(code === 126 ? 'tools' : 'worker'));
      else resolve();
    });
  });
  return { pid: child.pid, done, stop };
}

export const ff = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:3'];
// Both imported clips and generated programs are MOV-family files. Do not let a
// renamed playlist select a different demuxer or reach other files or the network.
export const localInput = ['-protocol_whitelist', 'file', '-f', 'mov'];
export async function probe(tools, file, signal) {
  let json = '';
  await worker(tools, 'ffprobe', ['-v', 'error', ...localInput, '-show_entries',
    'stream=index,codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,sample_rate,channels,duration,start_time,has_b_frames,sample_aspect_ratio:stream_side_data=rotation:format=duration,bit_rate', '-of', 'json', file],
  { signal, timeout: 30000, onLine(line) {
    if (json.length > 128000) throw mediaError('invalid');
    json += line;
  } }).done.catch(() => { signal?.throwIfAborted(); throw mediaError('invalid'); });
  const { streams, format } = JSON.parse(json);
  const video = streams.find(s => s.codec_type === 'video');
  const audio = streams.filter(s => s.codec_type === 'audio');
  const duration = Number(format?.duration);
  if (!video?.width || !video.height || !Number.isFinite(duration) || duration <= 0) throw mediaError('invalid');
  if (!audio.length) throw mediaError('noAudio');
  if (audio.length > 1) throw mediaError('multiAudio');
  return { video, audio: audio[0], duration, bitrate: Number(format.bit_rate) };
}
