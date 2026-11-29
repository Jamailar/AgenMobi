#!/usr/bin/env node
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const bridge = fileURLToPath(new URL('./mcp.mjs', import.meta.url));
const fullBridge = fileURLToPath(new URL('../src/mcp/index.mjs', import.meta.url));
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=';

async function clientFor(socketPath, entry = bridge) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...process.env, AGENMOBI_SOCKET: socketPath },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'agenmobi-smoke', version: '0.0.1' });
  await client.connect(transport);
  return { client, transport };
}

async function tool(client, name, args = {}) {
  return client.callTool({ name, arguments: args });
}

function metadata(result) {
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return JSON.parse(result.content.find(item => item.type === 'text').text);
}

function expectError(result, code) {
  assert.equal(result.isError, true, JSON.stringify(result));
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.code, code);
  assert.equal(typeof body.retryable, 'boolean', 'errors tell the agent whether to retry');
  assert.ok(body.hint, 'errors carry a next step');
}

async function runLive() {
  const socketPath = process.env.AGENMOBI_SOCKET;
  if (!socketPath) throw new Error('--live requires AGENMOBI_SOCKET');
  const { client, transport } = await clientFor(socketPath);
  try {
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map(t => t.name).sort(), ['get_screen', 'list_devices', 'tap', 'type_text']);
    const devices = metadata(await tool(client, 'list_devices'));
    console.log(JSON.stringify({ tools: tools.tools.map(t => t.name), devices }, null, 2));
    const deviceIndex = process.argv.indexOf('--device');
    if (deviceIndex !== -1) {
      const deviceId = process.argv[deviceIndex + 1];
      if (!deviceId) throw new Error('--device requires an ID');
      const screen = await tool(client, 'get_screen', { deviceId });
      if (screen.isError) throw new Error(screen.content[0].text);
      const info = metadata(screen);
      assert.equal(screen.content.find(item => item.type === 'image')?.mimeType, 'image/png');
      console.log(JSON.stringify({ screen: info }, null, 2));
    }
  } finally { await transport.close(); }
}

