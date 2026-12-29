import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { signer, signWindows } from './sign.mjs';
import { root } from '../runtime-assets.mjs';

const run = promisify(execFile);
export async function buildSetup({ directory, output, version, icon }) {
  const cleanup = [];
  let size = 0;
  async function visit(folder = '') {
    for (const entry of await readdir(join(directory, folder), { withFileTypes: true })) {
      if (/["$\\:*?<>|\r\n]/.test(entry.name)) throw new Error('Unsupported installer path: ' + entry.name);
      const path = folder + entry.name;
      const installed = '"$INSTDIR\\' + path.replaceAll('/', '\\') + '"';
      if (entry.isDirectory()) {
        await visit(path + '/');
        cleanup.push('RMDir ' + installed);
      } else if (entry.isFile()) {
        size += (await stat(join(directory, path))).size;
        cleanup.push('Delete ' + installed);
      } else throw new Error('Unexpected non-file: ' + path);
    }
  }
  await visit();
  const scratch = await mkdtemp(join(tmpdir(), 'agenmobi-nsis-'));
  try {
    const manifest = join(scratch, 'cleanup.nsh');
    await writeFile(manifest, cleanup.join('\n') + '\n');
    const options = {
      VERSION: version, PAYLOAD: directory, APP_ICON: icon, OUTPUT: output, APP_SIZE: Math.ceil(size / 1024),
      CLEANUP_FILE: manifest, LICENSE_FILE: join(root, 'LICENSE'),
    };
    if (signer) options.SIGN_UNINSTALLER = '1';
    const flag = process.platform === 'win32' ? '/' : '-';
    const args = [flag + 'V2', flag + 'INPUTCHARSET', 'UTF8',
      ...Object.entries(options).map(([key, value]) => flag + 'D' + key + '=' + value), join(root, 'scripts/windows/installer.nsi')];
    await run('makensis', args, { windowsHide: true });
    if (signer) await signWindows(output);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install NSIS 3 and add makensis to PATH to build the installer.');
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
