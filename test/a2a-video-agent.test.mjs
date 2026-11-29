import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createPushListener, createTranscript, mergeStreamEvent, notificationKey, parseDecision, releasePushOnStop, sanitize, verifyTaskEvidence, verifyTranscript } from '../scripts/a2a-video-agent.mjs';

test('external agent rejects fabricated attachments and mixed file dispatch', () => {
  assert.throws(() => parseDecision(JSON.stringify({ action: 'send', text: 'prepare', attachmentIds: ['invented'] }), ['real']));
  assert.throws(() => parseDecision(JSON.stringify({ action: 'send', text: 'prepare', attachmentIds: ['real'], data: { files: ['/tmp/video.mp4'] } }), ['real']));
  assert.equal(parseDecision(JSON.stringify({ action: 'stop', text: 'Need account identity' })).action, 'stop');
});

test('transcript removes credentials and file bytes and detects altered records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-audit-test-'));
  try {
    const path = join(directory, 'run.jsonl');
    const audit = await createTranscript(path, ['private-api-key']);
    await audit.write('model.response', { text: 'private-api-key', credentials: 'callback-token', raw: Buffer.from('video').toString('base64') });
    await audit.write('run.finished', { outcome: 'completed' });
    await audit.close();
    const text = await readFile(path, 'utf8');
    assert.equal(text.includes('private-api-key'), false);
    assert.equal(text.includes('callback-token'), false);
    assert.equal(text.includes(Buffer.from('video').toString('base64')), false);
    assert.equal(verifyTranscript(text).finished, true);
    assert.throws(() => verifyTranscript(text.replace('completed', 'failed')));
    await assert.rejects(createTranscript(path));
    assert.deepEqual(sanitize({ authorization: 'Bearer secret' }), { authorization: '[REDACTED]' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('external push listener authenticates actual HTTP notifications before queueing', async () => {
  const events = [];
  const listener = await createPushListener({ token: 'test-callback-key', signal: AbortSignal.timeout(5000), write: async (...event) => events.push(event) });
  try {
    const task = { id: 'task-1', contextId: 'context-1', status: { state: 'TASK_STATE_INPUT_REQUIRED' } };
    const forbidden = await fetch(listener.url, { method: 'POST', body: JSON.stringify({ task }) });
    assert.equal(forbidden.status, 401);
    assert.equal(events.length, 0);
    const accepted = await fetch(listener.url, { method: 'POST', headers: { Authorization: 'Bearer test-callback-key', 'Content-Type': 'application/a2a+json' }, body: JSON.stringify({ task }) });
    assert.equal(accepted.status, 204);
    assert.deepEqual(await listener.next(), task);
    assert.equal(events[0][0], 'a2a.push-received');
    assert.equal(events[0][1].authenticated, true);
  } finally { await listener.close(); }
});

test('redelivered interaction revision is recognized even if timestamp changes', () => {
  const task = { id: 'task', status: { state: 'TASK_STATE_INPUT_REQUIRED', timestamp: 'first', message: { parts: [{ data: { confirmation: { id: 'card', revision: 2 } } }] } } };
  const duplicate = structuredClone(task);
  duplicate.status.timestamp = 'second';
  assert.equal(notificationKey(task), notificationKey(duplicate));
  duplicate.status.message.parts[0].data.confirmation.revision++;
  assert.notEqual(notificationKey(task), notificationKey(duplicate));
});

test('SSE reconstruction preserves artifact chunks and context', () => {
  let task = mergeStreamEvent(undefined, { task: { id: 'a', contextId: 'c', artifacts: [] } });
  task = mergeStreamEvent(task, { artifactUpdate: { taskId: 'a', contextId: 'c', artifact: { artifactId: 'result', parts: [{ text: 'one' }] } } });
  task = mergeStreamEvent(task, { artifactUpdate: { taskId: 'a', contextId: 'c', append: true, artifact: { artifactId: 'result', parts: [{ text: 'two' }] } } });
  task = mergeStreamEvent(task, { statusUpdate: { taskId: 'a', contextId: 'c', status: { state: 'TASK_STATE_COMPLETED' } } });
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED');
  assert.deepEqual(task.artifacts[0].parts, [{ text: 'one' }, { text: 'two' }]);
});

test('standard PNG evidence is fetched with authentication and hash verified without returning bytes', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+afoQAAAAASUVORK5CYII=', 'base64');
  const sha256 = createHash('sha256').update(png).digest('hex');
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    assert.equal(request.headers.authorization, 'Bearer evidence-test');
    assert.equal(request.url, '/a2a/tasks/task-1/evidence.png');
    response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length }).end(png);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const task = { id: 'task-1', artifacts: [
    { artifactId: 'result', parts: [{ data: { evidence: { sha256 } } }] },
    { artifactId: 'screenshot', parts: [{ mediaType: 'image/png', url: `${baseUrl}/a2a/tasks/task-1/evidence.png` }] },
  ] };
  const fetcher = (url, init) => {
    assert.equal(init.redirect, 'error');
    return fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer evidence-test' } });
  };
  try {
    const evidence = await verifyTaskEvidence(task, { baseUrl, fetcher });
    assert.equal(evidence.verified, true);
    assert.equal(evidence.sha256, sha256);
    assert.equal(evidence.bytes, png.length);
    assert.equal(JSON.stringify(evidence).includes(png.toString('base64')), false);
    task.artifacts[0].parts[0].data.evidence.sha256 = '0'.repeat(64);
    await assert.rejects(verifyTaskEvidence(task, { baseUrl, fetcher }), /SHA-256 不一致/);
    task.artifacts[1].parts[0].url = 'http://127.0.0.1:1/a2a/tasks/task-1/evidence.png';
    await assert.rejects(verifyTaskEvidence(task, { baseUrl, fetcher }), /本机同源/);
    assert.equal(requests, 2);
  } finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); }
});

