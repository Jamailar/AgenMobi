// Build the systemd bundle on macOS or Linux. Nothing under a live data
// directory is copied. The package can be installed without npm on the host.
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { cache, copyServer, download, prepareAdb, releases, root } from './runtime-assets.mjs';

const exec = promisify(execFile);
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const arch = process.argv[2] || (process.platform === 'linux' ? process.arch : 'x64');
const node = '22.23.2';
const integrity = {
  x64: 'lfi+07N7Y+NCz+WrWIu+VmHkXuTLuDv6JLpCAH5n+MvZeG4x9SoSGVJ+h8lUJwJKXGwZUJCdDXo6zZoLw16RGA==',
  arm64: 'q/iQECqcUb0U0gzWPRylQbhZhvy36iRBRcxwv9jl3GalPHcQrwIce2nymh9V7LwlocRRpCspu0P3O7vJpHCQOQ==',
};
if (process.platform === 'win32') throw new Error('Use Linux, macOS or WSL to build the Linux tarball.');
if (!Object.hasOwn(integrity, arch)) throw new Error('Supported Linux targets: x64, arm64');
const name = 'node-linux-' + arch;
const file = name + '-' + node + '.tgz';
const archive = await download(join(cache, 'packages', file),
  'https://registry.npmjs.org/' + name + '/-/' + file, integrity[arch], 'sha512');
await mkdir(releases, { recursive: true });
const staging = await mkdtemp(join(releases, '.linux-'));
const destination = join(releases, 'AgenMobi-' + version + '-linux-' + arch + '.tar.gz');
const directory = join(staging, 'agenmobi');
try {
  await mkdir(join(directory, 'public'), { recursive: true });
  await mkdir(join(directory, 'bin'));
  await exec('tar', ['-xzf', archive, '-C', staging, 'package/bin/node', 'package/LICENSE']);
  await copyFile(join(staging, 'package/bin/node'), join(directory, 'bin/node'));
  await chmod(join(directory, 'bin/node'), 0o755);
  await copyFile(join(staging, 'package/LICENSE'), join(directory, 'node-LICENSE.txt'));
  await copyFile(join(root, 'LICENSE'), join(directory, 'LICENSE'));
  if (arch === 'x64') await prepareAdb('linux', join(directory, 'platform-tools'));
  await copyServer(directory);
  for (const asset of ['THIRD-PARTY-NOTICES.txt', 'server.mjs', 'public/index.html', 'public/app.js', 'public/app.css', 'public/icon.png']) {
    await copyFile(join(root, 'dist/web', asset), join(directory, asset));
  }
  for (const asset of ['75-agenmobi-adb.rules', 'agenmobi.service', 'agenmobi-adb.service', 'agenmobi-code', 'configure-linux.sh', 'install-linux.sh']) {
    await copyFile(join(root, 'scripts/web', asset), join(directory, asset));
    if (asset.endsWith('.sh') || asset === 'agenmobi-code') await chmod(join(directory, asset), 0o755);
  }
  const bsd = (await exec('tar', ['--version'])).stdout.includes('bsdtar');
  const owner = bsd ? ['--no-xattrs', '--no-acls', '--no-fflags', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root'] :
    ['--owner=0', '--group=0', '--numeric-owner'];
  const output = join(staging, 'package.tar.gz');
  await exec('tar', [...owner, '-czf', output, '-C', staging, 'agenmobi'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  await rename(output, destination);
} finally { await rm(staging, { recursive: true, force: true }); }
console.log('Linux systemd bundle:', destination);
