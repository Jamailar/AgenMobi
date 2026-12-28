import { createServer } from 'node:net';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ff, localInput, mediaError, worker } from './tools.mjs';

const loopback = '127.0.0.1';
const av = ['-map', '0:v:0', '-map', '0:a:0', '-c', 'copy'];
const hashArgs = [...av, '-f', 'framehash', 'pipe:1'];

// Each stream has its own time base. Compare packet payloads, not container headers.
export function packetMeter() {
  const tracks = [0, 1].map(() => ({ scale: 0, count: 0, last: null, maxGap: 0, backwards: 0, hash: createHash('sha256') }));
  return {
    line(line) {
      const tb = /^#tb ([01]): (\d+)\/(\d+)/.exec(line);
      if (tb) tracks[+tb[1]].scale = +tb[2] / +tb[3];
      if (!/^[01],/.test(line)) return;
      const [index, dts, , , , hash] = line.split(',', 6);
      const track = tracks[+index];
      const seconds = Number(dts) * track.scale;
      if (!track.scale || !Number.isFinite(seconds) || !hash) throw mediaError('timestamps');
      if (track.last !== null) {
        if (seconds <= track.last) track.backwards++;
        track.maxGap = Math.max(track.maxGap, seconds - track.last);
      }
      track.hash.update(hash.trim());
      track.last = seconds;
      track.count++;
    },
    seconds: () => Math.min(...tracks.map(t => t.last ?? 0)),
    summary: () => tracks.map(({ hash, ...t }) => ({ ...t, digest: hash.copy().digest('hex') })),
  };
}

export async function inspectPackets(tools, file, signal) {
  const meter = packetMeter();
  await worker(tools, 'ffmpeg', [...ff, '-xerror', ...localInput, '-i', file, ...hashArgs], {
    signal, onLine: meter.line,
  }).done;
  return meter.summary();
}

async function nextPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, loopback, resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

// A connection probe would consume FFmpeg's only RTMP session. Check the listener's
// process group instead. Do not send any content to a port that lost the bind race.
async function waitListener(port, receiver, signal) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const { stdout } = await promisify(execFile)('/usr/sbin/lsof',
      ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-Fgn'], { timeout: 1500 }).catch(() => ({}));
    if (stdout?.split('\n').includes('g' + receiver.pid) && stdout.includes('n' + loopback + ':' + port)) return;
    await sleep(70, null, { signal });
  }
  throw mediaError('listen');
}

export async function startChannel({ tools, file, duration, expected, target, preview, signal, ready, report, onThumbnail }) {
  const local = !target;
  const meter = packetMeter();
  const cancel = new AbortController();
  const combined = AbortSignal.any([signal, cancel.signal]);
  let rx, tx, timer, endTimer, failure, last = Date.now(), received = 0;
  const abort = reason => {
    failure ??= reason;
    cancel.abort(reason);
  };
  const state = { seconds: 0, received: 0, bytes: 0, fps: 0, frames: 0 };
  const progress = values => {
    if (values.seconds > state.seconds) last = Date.now();
    Object.assign(state, values);
    report({ ...state });
  };
  try {
    if (local) {
      const port = await nextPort();
      target = 'rtmp://' + loopback + ':' + port + '/live/rehearsal';
      const sample = preview ? [...av, '-t', '12', '-movflags', '+faststart', '-y', preview] : [];
      const thumbnail = onThumbnail ? ['-map', '0:v:0', '-an', '-vf', 'scale=108:192', '-fps_mode', 'vfr',
        '-c:v', 'mjpeg', '-threads', '1', '-q:v', '5', '-f', 'image2pipe', 'pipe:4'] : [];
      const decode = onThumbnail ? ['-skip_frame', 'nokey', '-threads', '1'] : [];
      rx = worker(tools, 'ffmpeg', [...ff, ...decode, '-listen', '1', '-timeout', '15', '-analyzeduration', '300000',
        '-probesize', '262144', '-i', target, ...hashArgs, ...sample, ...thumbnail], {
        onThumbnail,
        signal: combined,
        onLine(line) {
          meter.line(line);
          const current = meter.seconds();
          if (current > received) {
            received = current;
            state.received = current;
            state.firstPacketAt ??= Date.now();
          }
        },
      });
      rx.done.then(() => {
        if (received < duration - 0.25) abort(mediaError('incomplete'));
      }, () => abort(mediaError('receive')));
      await waitListener(port, rx, combined);
    }
    await ready(combined);
    combined.throwIfAborted();
    state.startedAt = last = Date.now();
    tx = worker(tools, 'ffmpeg', [...ff, '-re', ...localInput, '-i', file, ...av, '-flvflags',
      'no_duration_filesize', '-rw_timeout', '10000000', '-f', 'flv', target], {
      signal: combined, onProgress: progress,
    });
    timer = setInterval(() => {
      const idle = Date.now() - last;
      if (idle > 15000) abort(mediaError('stalled'));
      else if (idle > 5000) report({ ...state, stalled: true });
    }, 1000);
    await tx.done;
    if (state.seconds < duration - 0.25) throw mediaError('incomplete');
    if (rx) {
      endTimer = setTimeout(() => abort(mediaError('timeout')), 6000);
      await rx.done;
      combined.throwIfAborted();
      const tracks = meter.summary();
      if (tracks.some((t, i) => !t.count || t.backwards || t.maxGap > 0.08 ||
          (expected && (t.digest !== expected[i].digest || Math.abs(t.last - expected[i].last) > 0.08)))) {
        throw mediaError('incomplete');
      }
      return { ...state, tracks };
    }
    return state;
  } catch (error) {
    throw signal.reason ?? failure ?? error;
  } finally {
    clearInterval(timer);
    clearTimeout(endTimer);
    cancel.abort(mediaError('stopped'));
    await Promise.allSettled([rx?.done, tx?.done]);
  }
}
