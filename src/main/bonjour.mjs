import { spawn } from 'node:child_process';
import { isIPv4 } from 'node:net';

export function queryBonjour(args, signal, parseLine) {
  if (process.platform !== 'darwin' || signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const child = spawn('/usr/bin/dns-sd', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let buffer = '';
    let settled = false;
    function finish(result = null) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      child.kill();
      resolve(result);
    }
    const cancel = () => finish();
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', cancel);
    child.on('close', cancel);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const result = parseLine(line);
        if (result) {
          finish(result);
          break;
        }
      }
      if (buffer.length > 4096) finish();
    });
  });
}

export async function resolveBonjour(name, type, signal) {
  const endpoint = await queryBonjour(['-L', name, type, 'local.'], signal, line => {
    const match = line.match(/ can be reached at ([a-zA-Z0-9][a-zA-Z0-9.-]*?)[.]?:(\d{1,5})\s/);
    if (match && Number(match[2]) > 0 && Number(match[2]) <= 65535) {
      return { host: match[1], port: match[2] };
    }
  });
  if (!endpoint) return null;
  const ipv4 = await queryBonjour(['-G', 'v4', `${endpoint.host}.`],
    AbortSignal.any([signal, AbortSignal.timeout(700)]), line => {
      const [, action, , , , address] = line.trim().split(/\s+/);
      if (action === 'Add' && isIPv4(address)) return address;
    });
  return `${ipv4 || endpoint.host}:${endpoint.port}`;
}
