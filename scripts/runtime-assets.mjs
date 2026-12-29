// Runtime downloads are pinned. Only the files used at runtime leave the cache.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';

const exec = promisify(execFile);
export const root = fileURLToPath(new URL('../', import.meta.url));
export const releases = resolve(process.env.AGENMOBI_OUTPUT_DIR || join(root, 'releases'));
export const cache = join(root, '.m0');
export const serverName = 'scrcpy-server-v3.3.3';
const serverHash = '7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0';
const licenseHash = '5e6597827749877cca06765747bf29ed9205ed5021c6aec1ad42373711bcda05';
const licenseUrl = 'https://raw.githubusercontent.com/Genymobile/scrcpy/v3.3.3/LICENSE';
const tools = {
  darwin: 'afc79bd65189cd57bbd55ee86cecbf5ceac7df986eb44c089fe20b2797112045',
  win32: '03970b47fa3fa4115287c1ed1a47226bbee4d7af467abf42b31ddcdbac02722a',
  linux: 'dc3b78d8707b2163a510bc6a4715315e7735df71282d5112544fceeb96ad9ec8',
};

export async function download(path, url, hash, algorithm = 'sha256') {
  const valid = async file => createHash(algorithm).update(await readFile(file))
    .digest(algorithm === 'sha512' ? 'base64' : 'hex') === hash;
  if (await valid(path).catch(() => false)) return path;
  await mkdir(dirname(path), { recursive: true });
  const temp = path + '.' + randomUUID() + '.part';
  try {
    await exec(process.platform === 'win32' ? 'curl.exe' : 'curl', [
      '--fail', '--location', '--silent', '--show-error', '--retry', '2', '--max-time', '180',
      '--proto', '=https', '--proto-redir', '=https', url, '-o', temp,
    ], { windowsHide: true });
    if (!(await valid(temp))) throw new Error('Checksum mismatch for ' + url);
    await rename(temp, path);
    return path;
  } finally { await rm(temp, { force: true }); }
}

export function prepareServer() {
  return download(join(cache, serverName),
    'https://github.com/Genymobile/scrcpy/releases/download/v3.3.3/' + serverName, serverHash);
}

export async function copyServer(directory, { license = true } = {}) {
  await mkdir(directory, { recursive: true });
  await copyFile(await prepareServer(), join(directory, serverName));
  if (license) {
    const source = await download(join(cache, 'packages', 'scrcpy-3.3.3-LICENSE'), licenseUrl, licenseHash);
    await copyFile(source, join(directory, 'scrcpy-LICENSE.txt'));
    await writeFile(join(directory, 'scrcpy-LICENSE-SOURCE.txt'), licenseUrl + '\nSHA-256: ' + licenseHash + '\n');
  }
}

export async function prepareAdb(platform, directory) {
  if (!Object.hasOwn(tools, platform)) throw new Error('Unsupported Platform Tools target');
  const archive = 'platform-tools_r37.0.4-' + (platform === 'win32' ? 'win' : platform) + '.zip';
  const file = await download(join(cache, 'packages', archive),
    'https://dl.google.com/android/repository/' + archive, tools[platform]);
  const files = platform === 'win32' ? ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll'] : ['adb'];
  files.push('NOTICE.txt', 'source.properties');
  const extracted = unzipSync(await readFile(file), {
    filter: entry => files.some(name => entry.name === 'platform-tools/' + name),
  });
  await mkdir(directory, { recursive: true });
  for (const name of files) {
    const bytes = extracted['platform-tools/' + name];
    if (!bytes?.length) throw new Error('Missing ' + name);
    const target = join(directory, name);
    if (!(await readFile(target).catch(() => null))?.equals(bytes)) {
      const temp = target + '.' + randomUUID() + '.part';
      try {
        await writeFile(temp, bytes);
        if (name === 'adb') await chmod(temp, 0o755);
        await rename(temp, target);
      } finally { await rm(temp, { force: true }); }
    }
  }
  return join(directory, files[0]);
}
