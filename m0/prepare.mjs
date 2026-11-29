import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFile = promisify(execFileCallback);
const directory = fileURLToPath(new URL('../.m0/', import.meta.url));
const serverName = 'scrcpy-server-v3.3.3';
const expectedHash = '7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0';

await mkdir(directory, { recursive: true });
const server = directory + serverName;
const verified = async path => createHash('sha256').update(await readFile(path)).digest('hex') === expectedHash;
if (!(await verified(server).catch(() => false))) {
  const temp = server + '.part';
  try {
    await execFile('curl', ['-fLSs', '--retry', '2', '--max-time', '90',
      'https://github.com/Genymobile/scrcpy/releases/download/v3.3.3/' + serverName, '-o', temp]);
    if (!(await verified(temp))) throw new Error('scrcpy server SHA-256 mismatch');
    await rename(temp, server);
  } finally {
    await rm(temp, { force: true });
  }
}

// macOS installers bundle this copy (scripts/package-mac.mjs), so it is prepared even when AGENMOBI_ADB is set.
if (process.platform === 'darwin') {
  const adb = directory + 'platform-tools/adb';
  if (!(await execFile(adb, ['version']).catch(() => null))) {
    const archive = directory + 'platform-tools.zip';
    try {
      await execFile('curl', ['-fLSs', '--retry', '2', '--max-time', '90',
        'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip', '-o', archive]);
      await execFile('unzip', ['-oq', archive, '-d', directory]);
    } finally {
      await rm(archive, { force: true });
    }
  }
  console.log((await execFile(adb, ['version'])).stdout.trim());
}
if (process.env.AGENMOBI_ADB) {
  console.log((await execFile(process.env.AGENMOBI_ADB, ['version'])).stdout.trim());
}
console.log(server + ' SHA-256 verified');
