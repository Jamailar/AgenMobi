import { X509Certificate } from 'node:crypto';
import { privateAddresses } from '../network/interfaces.mjs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { issueCode } from './access.mjs';
import { createConsole } from './console.mjs';
import { serve } from './server.mjs';
import { headlessPorts } from '../network/ports.mjs';

process.umask(0o077);
const root = resolve(process.argv[1], '..');
const directory = resolve(process.env.AGENMOBI_DATA || join(root, 'data'));
const codes = join(directory, 'login');
if (process.argv[2] === '--status') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(directory, 'security/access.sqlite'), { readOnly: true });
  const config = JSON.parse(db.prepare("SELECT data FROM settings WHERE name='web'").get()?.data || '{}');
  db.close();
  console.log('Local: http://127.0.0.1:' + headlessPorts.localPort);
  if (!config.enabled) console.log('Web mode is off. Open the local console to enable it.');
  else {
    const pem = await readFile(process.env.AGENMOBI_TLS_CERT || join(directory, 'security/lan.pem'))
      .catch(() => readFile('/etc/agenmobi/server.crt').catch(() => null));
    if (pem) {
      const cert = new X509Certificate(pem);
      for (const address of privateAddresses()) {
        if (cert.checkIP(address)) console.log('LAN: https://' + address + ':' + headlessPorts.port);
      }
      console.log('SHA-256: ' + cert.fingerprint256);
    }
    if (config.domain) console.log('Domain: https://' + config.domain);
  }
} else if (['--code', '--ticket'].includes(process.argv[2])) {
  console.log(await issueCode(codes, process.argv[2] === '--ticket'));
} else {
  const { AGENMOBI_TLS_KEY: key, AGENMOBI_TLS_CERT: cert } = process.env;
  if (Boolean(key) !== Boolean(cert)) throw new Error('Both TLS key and certificate are required');
  const tls = key ? { key: await readFile(key), cert: await readFile(cert) }
    : process.env.AGENMOBI_LAN === '1' ? 'auto' : undefined;
  const manager = await createConsole({
    directory, httpsPort: tls ? headlessPorts.port : null, serverPath: join(root, 'scrcpy-server-v3.3.3'),
    adbPath: process.env.AGENMOBI_ADB || 'adb', version: process.env.AGENMOBI_VERSION,
  });
  const server = await serve({ manager, webRoot: join(root, 'public'), codes, tls });
  console.log('AgenMobi ready on loopback' + (server.port('lan') ? ' and private HTTPS' : ''));
  async function stop() {
    await server.close();
    await manager.stop();
    process.exit(0);
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
