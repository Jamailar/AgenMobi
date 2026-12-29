import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { withCodex } from './codex.mjs';

const usage = 'npm run mcp:send -- [--server agenmobi] (--list | --device ID [--stage] [--resume UPLOAD_ID] FILE... | --device ID --job JOB_ID)';
const fail = message => Object.assign(new Error(message), { safe: true });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function selectFiles(paths) {
  const files = [];
  if (paths.length < 1 || paths.length > 32) throw fail(usage);
  for (const name of paths) {
    const path = await realpath(name);
    const info = await stat(path);
    const ext = extname(path).toLowerCase();
    const video = ext === '.mp4' && paths.length === 1;
    if (!video && !/^\.(png|jpe?g|webp)$/.test(ext)) throw fail('Choose one MP4 or up to 32 JPEG, PNG or WebP images.');
    if (!info.isFile() || !info.size || info.size > (video ? 512 : 32) * 1024 ** 2) throw fail('Invalid file or size. Limit each image to 32 MiB and MP4 to 512 MiB.');
    // Keep local paths and original filenames off the remote host.
    files.push({ path, filename: 'media-' + String(files.length + 1).padStart(2, '0') + ext, bytes: info.size });
  }
  return files;
}

async function upload({ endpoint, call }, deviceId, { filename, path, bytes, sha256 }, resume) {
  const prepare = uploadId => call('prepare_media_upload', { deviceId, filename, bytes, sha256, ...(uploadId && { uploadId }) });
  let ticket = await prepare(resume);
  const uploadId = ticket?.uploadId;
  const part = ticket?.maxPartBytes ?? bytes;
  if (!uuid.test(uploadId) || (resume && resume !== uploadId) || ticket.bytes !== bytes ||
      !Number.isSafeInteger(part) || part < Math.min(bytes, 32768)) throw fail('Invalid upload metadata.');
  const ranged = bytes > part || Boolean(resume);
  let offset = ticket.offset ?? 0;
  let failures = 0;
  while (true) {
    if (ticket.uploadId !== uploadId || !Number.isSafeInteger(offset) || offset < 0 || offset > bytes ||
        (ticket.complete && (offset !== bytes || ticket.sha256 !== sha256))) throw fail('Upload receipt did not match the local file.');
    if (ticket.complete) return uploadId;
    const authorization = ticket.headers?.Authorization;
    if (ticket.method !== 'PUT' || ticket.url !== endpoint || offset === bytes ||
        typeof authorization !== 'string' || !/^Bearer am_up_[\w-]{43}$/.test(authorization)) {
      throw fail('Rejected an invalid or off-origin upload ticket.');
    }
    const end = Math.min(offset + part, bytes) - 1;
    const headers = { authorization, 'content-length': String(end - offset + 1), 'content-type': 'application/octet-stream' };
    if (ranged) headers['content-range'] = 'bytes ' + offset + '-' + end + '/' + bytes;
    const body = createReadStream(path, { start: offset, end });
    try {
      const reply = await fetch(endpoint, { method: 'PUT', body, headers, duplex: 'half', redirect: 'manual',
        signal: AbortSignal.timeout(180_000) });
      if (!reply.ok) {
        await reply.body?.cancel();
        if (reply.status === 408 || reply.status >= 500) throw new Error('Transient upload failure');
        throw fail('Upload failed (HTTP ' + reply.status + '). Check the grant, file and proxy upload limit.');
      }
      ticket = await reply.json();
      if (ticket.bytes !== end + 1) throw fail('Incorrect upload offset.');
      offset = ticket.bytes;
      failures = 0;
    } catch (error) {
      if (error.safe || !ranged) throw error;
      const resumeHint = fail('Transfer interrupted. Resume the same file with --resume ' + uploadId);
      if (++failures > 2) throw resumeHint;
      await wait(500 * failures);
      // The last reply may have been lost after the host persisted the part.
      // Reauthorize with the file digest and resume at the committed offset.
      ticket = await prepare(uploadId).catch(() => { throw resumeHint; });
      if (ticket.bytes !== bytes) throw fail('Incorrect upload length.');
      offset = ticket.offset;
    } finally { body.destroy(); }
  }
}

