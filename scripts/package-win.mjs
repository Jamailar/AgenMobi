import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { packager } from '@electron/packager';
import { Zip, ZipDeflate } from 'fflate';
import { PNG } from 'pngjs';
import { signer, signWindows } from './windows/sign.mjs';
import { buildSetup } from './windows/setup.mjs';
import { desktopIgnore } from './desktop-files.mjs';
import { root, releases, cache, copyServer, prepareAdb } from './runtime-assets.mjs';

// ICO permits PNG entries up to 256 px. Use the same source artwork as macOS.
async function iconFile() {
  const icon = join(cache, 'AgenMobi.ico');
  const source = PNG.sync.read(await readFile(join(root, 'assets/icon/icon-512.png')));
  const size = 256;
  const pixels = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const input = (Math.floor(y * source.height / size) * source.width + Math.floor(x * source.width / size)) * 4;
    source.data.copy(pixels.data, (y * size + x) * 4, input, input + 4);
  }
  const bytes = PNG.sync.write(pixels);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(bytes.length, 14);
  header.writeUInt32LE(header.length, 18);
  await mkdir(cache, { recursive: true });
  await writeFile(icon, Buffer.concat([header, bytes]));
  return icon;
}

// No shell-specific compression tool or administrator privileges needed.
async function portableZip(directory, destination) {
  const partial = destination + '.part';
  const output = createWriteStream(partial);
  let failed;
  output.on('error', error => { failed = error; });
  const zip = new Zip((error, chunk, last) => {
    if (error) throw error;
    if (last) output.end(chunk);
    else output.write(chunk);
  });
  async function add(folder) {
    for (const entry of await readdir(join(directory, folder), { withFileTypes: true })) {
      const file = folder + entry.name;
      if (entry.isDirectory()) await add(file + '/');
      else if (entry.isFile()) {
        const stream = new ZipDeflate('AgenMobi/' + file, { level: 5 });
        zip.add(stream);
        for await (const chunk of createReadStream(join(directory, file))) {
          stream.push(chunk);
          if (failed) throw failed;
          if (output.writableNeedDrain) await once(output, 'drain');
        }
        stream.push(new Uint8Array(), true);
      } else throw new Error('Unexpected non-file in Windows package: ' + file);
    }
  }
  try {
    await add('');
    zip.end();
    await finished(output);
    await rename(partial, destination);
  } finally {
    output.destroy();
    await rm(partial, { force: true });
  }
}

const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
await mkdir(releases, { recursive: true });
const icon = await iconFile();
const [directory] = await packager({
  // Packager empties its own scratch directory before each build.
  tmpdir: join(tmpdir(), 'agenmobi-win32-x64'),
  dir: root, out: join(releases, version), name: 'AgenMobi', platform: 'win32', arch: 'x64',
  asar: false, prune: true, overwrite: true, ignore: desktopIgnore, icon,
  win32metadata: { ProductName: 'AgenMobi', FileDescription: 'AgenMobi' },
});
const resources = join(directory, 'resources');
await copyServer(resources);
await prepareAdb('win32', join(resources, 'platform-tools'));
for (const path of ['src/main/index.mjs', 'src/preload.cjs', 'src/mcp/index.mjs', 'dist/renderer/index.js', 'dist/web/public/app.js']) {
  await access(join(resources, 'app', path));
}
if (signer) await signWindows(join(directory, 'AgenMobi.exe'));
const zip = join(releases, 'AgenMobi-' + version + '-win32-x64.zip');
await portableZip(directory, zip);
console.log('Portable Windows x64 build:', zip);
if (!process.argv.includes('--portable-only')) {
  const output = zip.replace(/\.zip$/, '-setup.exe');
  await buildSetup({ directory, output, version, icon });
  console.log('Windows x64 installer:', output);
}
