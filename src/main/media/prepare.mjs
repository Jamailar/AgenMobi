import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ff, localInput, mediaError, probe, worker } from './tools.mjs';
import { inspectPackets } from './runner.mjs';

export async function fingerprint(file, signal) {
  const info = await stat(file);
  if (!info.isFile() || !info.size) throw mediaError('invalid');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

export function copyable({ video: v, audio: a, bitrate }) {
  return v.codec_name === 'h264' && v.width === 720 && v.height === 1280 &&
    v.pix_fmt === 'yuv420p' && v.avg_frame_rate === '30/1' && v.has_b_frames === 0 &&
    !v.side_data_list?.some(s => s.rotation) && ['1:1', undefined].includes(v.sample_aspect_ratio) &&
    a.codec_name === 'aac' && a.sample_rate === '48000' && a.channels === 2 &&
    Math.abs(+v.duration - +a.duration) < 0.08 && Math.abs(+v.start_time - +a.start_time) < 0.08 &&
    bitrate > 0 && bitrate < 4_000_000;
}

// Only generated names enter the filter graph. Treat imported subtitles as plain text.
export function normalizeSubtitles(raw) {
  if (raw.includes('\uFFFD') || raw.includes('\0')) throw mediaError('subtitle');
  if (raw.trimStart().startsWith('[')) {
    const stamp = ms => {
      if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 360000000) throw mediaError('subtitle');
      const fields = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
      return fields.map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
    };
    try {
      raw = JSON.parse(raw.trim()).map(({ startMs, endMs, text, translation = '' }, i) => {
        if (typeof text !== 'string' || typeof translation !== 'string') throw mediaError('subtitle');
        return [i + 1, stamp(startMs) + ' --> ' + stamp(endMs), text.trim(), translation.trim()].filter(Boolean).join('\n');
      }).join('\n\n');
    } catch { throw mediaError('subtitle'); }
  }
  const blocks = raw.replace(/^\uFEFF/, '').replace(/\r/g, '').trim().split(/\n[ \t]*\n/);
  let previous = -1;
  const seconds = stamp => {
    const [h, m, s, ms] = stamp.split(/[:,]/).map(Number);
    return h * 3600 + m * 60 + s + ms / 1000;
  };
  return blocks.map((block, i) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0])) lines.shift();
    const match = /^(\d{2}:[0-5]\d:[0-5]\d,\d{3})\s*-->\s*(\d{2}:[0-5]\d:[0-5]\d,\d{3})$/.exec(lines.shift()?.trim());
    const content = lines.join('\n').replace(/[{}\\]/g, '').replace(/<[^>]*>/g, '').trim();
    if (!match || seconds(match[1]) < previous || seconds(match[1]) >= seconds(match[2]) ||
        !content) throw mediaError('subtitle');
    previous = seconds(match[1]);
    return (i + 1) + '\n' + match[1] + ' --> ' + match[2] + '\n' +
      content;
  }).join('\n\n') + '\n';
}

async function render({ tools, files, info, signal, folder, output, progress }) {
  const args = [...ff, '-xerror', '-filter_complex_threads', '3'];
  const filters = [];
  for (const [i, clip] of files.entries()) {
    args.push(...localInput, '-threads', '2', '-i', clip.path);
    const frames = Math.max(1, Math.round((+info[i].video.duration || info[i].duration) * 30));
    const video = ['setpts=PTS-STARTPTS', 'fps=30', 'scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1',
      'pad=720:1280:(ow-iw)/2:(oh-ih)/2', 'format=yuv420p', 'setsar=1', 'trim=end_frame=' + frames];
    if (clip.subtitle) {
      if ((await stat(clip.subtitle)).size > 4 * 1024 * 1024) throw mediaError('subtitle');
      const srt = normalizeSubtitles(await readFile(clip.subtitle, 'utf8'));
      await writeFile(join(folder, i + '.srt'), srt, { mode: 0o600 });
      video.push("subtitles=" + i + ".srt:force_style='FontName=Helvetica,FontSize=10,Outline=1,MarginV=36,Alignment=2'");
    }
    filters.push('[' + i + ':v:0]' + video.join(',') + '[v' + i + ']');
    filters.push('[' + i + ':a:0]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=end_sample=' +
      frames * 1600 + ',asetpts=N/SR/TB[a' + i + ']');
  }
  const chain = files.map((_, i) => '[v' + i + '][a' + i + ']').join('');
  filters.push(chain + 'concat=n=' + files.length + ':v=1:a=1[v][a]');
  args.push('-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-r', '30',
    '-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-b:v', '2500k', '-bf', '0', '-g', '60',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k', '-movflags', '+faststart', output);
  await worker(tools, 'ffmpeg', args, { signal, cwd: folder, onProgress: progress }).done;
}

export async function prepare({ tools, files, cache, signal, progress, capabilities }) {
  const keys = [];
  const info = [];
  for (const clip of files) {
    signal.throwIfAborted();
    info.push(await probe(tools, clip.path, signal));
    if (clip.subtitle && (await stat(clip.subtitle)).size > 4 * 1024 * 1024) throw mediaError('subtitle');
    keys.push([await fingerprint(clip.path, signal), clip.subtitle ? await fingerprint(clip.subtitle, signal) : null]);
  }
  const duration = info.reduce((sum, entry) => sum + (+entry.video.duration || entry.duration), 0);
  const key = createHash('sha256').update(JSON.stringify(['720p30-v1-8.0.4', keys])).digest('hex');
  const destination = join(cache, key + '.mp4');
  async function validate(file) {
    const output = await probe(tools, file, signal);
    const expected = await inspectPackets(tools, file, signal);
    if (Math.abs(output.duration - duration) > 0.1 + files.length / 30 ||
        expected.some(track => !track.count || track.backwards || track.maxGap > 0.08 ||
          Math.abs(track.last - output.duration) > 0.15)) throw mediaError('timestamps');
    return { file, expected, duration: output.duration, key };
  }
  if (files.length === 1 && !files[0].subtitle && copyable(info[0])) {
    try { return { ...await validate(files[0].path), reused: true }; }
    catch (error) { if (error.code !== 'timestamps') throw error; }
  }
  if (files.some(f => f.subtitle) && !capabilities.subtitles) throw mediaError('subtitleTools');
  if (!capabilities.encode) throw mediaError('encoder');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (await stat(destination).catch(() => null)) {
    try { return { ...await validate(destination), reused: true }; }
    catch { signal.throwIfAborted(); }
  }
  const space = await statfs(cache);
  if (space.bavail * space.bsize < duration * 500000 + 512 * 1024 ** 2) throw mediaError('disk');
  const folder = await mkdtemp(join(cache, 'temp-'));
  const output = join(folder, 'output.mp4');
  try {
    await render({ tools, files, info, signal, folder, output, progress });
    const result = await validate(output);
    signal.throwIfAborted();
    await rename(output, destination);
    return { ...result, file: destination, reused: false };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