async function runFake() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'agenmobi-mcp-'));
  const socketPath = path.join(tmp, 'coordinator.sock');
  const sessions = new Set();
  const state = { owner: null, snapshot: null, serial: 0, revoked: false };
  const respond = (socket, id, result, code, message) => socket.write(JSON.stringify(code ? { id, error: { code, message } } : { id, result }) + '\n');
  const server = net.createServer(socket => {
    sessions.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('close', () => { sessions.delete(socket); if (state.owner === socket) state.owner = null; });
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const { id, method, params } = JSON.parse(line);
        if (method === 'list_devices') {
          respond(socket, id, [{ id: 'test-android', name: 'Smoke device', connection: 'online', aiAvailable: !state.revoked }]);
          continue;
        }
        if (params.deviceId !== 'test-android') {
          respond(socket, id, null, 'DEVICE_NOT_FOUND', 'Unknown device');
          continue;
        }
        if (state.revoked) {
          respond(socket, id, null, 'CONTROL_DENIED', 'Operator took control');
          continue;
        }
        if (state.owner && state.owner !== socket) {
          respond(socket, id, null, 'DEVICE_BUSY', 'Another MCP session owns this device');
          continue;
        }
        if (method === 'get_screen') {
          state.owner = socket;
          state.snapshot = `smoke-${++state.serial}`;
          respond(socket, id, { deviceId: params.deviceId, snapshotId: state.snapshot, width: 1, height: 1, rotation: 0, capturedAt: new Date().toISOString(), pngBase64 });
          continue;
        }
        if (method === 'tap' || method === 'type_text') {
          if (method === 'type_text' && params.text === '__disconnect__') {
            socket.destroy();
            continue;
          }
          if (params.snapshotId !== state.snapshot) {
            respond(socket, id, null, 'SNAPSHOT_STALE', 'Read the screen again');
            continue;
          }
          state.snapshot = null;
          respond(socket, id, { ok: true, deviceId: params.deviceId });
          continue;
        }
        respond(socket, id, null, 'UNKNOWN_METHOD', method);
      }
    });
  });
  const clients = [];
  try {
    await new Promise((resolve, reject) => server.listen(socketPath, error => error ? reject(error) : resolve()));
    const first = await clientFor(socketPath);
    clients.push(first);
    const second = await clientFor(socketPath);
    clients.push(second);
    const declared = await first.client.listTools();
    assert.deepEqual(declared.tools.map(t => t.name).sort(), ['get_screen', 'list_devices', 'tap', 'type_text']);
    assert.equal(metadata(await tool(first.client, 'list_devices')).length, 1);
    const screen = await tool(first.client, 'get_screen', { deviceId: 'test-android' });
    const firstSnapshot = metadata(screen).snapshotId;
    assert.equal(screen.content.find(item => item.type === 'image')?.data, pngBase64);
    expectError(await tool(second.client, 'get_screen', { deviceId: 'test-android' }), 'DEVICE_BUSY');
    const refreshed = metadata(await tool(first.client, 'get_screen', { deviceId: 'test-android' })).snapshotId;
    expectError(await tool(first.client, 'tap', { deviceId: 'test-android', snapshotId: firstSnapshot, x: 0, y: 0 }), 'SNAPSHOT_STALE');
    assert.equal(metadata(await tool(first.client, 'tap', { deviceId: 'test-android', snapshotId: refreshed, x: 0, y: 0 })).ok, true);
    const textSnapshot = metadata(await tool(first.client, 'get_screen', { deviceId: 'test-android' })).snapshotId;
    assert.equal(metadata(await tool(first.client, 'type_text', { deviceId: 'test-android', snapshotId: textSnapshot, text: '中文' })).ok, true);
    state.revoked = true;
    state.snapshot = null;
    expectError(await tool(first.client, 'get_screen', { deviceId: 'test-android' }), 'CONTROL_DENIED');
    expectError(await tool(first.client, 'tap', { deviceId: 'test-android', snapshotId: textSnapshot, x: 0, y: 0 }), 'CONTROL_DENIED');
    state.revoked = false;
    const disconnectSnapshot = metadata(await tool(first.client, 'get_screen', { deviceId: 'test-android' })).snapshotId;
    expectError(await tool(first.client, 'type_text', { deviceId: 'test-android', snapshotId: disconnectSnapshot, text: '__disconnect__' }), 'CONNECTION_LOST');
    const full = await clientFor(socketPath, fullBridge);
    clients.push(full);
    const { tools: fullTools } = await full.client.listTools();
    assert.deepEqual(fullTools.map(t => t.name).sort(), ['cancel_publish_task', 'get_job', 'get_publish_task',
      'get_screen', 'launch_app', 'list_accounts', 'list_apps', 'list_devices', 'long_press', 'press_key', 'retry_job',
      'send_images', 'submit_publish_task', 'swipe', 'tap', 'type_text']);
    assert.ok(full.client.getInstructions()?.includes('deviceId'), 'server instructions explain device addressing');
    const press = fullTools.find(t => t.name === 'press_key').inputSchema;
    assert.ok(!press.required.includes('snapshotId') && press.properties.key.enum.includes('DELETE'));
    const missing = await clientFor(path.join(tmp, 'missing.sock'));
    clients.push(missing);
    expectError(await tool(missing.client, 'list_devices'), 'APP_NOT_RUNNING');
    console.log('MCP smoke passed: handshake, full tool list, image, session lock, stale snapshot, text, takeover, disconnect, app absent.');
  } finally {
    await Promise.allSettled(clients.map(({ transport }) => transport.close()));
    for (const socket of sessions) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
}

try {
  if (process.argv.includes('--live')) await runLive();
  else await runFake();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