// Only read calls and HTTP sends with the exact same ordered upload IDs
// are safe to repeat on a lost response. Never repeat a stdio file import.
async function recoverableCall(mcp, tool, args) {
  try { return await mcp.call(tool, args); }
  catch (error) {
    if (!error.transport || (tool !== 'get_job' && !(mcp.endpoint && tool === 'send_media' && args.uploads))) throw error;
    await wait(500);
    return mcp.call(tool, args);
  }
}

export async function waitForJob(mcp, deviceId, jobId) {
  if (!uuid.test(jobId)) throw fail('Invalid job ID.');
  const until = Date.now() + 30 * 60_000;
  do {
    const result = await recoverableCall(mcp, 'get_job', { deviceId, jobId });
    if (result.deviceId !== deviceId || result.jobId !== jobId) throw fail('Mismatched job receipt.');
    if (!['queued', 'running'].includes(result.status)) return result;
    await wait(1000);
  } while (Date.now() < until);
  throw fail('Check the existing job with --job before trying again.');
}

export async function sendMedia(mcp, deviceId, paths, { stage = false, resume, onSubmitted = () => {} } = {}) {
  const { call, tools, endpoint } = mcp;
  if (!tools.send_media || !tools.get_job || (endpoint && !tools.prepare_media_upload)) {
    throw fail('Enable phone control and media transfer for this Agent, then reconnect to the updated server.');
  }
  if ((stage || resume) && !endpoint) throw fail('Staging and resuming require HTTP MCP.');
  if (resume && (!uuid.test(resume) || paths.length !== 1)) throw fail('Resume one file at a time with the original upload ID.');
  const device = (await call('list_devices')).devices.find(d => d.deviceId === deviceId);
  if (!device || device.platform !== 'android' || !device.capabilities.includes('send_media')) throw fail('Choose an authorized Android device from --list.');
  if (!stage && (device.status !== 'online' || !device.aiAvailable)) throw fail('Device busy or offline. Check --list or use --stage with the current controlling Agent.');
  const files = await selectFiles(paths);
  const uploads = [];
  for (const file of files) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file.path)) hash.update(chunk);
    file.sha256 = hash.digest('hex');
    if (endpoint) uploads.push(await upload(mcp, deviceId, file, resume));
  }
  if (stage) return { deviceId, uploads };
  const args = endpoint ? { deviceId, uploads } : { deviceId, files: files.map(f => f.path) };
  const { jobId } = await recoverableCall(mcp, 'send_media', args);
  try {
    onSubmitted({ deviceId, jobId, ...(endpoint && { uploads }) });
    const result = await waitForJob(mcp, deviceId, jobId);
    if (result.status === 'succeeded' && (result.items.length !== files.length || files.some((file, i) => {
      const item = result.items[i];
      return item.status !== 'succeeded' || !item.albumName || !item.mediaUri ||
        item.sha256 !== file.sha256 || item.bytes !== file.bytes;
    }))) throw fail('Device receipt did not match. Check the album before retrying.');
    return result;
  } finally { await call('release_device', { deviceId }).catch(() => {}); }
}

async function main() {
  const { values: flags, positionals: paths } = parseArgs({ allowPositionals: true, options: {
    server: { type: 'string', default: 'agenmobi' }, device: { type: 'string' }, job: { type: 'string' },
    list: { type: 'boolean' }, resume: { type: 'string' }, stage: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (flags.help) return console.log(usage);
  if (flags.list ? (flags.device || paths.length || flags.stage || flags.resume || flags.job) :
    !flags.device || (flags.job ? paths.length || flags.stage || flags.resume : !paths.length)) throw fail(usage);
  const result = await withCodex(flags.server, async mcp => {
    if (flags.list) return (await mcp.call('list_devices')).devices.map(({ deviceId, name, platform, status, aiAvailable, capabilities }) =>
      ({ deviceId, name, platform, status, aiAvailable, media: capabilities.includes('send_media') }));
    if (flags.job) return waitForJob(mcp, flags.device, flags.job);
    return sendMedia(mcp, flags.device, paths, { stage: flags.stage, resume: flags.resume, onSubmitted: ({ jobId }) => {
      if (uuid.test(jobId)) console.error('jobId ' + jobId);
    } });
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status && result.status !== 'succeeded') process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(error => {
    console.error(error.safe ? error.message : 'Could not send media. Check local paths, CLI options, network and certificate trust. ' + usage);
    process.exitCode = 1;
  });
}
