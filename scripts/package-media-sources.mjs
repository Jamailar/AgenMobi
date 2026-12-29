import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { releases, root } from './runtime-assets.mjs';

const run = promisify(execFile);
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const files = ['scripts/build-media.sh', 'scripts/media-sources.lock', 'scripts/media-guard.c', 'LICENSE'];
const sources = await readFile(join(root, 'scripts/media-sources.lock'), 'utf8');
for (const line of sources.trim().split('\n')) {
  const [expected, url] = line.trim().split(/\s+/);
  const path = join('.m0/media-src', basename(new URL(url).pathname));
  const hash = createHash('sha256').update(await readFile(join(root, path))).digest('hex');
  if (hash !== expected) throw new Error('Unexpected media source: ' + path);
  files.push(path);
}
await mkdir(releases, { recursive: true });
const file = join(releases, 'AgenMobi-' + version + '-media-sources.tar.gz');
const bsd = (await run('tar', ['--version'])).stdout.includes('bsdtar');
const owner = bsd ? ['--no-xattrs', '--no-acls', '--no-fflags', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root'] :
  ['--owner=0', '--group=0', '--numeric-owner'];
await run('tar', [...owner, '-czf', file, ...files], { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' } });
console.log('Media sources:', file);