test('evidence retrieval bounds unknown-length streams and supports old tasks', async () => {
  assert.deepEqual(await verifyTaskEvidence({ artifacts: [] }, { baseUrl: 'http://127.0.0.1:47380', fetcher: () => { throw new Error('must not fetch'); } }),
    { verified: false, reason: 'no-standard-png-artifact' });
  const task = { id: 'task-1', artifacts: [{ parts: [
    { data: { evidence: { sha256: '0'.repeat(64) } } },
    { mediaType: 'image/png', url: 'http://127.0.0.1:47380/a2a/tasks/task-1/evidence.png' },
  ] }] };
  await assert.rejects(verifyTaskEvidence(task, { baseUrl: 'http://127.0.0.1:47380',
    fetcher: async () => new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'image/png' } }),
  }), /超过 8 MiB/);
  await assert.rejects(verifyTaskEvidence(task, { baseUrl: 'http://127.0.0.1:47380',
    fetcher: async () => new Response('not png', { headers: { 'Content-Type': 'image/png' } }),
  }), /PNG 文件签名/);
});

test('intentional agent stop deletes only its known subscription and preserves tasks and other subscribers', async () => {
  const task = { id: 'task-1', status: 'input-required', confirmation: { id: 'card-1', revision: 1 } };
  const originalTask = structuredClone(task);
  const subscriptions = new Map([['own-id', 'task-1'], ['other-id', 'task-1']]);
  const calls = [];
  const audit = [];
  const signal = AbortSignal.timeout(5000);
  const client = { async deleteTaskPushNotificationConfig(request, options) {
    calls.push(request);
    assert.equal(options.signal, signal);
    assert.equal(subscriptions.get(request.id), request.taskId);
    subscriptions.delete(request.id);
  } };
  const args = { subscription: { taskId: 'task-1', id: 'own-id' }, client, signal, write: async (...record) => audit.push(record) };
  for (const action of ['send', 'error', 'disconnect']) assert.equal(await releasePushOnStop({ ...args, action }), false);
  assert.equal(await releasePushOnStop({ ...args, action: 'stop', subscription: undefined }), false);
  assert.equal(calls.length, 0);
  assert.equal(await releasePushOnStop({ ...args, action: 'stop' }), true);
  assert.deepEqual(calls, [{ taskId: 'task-1', id: 'own-id' }]);
  assert.equal(subscriptions.has('other-id'), true);
  assert.deepEqual(task, originalTask);
  assert.deepEqual(audit.map(record => record[0]), ['a2a.push-config-delete-requested', 'a2a.push-config-deleted']);
});

test('failed own-subscription deletion is not logged as successful or broadened to other subscriptions', async () => {
  const audit = [];
  const client = { async deleteTaskPushNotificationConfig(request) {
    assert.deepEqual(request, { taskId: 'task-1', id: 'own-id' });
    throw new Error('transport disconnected');
  } };
  await assert.rejects(releasePushOnStop({ action: 'stop', subscription: { taskId: 'task-1', id: 'own-id' }, client,
    signal: AbortSignal.timeout(5000), write: async (...record) => audit.push(record),
  }), /transport disconnected/);
  assert.deepEqual(audit.map(record => record[0]), ['a2a.push-config-delete-requested']);
});
