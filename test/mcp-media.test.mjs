import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mediaEndpoint } from '../scripts/mcp/codex.mjs';
import { sendMedia } from '../scripts/mcp/send-media.mjs';
import { tools } from '../src/shared/contracts.mjs';

test('local paths use explicit absolute names, and remote uploads stay on the configured origin', () => {
  const valid = path => tools.send_media.params.safeParse({ deviceId: 'a', files: [path] }).success;
  assert.ok(valid('C:\\clips\\video.mp4') && valid('D:/pics/f.png') && valid('/mnt/pics/t.png'));
  for (const name of ['~/test.mp4', 'D:relative.png', '\\\\host\\share\\f.png', 'file:///test.png', '/t\0.png']) assert.ok(!valid(name));
  const remote = url => mediaEndpoint({ type: 'streamable_http', url });
  assert.equal(remote('https://example.com:8443/mcp'), 'https://example.com:8443/mcp/media');
  assert.equal(remote('http://127.0.0.1:11011/mcp'), 'http://127.0.0.1:11011/mcp/media');
  assert.equal(mediaEndpoint({ type: 'stdio' }), null);
  for (const url of ['http://example.com/mcp', 'https://u:p@example.com/mcp', 'https://example.com/else', 'file:///mcp']) {
    assert.throws(() => remote(url));
  }
});

test('Codex helper streams original bytes with a single-use ticket, validates receipts and releases its own lease', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenmobi-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'private-name.mp4');
  const data = Buffer.alloc(1024 * 1024, 76);
  await writeFile(path, data);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const bytes = data.length, uploadId = randomUUID(), jobId = randomUUID(), deviceId = 'a';
  const authorization = 'Bearer am_up_' + 'a'.repeat(43);
  let requests = 0, redirect = false, corrupt = false;
  const server = createServer(async (req, res) => {
    requests++;
    assert.equal(req.url, '/mcp/media');
    assert.equal(req.method, 'PUT');
    assert.equal(req.headers.authorization, authorization);
    assert.equal(req.headers['content-length'], String(bytes));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), data);
    if (redirect) return res.writeHead(307, { location: '/other' }).end();
    res.end(JSON.stringify({ uploadId, bytes, sha256, complete: true }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/mcp/media';
  const calls = [];
  let target = endpoint;
  const mcp = { endpoint, tools: { send_media: {}, prepare_media_upload: {}, get_job: {} },
    async call(name, args) {
      calls.push(name);
      if (name === 'list_devices') return { devices: [{ deviceId, platform: 'android', status: 'online', aiAvailable: true, capabilities: ['send_media'] }] };
      if (name === 'prepare_media_upload') {
        assert.deepEqual(args, { filename: 'media-01.mp4', bytes, sha256, deviceId });
        return { url: target, method: 'PUT', headers: { Authorization: authorization }, uploadId, bytes };
      }
      if (name === 'send_media') {
        assert.deepEqual(args, { deviceId, uploads: [uploadId] });
        return { jobId };
      }
      if (name === 'get_job') return { deviceId, jobId, status: 'succeeded', items: [{ status: 'succeeded',
        bytes, sha256: corrupt ? '0'.repeat(64) : sha256, albumName: 'AgenMobi-test', mediaUri: 'content://media/external/video/media/1' }] };
      assert.equal(name, 'release_device');
      assert.deepEqual(args, { deviceId });
    } };
  target = 'https://other.example.com/mcp/media';
  await assert.rejects(sendMedia(mcp, deviceId, [path]), /off-origin/);
  assert.equal(requests, 0);
  target = endpoint;
  redirect = true;
  await assert.rejects(sendMedia(mcp, deviceId, [path]));
  assert.equal(requests, 1);
  redirect = false;
  assert.deepEqual(await sendMedia(mcp, deviceId, [path], { stage: true }), { deviceId, uploads: [uploadId] });
  assert.ok(!calls.includes('send_media') && !calls.includes('release_device'));
  const result = await sendMedia(mcp, deviceId, [path]);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls.slice(-3), ['send_media', 'get_job', 'release_device']);
  const attempts = [];
  const lost = { ...mcp, call(name, args) {
    if (name === 'send_media') {
      attempts.push(args);
      if (attempts.length === 1) throw Object.assign(new Error('no reply'), { transport: true });
    }
    return mcp.call(name, args);
  } };
  assert.equal((await sendMedia(lost, deviceId, [path])).jobId, jobId);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  attempts.length = 0;
  await assert.rejects(sendMedia({ ...lost, endpoint: null }, deviceId, [path]), /no reply/);
  assert.equal(attempts.length, 1);
  corrupt = true;
  await assert.rejects(sendMedia(mcp, deviceId, [path]), /receipt did not match/);
  assert.deepEqual(calls.slice(-3), ['send_media', 'get_job', 'release_device']);
});
