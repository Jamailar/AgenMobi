import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMacBluetooth } from '../src/main/airplay-mac-bluetooth.mjs';

test('Mac Bluetooth directs input to a bound peer and drops queued input after its reconnect', async t => {
  const first = '11111111-1111-1111-1111-111111111111';
  const second = '22222222-2222-2222-2222-222222222222';
  const hosts = [first, second].map(uuid => ({ uuid, generation: 1,
    capabilities: { move_click: true, point: true } }));
  const commands = [];
  let release;
  let started;
  const writing = new Promise(resolve => { started = resolve; });
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let input = '';
    socket.on('data', chunk => {
      input += chunk;
      if (!input.includes('\n')) return;
      const command = JSON.parse(input);
      const reply = value => socket.end(JSON.stringify(value) + '\n');
      if (command.cmd === 'status') {
        reply({ ok: true, status: { advertising: true, published: true, hosts } });
      } else if (command.cmd === 'shutdown') reply({ ok: true });
      else {
        commands.push(command);
        release = () => reply({ ok: true, accepted: true });
        started();
      }
    });
  });
  const controller = createMacBluetooth({
    helperPath: fileURLToPath(import.meta.url),
    enabled: () => true, changed() {},
    launch: (_path, socketPath) => new Promise(resolve => server.listen(socketPath, resolve)),
  });
  t.after(async () => {
    await controller.close();
    await new Promise(resolve => server.close(resolve));
  });
  await controller.refresh();
  await controller.refresh();
  await assert.rejects(controller.send(`mac:${first}`, 'c', second, () => true), { code: 'PAIRING_REQUIRED' });
  const running = controller.send(`mac:${first}`, 'd', first, () => true);
  await writing;
  const stale = controller.send(`mac:${second}`, 'c', second, () => true);
  hosts[1].generation++;
  await controller.refresh();
  release();
  assert.equal((await running).token, first);
  await assert.rejects(stale, { code: 'PAIRING_REQUIRED' });
  assert.deepEqual(commands, [{ cmd: 'move', dx: 32, dy: 0, uuid: first, generation: 1 }]);
});
