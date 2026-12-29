import 'reflect-metadata';
import { X509Certificate as Certificate, KeyObject, createPrivateKey, randomBytes, webcrypto } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BasicConstraintsExtension, ExtendedKeyUsageExtension, KeyUsagesExtension, KeyUsageFlags,
  SubjectAlternativeNameExtension, X509CertificateGenerator,
} from '@peculiar/x509';
import { privateAddresses } from './interfaces.mjs';

const day = 86_400_000;

// A host-local certificate is only for the LAN listener. Public HTTPS terminates
// on a separate proxy. No key is placed inside an installer or the OS trust store.
export async function localCertificate(directory, addresses = privateAddresses()) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'lan.pem');
  const ips = [...new Set(['127.0.0.1', ...addresses])];
  const pem = await readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const now = Date.now();
  if (pem) {
    const cert = new Certificate(pem);
    if (!cert.checkPrivateKey(createPrivateKey(pem))) throw new Error('LAN certificate/key mismatch');
    if (Date.parse(cert.validFrom) <= now && Date.parse(cert.validTo) > now + 7 * day &&
        ips.every(address => cert.checkIP(address))) return { key: pem, cert: cert.toString() };
  }
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const certificate = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01' + randomBytes(15).toString('hex'), name: 'CN=AgenMobi',
    notBefore: new Date(now - 300_000), notAfter: new Date(now + 365 * day),
    keys, signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1']),
      new SubjectAlternativeNameExtension(ips.map(value => ({ type: 'ip', value }))),
    ],
  }, webcrypto);
  const cert = certificate.toString('pem');
  const key = KeyObject.from(keys.privateKey).export({ type: 'pkcs8', format: 'pem' });
  const staging = file + '.' + randomBytes(8).toString('hex');
  try {
    await writeFile(staging, cert + '\n' + key, { flag: 'wx', mode: 0o600 });
    await rename(staging, file);
  } finally { await unlink(staging).catch(() => {}); }
  return { key, cert };
}
