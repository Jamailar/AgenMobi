import { createHash, randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { createReadStream } from 'node:fs';
import { open, rename, stat, unlink } from 'node:fs/promises';
import { runAdb, shellAdb, captureScreen } from './adb.mjs';

const PICTURES_DIR = '/sdcard/Pictures/AgenMobi';
const VIDEOS_DIR = '/sdcard/Movies';
const IMAGE_MEDIA_URI = 'content://media/external/images/media';
const VIDEO_MEDIA_URI = 'content://media/external/video/media';
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PACKAGE = /^[a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)+$/;
// Android package names or iOS bundle identifiers, which may also contain hyphens.
const APP_ID = /^[A-Za-z0-9][\w-]*(?:\.[\w-]+)+$/;
const IOS_UNSUPPORTED = Object.freeze({
  pictures: 'iPhone 暂不支持批量传图到相册',
  videos: 'iPhone 暂不支持传视频到相册',
  install: 'iPhone 不能安装 APK',
});
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = new Set(['pictures', 'videos', 'install', 'launch', 'screenshot']);

function jobError(message, code = 'INVALID_ARGUMENT') {
  return Object.assign(new Error(message), { code });
}

function errorInfo(error, fallback = 'FAILED') {
  return { code: error?.code || fallback, message: String(error?.message || error).slice(0, 500) };
}

function safeName(path) {
  const name = basename(path);
  if (!name || name === '.' || name === '..' || name.length > 160 ||
      /[\x00-\x1f\x7f'"\\]/u.test(name) || !/^[\p{L}\p{N}_ .()\[\]-]+$/u.test(name)) {
    throw jobError(`Unsupported filename: ${name}`);
  }
  return name;
}

async function localFile(path, extension) {
  if (typeof path !== 'string' || !path) throw jobError('A local file path is required');
  const name = safeName(path);
  if (extension === 'image' && !IMAGE_EXTENSIONS.has(extname(name).toLowerCase())) {
    throw jobError(`Unsupported picture type: ${name}`);
  }
  if (extension === 'video' && extname(name).toLowerCase() !== '.mp4') throw jobError('An MP4 file is required');
  if (extension === 'apk' && extname(name).toLowerCase() !== '.apk') throw jobError('An APK file is required');
  const info = await stat(path);
  if (!info.isFile() || info.size < 1 || info.size > 2 * 1024 * 1024 * 1024) {
    throw jobError(`Invalid local file: ${name}`);
  }
  return { name, size: info.size };
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function targetStatus(target) {
  const items = target.items || [];
  if (!items.length) return target.status;
  if (items.some(item => item.status === 'running')) return 'running';
  if (items.some(item => item.status === 'queued')) return 'queued';
  if (items.some(item => item.status === 'unknown')) return 'unknown';
  if (items.some(item => item.status === 'failed')) return 'failed';
  if (items.some(item => item.status === 'cancelled')) return 'cancelled';
  return 'succeeded';
}

function jobStatus(job) {
  const values = job.targets.map(target => target.status);
  if (values.some(status => status === 'running')) return 'running';
  if (values.some(status => status === 'queued')) return 'queued';
  if (values.some(status => status === 'unknown')) return 'unknown';
  if (values.some(status => status === 'failed')) return 'failed';
  if (values.some(status => status === 'cancelled')) return 'cancelled';
  return 'succeeded';
}

function findJob(draft, jobId) {
  const job = draft.jobs?.find(entry => entry.id === jobId);
  if (!job) throw jobError(`Job ${jobId} was not found`, 'NOT_FOUND');
  return job;
}

/** Resolve a launcher component before issuing a single restricted start request. */
export async function launchApp({ adbPath, transportId, packageName, assertCurrent = () => {}, beforeLaunch } = {}) {
  if (!PACKAGE.test(packageName || '')) throw jobError('Invalid package name');
  let component;
  try {
    assertCurrent();
    const output = await shellAdb({ adbPath, transportId,
      args: ['cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN',
        '-c', 'android.intent.category.LAUNCHER', packageName] });
    component = output.split(/\r?\n/).map(line => line.trim()).find(line =>
      /^[a-zA-Z_][\w.]*\/(?:\.[a-zA-Z_][\w.$]*|[a-zA-Z_][\w.$]*)$/.test(line));
    if (!component || !component.startsWith(`${packageName}/`)) throw jobError('No launchable activity', 'NO_ACTIVITY');
  } catch (error) {
    error.retryable = true;
    throw error;
  }
  if (beforeLaunch) await beforeLaunch();
  assertCurrent();
  try {
    const output = await shellAdb({ adbPath, transportId,
      args: ['am', 'start', '-n', component, '-a', 'android.intent.action.MAIN',
        '-c', 'android.intent.category.LAUNCHER'] });
    if (/\b(Error|Exception)\b/i.test(output)) throw jobError(output.trim().slice(0, 200), 'RESULT_UNKNOWN');
    return { packageName, component, requested: true };
  } catch (error) {
    error.code = 'RESULT_UNKNOWN';
    error.retryable = false;
    throw error;
  }
}

export function createJobs({ store, adbPath, withDevice, onChange = () => {} }) {
  if (!store?.read || !store?.update || typeof withDevice !== 'function') {
    throw jobError('Job store and device gate are required');
  }
  const active = new Set();
  const deviceTails = new Map();
  let occupiedSlots = 0;
  const slotWaiters = [];
  async function acquireSlot() {
    if (occupiedSlots < 2) { occupiedSlots += 1; return; }
    await new Promise(resolve => slotWaiters.push(resolve));
  }
  function releaseSlot() {
    const next = slotWaiters.shift();
    if (next) next();
    else occupiedSlots -= 1;
  }

  async function change(fn) {
    await store.update(draft => {
      fn(draft);
      for (const job of draft.jobs || []) job.status = jobStatus(job);
    });
    try { onChange(store.read()); } catch { /* A view subscriber cannot roll back a saved job. */ }
  }

  function readJob(jobId) {
    return store.read().jobs?.find(job => job.id === jobId);
  }

  async function patchTarget(jobId, deviceId, fn) {
    await change(draft => {
      const target = findJob(draft, jobId).targets.find(entry => entry.deviceId === deviceId);
      if (!target) throw jobError('Target was not found', 'NOT_FOUND');
      fn(target);
      target.status = targetStatus(target);
    });
  }

  async function patchItem(jobId, deviceId, index, fn) {
    await patchTarget(jobId, deviceId, target => fn(target.items[index], target));
  }

  function pending(jobId, deviceId) {
    const target = readJob(jobId)?.targets.find(entry => entry.deviceId === deviceId);
    return target?.status === 'queued' || target?.items?.some(item => item.status === 'queued');
  }

  async function runMedia(job, deviceId, index, device) {
    const video = job.kind === 'videos';
    const transferKey = job.transferKey || job.id;
    // Typed publications use a dedicated album; ordinary image transfer keeps its existing destination.
    const albumName = `AgenMobi-${transferKey.replaceAll('-', '').slice(0, 12)}`;
    const isolated = Boolean(job.transferKey);
    const directory = video ? `${VIDEOS_DIR}/${albumName}` : isolated ? `${PICTURES_DIR}/${albumName}` : PICTURES_DIR;
    const mediaUri = video ? VIDEO_MEDIA_URI : IMAGE_MEDIA_URI;
    const item = readJob(job.id).targets.find(target => target.deviceId === deviceId).items[index];
    const source = job.files[index];
    const adb = { adbPath, transportId: device.transportId, signal: device.signal };
    if (item.phase !== 'index') {
      let sourceInfo;
      try {
        sourceInfo = await localFile(source, video ? 'video' : 'image');
        device.assertCurrent?.();
        await shellAdb({ ...adb, args: ['mkdir', '-p', directory] });
      } catch (error) {
        await patchItem(job.id, deviceId, index, current => {
          current.status = 'failed'; current.error = errorInfo(error); current.retryable = true;
        });
        return;
      }
      const stem = sourceInfo.name.slice(0, -extname(sourceInfo.name).length);
      const extension = extname(sourceInfo.name).toLowerCase();
      const suffix = video ? transferKey : isolated ? `${String(index + 1).padStart(2, '0')}-${transferKey}` : randomUUID();
      const leaf = video || isolated ? `agenmobi-${suffix}` : `${stem}-${suffix}`;
      const finalPath = `${directory}/${leaf}${extension}`;
      const temporaryPath = `${directory}/.${leaf}.tmp`;
      await patchItem(job.id, deviceId, index, current => {
        current.remotePath = finalPath; current.temporaryPath = temporaryPath; current.phase = 'transfer';
      });
      let writing = false;
      try {
        device.assertCurrent?.();
        const digest = isolated ? await sha256(source) : undefined;
        const phoneHash = async path => {
          device.assertCurrent?.();
          const output = await shellAdb({ ...adb, args: ['sha256sum', path], timeoutMs: 120_000 });
          return output.match(/^[0-9a-f]{64}(?=\s|$)/i)?.[0]?.toLowerCase();
        };
        device.assertCurrent?.();
        let alreadyTransferred = false;
        if (video || isolated) {
          const existingSize = await shellAdb({ ...adb, args: ['stat', '-c', '%s', finalPath] }).catch(() => '');
          if (Number(existingSize.trim()) === sourceInfo.size && sourceInfo.size > 0) {
            alreadyTransferred = await phoneHash(finalPath) === (digest ?? await sha256(source));
          }
        }
        if (!alreadyTransferred) {
          device.assertCurrent?.();
          writing = true;
          await runAdb(adbPath, ['-t', String(device.transportId), 'push', source, temporaryPath],
            { timeoutMs: Math.max(120_000, Math.ceil(sourceInfo.size / 1024 ** 2) * 1000), signal: device.signal });
          device.assertCurrent?.();
          const remoteSize = await shellAdb({ ...adb, args: ['stat', '-c', '%s', temporaryPath] });
          if (Number(remoteSize.trim()) !== sourceInfo.size) throw jobError('Transferred file size did not match', 'SIZE_MISMATCH');
          if (isolated && await phoneHash(temporaryPath) !== digest) {
            throw jobError('Transferred file hash did not match', 'HASH_MISMATCH');
          }
          device.assertCurrent?.();
          await shellAdb({ ...adb, args: ['mv', temporaryPath, finalPath] });
          writing = false;
        }
        await patchItem(job.id, deviceId, index, current => {
          current.phase = 'index'; delete current.temporaryPath;
          if (digest) { current.sha256 = digest; current.bytes = sourceInfo.size; }
        });
      } catch (error) {
        if (writing && isolated && !device.signal?.aborted) {
          try {
            device.assertCurrent?.();
            await shellAdb({ ...adb, args: ['rm', '-f', temporaryPath] });
          } catch { /* A disconnect or takeover also ends cleanup rights. */ }
        }
        await patchItem(job.id, deviceId, index, current => {
          current.status = video || isolated ? 'failed' : 'unknown';
          current.error = errorInfo(error, 'RESULT_UNKNOWN'); current.retryable = video || isolated;
        });
        return;
      }
    }
    const remotePath = readJob(job.id).targets.find(target => target.deviceId === deviceId).items[index].remotePath;
    let scanError;
    try {
      device.assertCurrent?.();
      await shellAdb({ ...adb, args: ['am', 'broadcast', '-a',
        'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${remotePath}`] });
    } catch (error) { scanError = errorInfo(error); }
    const filename = basename(remotePath);
    const where = `_display_name='${filename}'`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 500));
      try {
        device.assertCurrent?.();
        const query = projection => shellAdb({ ...adb,
          args: ['content', 'query', '--uri', mediaUri, '--projection', projection, '--where', where],
          timeoutMs: 10_000 });
        const output = video
          ? await query('_id:_display_name:duration').catch(() => query('_id:_display_name'))
          : await query('_id:_display_name');
        const row = output.split(/\r?\n/).find(line => line.includes(`_display_name=${filename}`));
        const id = row?.match(/(?:^|[,\s])_id=(\d+)(?:[,\s]|$)/)?.[1];
        if (id) {
          await patchItem(job.id, deviceId, index, current => {
            current.status = 'succeeded'; current.mediaUri = `${mediaUri}/${id}`;
            if (video || isolated) {
              current.filename = filename;
              current.albumName = albumName;
              current.fileId = id;
              const duration = row.match(/(?:^|[,\s])duration=(\d+)(?:[,\s]|$)/)?.[1];
              if (duration) current.durationMs = Number(duration);
            }
            current.retryable = false; delete current.error;
          });
          return;
        }
      } catch (error) {
        await patchItem(job.id, deviceId, index, current => {
          current.status = 'unknown'; current.error = errorInfo(error, 'RESULT_UNKNOWN'); current.retryable = false;
        });
        return;
      }
    }
    await patchItem(job.id, deviceId, index, current => {
      current.status = 'failed'; current.error = scanError || errorInfo(jobError(`MediaStore did not index the ${video ? 'video' : 'picture'}`, 'MEDIA_NOT_INDEXED'));
      current.retryable = true; current.phase = 'index';
    });
  }

  async function runInstall(job, deviceId, device) {
    const source = job.files[0];
    try { await localFile(source, 'apk'); }
    catch (error) {
      await patchTarget(job.id, deviceId, target => {
        target.status = 'failed'; target.error = errorInfo(error); target.retryable = true;
      });
      return;
    }
    try {
      device.assertCurrent?.();
      const output = await runAdb(adbPath, ['-t', String(device.transportId), 'install', '-r', source],
        { timeoutMs: 180_000 });
      if (!output.toString('utf8').includes('Success')) throw jobError('ADB did not confirm installation', 'RESULT_UNKNOWN');
      await patchTarget(job.id, deviceId, target => { target.status = 'succeeded'; target.retryable = false; delete target.error; });
    } catch (error) {
      await patchTarget(job.id, deviceId, target => {
        const rejected = /Failure \[INSTALL_(?:FAILED|PARSE_FAILED)_[A-Z_]+/.test(error.message);
        target.status = rejected ? 'failed' : 'unknown';
        target.error = errorInfo(error, rejected ? 'INSTALL_REJECTED' : 'RESULT_UNKNOWN');
        target.retryable = false;
      });
    }
  }

  async function runLaunch(job, deviceId, device) {
    try {
      const result = device.platform === 'ios'
        ? await device.ios.launchApp(job.packageName)
        : await launchApp({ adbPath, transportId: device.transportId, packageName: job.packageName, assertCurrent: device.assertCurrent });
      await patchTarget(job.id, deviceId, target => {
        target.status = 'succeeded'; target.result = result; target.retryable = false; delete target.error;
      });
    } catch (error) {
      await patchTarget(job.id, deviceId, target => {
        target.status = error.retryable ? 'failed' : 'unknown';
        target.error = errorInfo(error, 'RESULT_UNKNOWN'); target.retryable = !!error.retryable;
      });
    }
  }

  async function runScreenshot(job, deviceId, device) {
    let temporaryPath;
    let finalPath;
    try {
      device.assertCurrent?.();
      const { png } = device.platform === 'ios'
        ? await device.ios.screenshot()
        : await captureScreen({ transportId: device.transportId, adbPath });
      device.assertCurrent?.();
      if (!Buffer.isBuffer(png) || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw jobError('Invalid screenshot PNG');
      const filename = `agenmobi-${deviceId.replaceAll(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}-${randomUUID()}.png`;
      finalPath = join(job.directory, filename);
      temporaryPath = `${finalPath}.tmp`;
      const file = await open(temporaryPath, 'wx', 0o600);
      try { await file.writeFile(png); await file.sync(); }
      finally { await file.close(); }
      await rename(temporaryPath, finalPath);
      temporaryPath = undefined;
    } catch (error) {
      if (temporaryPath) await unlink(temporaryPath).catch(() => {});
      await patchTarget(job.id, deviceId, target => {
        target.status = 'failed'; target.error = errorInfo(error); target.retryable = true;
      });
      return;
    }
    await patchTarget(job.id, deviceId, target => {
      target.status = 'succeeded'; target.path = finalPath; target.retryable = false; delete target.error;
    });
  }

  async function executeTarget(jobId, deviceId, deviceGate) {
    if (!pending(jobId, deviceId)) return;
    let entered = false;
    try {
      const kind = readJob(jobId).kind;
      await deviceGate(deviceId, async device => {
        entered = true;
        if (!pending(jobId, deviceId)) return;
        if (device.platform === 'ios' && Object.hasOwn(IOS_UNSUPPORTED, kind)) {
          const error = { code: 'UNSUPPORTED', message: IOS_UNSUPPORTED[kind] };
          await patchTarget(jobId, deviceId, target => {
            for (const item of target.items || []) {
              if (item.status === 'queued') { item.status = 'failed'; item.error = error; item.retryable = false; }
            }
            if (!target.items) { target.status = 'failed'; target.error = error; target.retryable = false; }
          });
          return;
        }
        if (kind === 'pictures' || kind === 'videos') {
          const count = readJob(jobId).files.length;
          for (let index = 0; index < count; index += 1) {
            const item = readJob(jobId).targets.find(target => target.deviceId === deviceId).items[index];
            if (item.status !== 'queued') continue;
            device.assertCurrent?.();
            await patchItem(jobId, deviceId, index, current => {
              if (current.status === 'queued') { current.status = 'running'; delete current.error; }
            });
            if (readJob(jobId).targets.find(target => target.deviceId === deviceId).items[index].status !== 'running') continue;
            await runMedia(readJob(jobId), deviceId, index, device);
          }
        } else {
          await patchTarget(jobId, deviceId, target => {
            if (target.status === 'queued') { target.status = 'running'; delete target.error; }
          });
          if (readJob(jobId).targets.find(target => target.deviceId === deviceId).status !== 'running') return;
          const job = readJob(jobId);
          if (kind === 'install') await runInstall(job, deviceId, device);
          else if (kind === 'launch') await runLaunch(job, deviceId, device);
          else await runScreenshot(job, deviceId, device);
        }
      }, { readOnly: kind === 'screenshot' });
    } catch (error) {
      await patchTarget(jobId, deviceId, target => {
        const status = entered ? 'unknown' : 'failed';
        if (target.items) {
          for (const item of target.items) {
            if (item.status !== 'running' && item.status !== 'queued') continue;
            const running = item.status === 'running';
            item.status = running ? 'unknown' : 'failed';
            item.error = errorInfo(error, running ? 'RESULT_UNKNOWN' : 'FAILED');
            item.retryable = !running;
          }
        } else if (target.status === 'queued' || target.status === 'running') {
          target.status = status; target.error = errorInfo(error, entered ? 'RESULT_UNKNOWN' : 'FAILED');
          target.retryable = !entered;
        }
      });
    }
  }

  async function drain(jobId, deviceGate = withDevice) {
    if (active.has(jobId)) return;
    active.add(jobId);
    try {
      const ids = readJob(jobId)?.targets.filter(target => pending(jobId, target.deviceId)).map(target => target.deviceId) || [];
      await Promise.all(ids.map(deviceId => {
        const task = (deviceTails.get(deviceId) || Promise.resolve()).then(async () => {
          if (!pending(jobId, deviceId)) return;
          await acquireSlot();
          try { await executeTarget(jobId, deviceId, deviceGate); }
          finally { releaseSlot(); }
        }).catch(error => {
          console.error('Could not record job outcome:', error.code || error.name);
        }).finally(() => {
          if (deviceTails.get(deviceId) === task) deviceTails.delete(deviceId);
        });
        deviceTails.set(deviceId, task);
        return task;
      }));
    } finally { active.delete(jobId); }
  }

  async function init() {
    await change(draft => {
      draft.jobs ||= [];
      for (const job of draft.jobs) for (const target of job.targets) {
        if (target.items) for (const item of target.items) {
          if (item.status === 'running') {
            item.status = 'unknown'; item.retryable = false;
            item.error = errorInfo(jobError('Application stopped during operation', 'RESULT_UNKNOWN'));
          } else if (item.status === 'queued') {
            item.status = 'cancelled'; item.retryable = false;
          }
        }
        if (target.status === 'running') {
          target.status = 'unknown'; target.retryable = false;
          target.error = errorInfo(jobError('Application stopped during operation', 'RESULT_UNKNOWN'));
        } else if (target.status === 'queued' && !target.items) {
          target.status = 'cancelled'; target.retryable = false;
        }
        target.status = targetStatus(target);
      }
    });
  }

  async function run({ kind, deviceIds, files, directory, packageName, transferKey, grantId, mediaIds } = {}, deviceGate) {
    if (!KINDS.has(kind)) throw jobError('Unknown maintenance operation');
    if (!Array.isArray(deviceIds) || !deviceIds.length || deviceIds.some(id => typeof id !== 'string' || !id)) {
      throw jobError('Select at least one device');
    }
    const ids = [...new Set(deviceIds)];
    if (kind === 'pictures' && (!Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string'))) {
      throw jobError('Select at least one picture');
    }
    if (kind === 'videos' && (!Array.isArray(files) || files.length !== 1 || typeof files[0] !== 'string')) {
      throw jobError('Select one MP4 video');
    }
    if (transferKey != null && (!['videos', 'pictures'].includes(kind) || typeof transferKey !== 'string' || !UUID.test(transferKey))) {
      throw jobError('Invalid media transfer key');
    }
    if (kind === 'install' && (!Array.isArray(files) || files.length !== 1)) throw jobError('Select one APK');
    if (kind === 'screenshot' && (typeof directory !== 'string' || !directory)) throw jobError('Select a screenshot directory');
    if (kind === 'launch' && !APP_ID.test(packageName || '')) throw jobError('Invalid package name');
    const id = randomUUID();
    const job = { id, kind, createdAt: new Date().toISOString(), status: 'queued', targets: ids.map(deviceId => ({
      deviceId, status: 'queued', ...(['pictures', 'videos'].includes(kind) ? { items: files.map(file => ({ label: safeName(file), status: 'queued', phase: 'transfer' })) } : {}),
    })) };
    if (deviceGate) job.origin = 'mcp';
    if (deviceGate && grantId) {
      job.grantId = grantId;
      job.mediaIds = mediaIds;
    }
    if (kind === 'pictures' || kind === 'videos' || kind === 'install') job.files = [...files];
    if (transferKey) job.transferKey = transferKey.toLowerCase();
    if (kind === 'screenshot') job.directory = directory;
    if (kind === 'launch') job.packageName = packageName;
    await change(draft => { draft.jobs ||= []; draft.jobs.push(job); });
    void drain(id, deviceGate).catch(() => {});
    return id;
  }

  async function retry(jobId, deviceGate) {
    if (active.has(jobId)) throw jobError('Job is still active', 'DEVICE_BUSY');
    let count = 0;
    await change(draft => {
      const job = findJob(draft, jobId);
      for (const target of job.targets) {
        if (target.items) {
          for (const item of target.items) {
            if (item.status === 'failed' && item.retryable) {
              item.status = 'queued'; delete item.error; count += 1;
            }
          }
        } else if (target.status === 'failed' && target.retryable) {
          target.status = 'queued'; delete target.error; count += 1;
        }
        target.status = targetStatus(target);
      }
    });
    if (count) void drain(jobId, deviceGate).catch(() => {});
    return count;
  }

  async function cancel(jobId) {
    await change(draft => {
      const job = findJob(draft, jobId);
      for (const target of job.targets) {
        if (target.items) {
          for (const item of target.items) {
            if (item.status === 'queued') { item.status = 'cancelled'; item.retryable = false; }
          }
        } else if (target.status === 'queued') { target.status = 'cancelled'; target.retryable = false; }
        target.status = targetStatus(target);
      }
    });
  }

  function getMcpJob(jobId, deviceId, grantId) {
    const job = readJob(jobId);
    const target = job?.origin === 'mcp' && job.grantId === grantId && job.targets.find(entry => entry.deviceId === deviceId);
    if (!target) throw jobError('找不到本次授权在该设备上的媒体传输任务', 'NOT_FOUND');
    return {
      jobId, deviceId, status: target.status,
      items: target.items.map(item => ({
        label: item.label, status: item.status, phase: item.phase,
        retryable: item.retryable ?? false, errorCode: item.error?.code,
        ...(item.sha256 ? { bytes: item.bytes, sha256: item.sha256 } : {}),
        ...(item.filename ? { filename: item.filename, albumName: item.albumName, fileId: item.fileId, mediaUri: item.mediaUri,
          ...(item.durationMs != null ? { durationMs: item.durationMs } : {}) } : {}),
      })),
    };
  }

  // A lost HTTP response must not cause the same upload set to create a second album.
  function findTransfer(grantId, deviceId, mediaIds) {
    if (!grantId) return;
    const job = store.read().jobs?.find(j => j.origin === 'mcp' && j.grantId === grantId &&
      j.targets.length === 1 && j.targets[0].deviceId === deviceId &&
      j.mediaIds?.length === mediaIds.length && j.mediaIds.every((id, i) => id === mediaIds[i]));
    if (job) return { jobId: job.id, deviceId, kind: job.kind, count: mediaIds.length };
  }
  return { init, run, retry, cancel, getMcpJob, findTransfer };
}
