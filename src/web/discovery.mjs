import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { listMdnsServices } from '../main/adb.mjs';
import { wirelessAddress } from '../network/interfaces.mjs';

const run = promisify(execFile);
const types = new Set(['_adb-tls-connect._tcp', '_adb-tls-pairing._tcp']);

export function avahiServices(output, type, interfaces) {
  if (!types.has(type)) return [];
  return output.split(/\r?\n/).flatMap(line => {
    const [status, nic, family, name, service, domain, , ip, port] = line.split(';');
    if (status !== '=' || family !== 'IPv4' || domain !== 'local' || service !== type ||
        !/^(?:wl|eth|en)/.test(nic) || !/^[a-zA-Z0-9_-]{1,128}$/.test(name)) return [];
    const address = ip + ':' + port;
    return wirelessAddress(address, interfaces) ? [{ name, type, address }] : [];
  });
}

// Some distro ADB builds accept 'mdns services' yet report no devices.
// Ask Avahi for the specific Android service on the local link in that case.
export async function discoverServices({ adbPath, signal, type }) {
  if (!types.has(type)) return [];
  const rows = await listMdnsServices({ adbPath, signal }).catch(() => []);
  const native = rows.filter(row => row.type === type && wirelessAddress(row.address));
  if (native.length || process.platform !== 'linux' || signal?.aborted) return native;
  try {
    const { stdout } = await run('/usr/bin/avahi-browse', ['-rkptl', type], {
      signal, timeout: 2300, maxBuffer: 96 * 1024, encoding: 'utf8',
    });
    return avahiServices(stdout, type);
  } catch { return []; }
}
