import { execFile, spawn } from 'node:child_process';
import { readFile, readdir, mkdir, copyFile, chmod } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkTools, mediaTools } from '../src/main/media/tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);
export async function prepareMedia(arch, contents) {
  const cpu = arch === 'x64' ? 'x86_64' : arch;
  if (process.platform !== 'darwin' || !['x86_64', 'arm64'].includes(cpu)) throw Error('macOS media build required');
  const dir = join(root, '.m0/media', arch);
  const notices = join(dir, 'Resources/media');
  const fresh = await Promise.all(['media-sources.lock', 'build-media.sh'].map(async name =>
    (await readFile(join(notices, name), 'utf8').catch(() => '')) === await readFile(join(root, 'scripts', name), 'utf8')));
  if (!fresh.every(Boolean)) {
    await new Promise((resolve, reject) => {
      const build = spawn('/bin/bash', ['scripts/build-media.sh', arch], { cwd: root, stdio: 'inherit' });
      build.on('error', reject);
      build.on('close', code => code === 0 ? resolve() : reject(Error('Media build failed')));
    });
  }
  await exec('shasum', ['-a', '256', '-c', 'Resources/media/checksums'], { cwd: dir });
  const guard = mediaTools(dir)['media-guard'];
  await exec('clang', ['-arch', cpu, '-mmacosx-version-min=12.0', '-O2', '-Wall', '-Werror',
    join(root, 'scripts/media-guard.c'), '-o', guard]);
  await exec('codesign', ['--force', '-s', '-', guard]);

  for (const part of ['Helpers', 'Frameworks', 'Resources/media']) {
    for (const name of await readdir(join(dir, part))) {
      const from = join(dir, part, name);
      const file = join(contents ?? dir, part, name);
      if (contents) {
        await mkdir(dirname(file), { recursive: true });
        await copyFile(from, file);
      }
      if (part === 'Resources/media') continue;
      await chmod(file, 0o755);
      await exec('lipo', [file, '-verify_arch', cpu]);
      await exec('codesign', ['--verify', '--strict', file]);
      const { stdout } = await exec('otool', ['-L', file]);
      for (const line of stdout.split('\n').slice(1).filter(Boolean)) {
        if (!/^\s+(\/System\/Library\/|\/usr\/lib\/|@loader_path\/)/.test(line)) throw Error('Non-portable library: ' + line);
      }
    }
  }
  const tools = mediaTools(contents ?? dir);
  // First-touch translation can be expensive when packaging Intel on Apple Silicon.
  // Warm up the cross-architecture binaries serially before the parallel probes.
  if (arch !== process.arch) {
    for (const name of ['ffmpeg', 'ffprobe']) await exec(tools[name], ['-version'], { timeout: 60000 });
  }
  if (!Object.values(await checkTools(tools)).every(Boolean)) throw Error('Media tool capabilities missing');
  const { stdout } = await exec(tools.ffmpeg, ['-version']);
  if (/--enable-(gpl|nonfree|libx264)/.test(stdout)) throw Error('Unexpected media license configuration');
  console.log('Bundled ' + stdout.split('\n')[0] + ' (' + arch + ')');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await prepareMedia(process.argv[2] || process.arch);
