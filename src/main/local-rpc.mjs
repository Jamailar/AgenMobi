import net from 'node:net';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_REQUEST_LENGTH = 256 * 1024;

export async function startLocalRpc({ rendezvous, request, onDisconnect }) {
  const windows = process.platform === 'win32';
  const directory = windows ? null : await mkdtemp(join(tmpdir(), 'agenmobi-'));
  const socketPath = windows ? '\\\\.\\pipe\\agenmobi-' + randomUUID() : join(directory, 'mcp.sock');
  const ticket = windows ? randomBytes(32).toString('base64url') : undefined;
  const staging = rendezvous + '.tmp';
  const clients = new Set();
  const server = net.createServer(client => {
    if (clients.size >= 12) { client.destroy(); return; }
    clients.add(client);
    client.setEncoding('utf8');
    let buffer = '';
    let pending = 0;
    let authenticated = !ticket;
    if (!authenticated) client.setTimeout(5000, () => client.destroy());
    client.on('error', () => {});
    client.on('close', () => {
      clients.delete(client);
      onDisconnect(client);
    });
    client.on('data', chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\n')) !== -1;) {
        if (end > MAX_REQUEST_LENGTH) { client.destroy(); return; }
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!authenticated) {
          const supplied = Buffer.from(line);
          if (supplied.length !== ticket.length || !timingSafeEqual(supplied, Buffer.from(ticket))) {
            client.destroy();
            return;
          }
          authenticated = true;
          client.setTimeout(0);
          continue;
        }
        let message;
        try { message = JSON.parse(line); } catch { client.destroy(); return; }
        if (!Number.isSafeInteger(message?.id) || typeof message.method !== 'string' || pending >= 16) {
          client.destroy();
          return;
        }
        pending++;
        const respond = body => {
          if (client.destroyed) return;
          if (client.writableLength > 16 * 1024 * 1024) { client.destroy(); return; }
          client.write(JSON.stringify({ id: message.id, ...body }) + '\n');
        };
        void request(client, message.method, message.params).then(
          result => respond({ result }),
          error => respond({ error: { code: error.code || 'DEVICE_ERROR', message: error.message } }),
        ).finally(() => { pending--; });
      }
      if (buffer.length > MAX_REQUEST_LENGTH) client.destroy();
    });
  });
  async function stop() {
    for (const client of clients) client.destroy();
    server.close();
    await Promise.allSettled([unlink(rendezvous), unlink(staging), directory && rm(directory, { recursive: true, force: true })]);
  }
  try {
    await new Promise((resolve, reject) => server.listen(socketPath, resolve).once('error', reject));
    if (!windows) await chmod(socketPath, 0o600);
    await unlink(staging).catch(() => {});
    const endpoint = windows ? JSON.stringify({ path: socketPath, ticket }) : socketPath;
    await writeFile(staging, endpoint + '\n', { mode: 0o600, flag: 'wx' });
    await rename(staging, rendezvous);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
