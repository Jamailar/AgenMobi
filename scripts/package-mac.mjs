import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { prepareMedia } from './prepare-media.mjs';
import { packager } from '@electron/packager';

const execFile = promisify(execFileCallback);
const root = fileURLToPath(new URL('../', import.meta.url));
const releases = join(root, 'releases');
const serverName = 'scrcpy-server-v3.3.3';
const serverHash = '7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0';
const licenseHash = '5e6597827749877cca06765747bf29ed9205ed5021c6aec1ad42373711bcda05';
const fallbackLicenseHash = '01c12035bf35af37241298dc7ad538eb2a07e5c940437bc6876feeaa9d1951d0';
const licenseUrl = 'https://raw.githubusercontent.com/Genymobile/scrcpy/v3.3.3/LICENSE';
const excluded = new Set(['references', 'm0', 'docs', 'scripts', 'native-bluetooth', '.m0', '.git', 'releases', 'coverage', 'test', 'tests']);

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

async function requireFile(path) {
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`Required file is not regular: ${path}`);
}

async function getLicense() {
  let stdout;
  try {
    ({ stdout } = await execFile('curl', ['-fLSs', '--retry', '2', '--max-time', '30', licenseUrl],
      { encoding: 'buffer', maxBuffer: 128 * 1024 }));
  } catch (error) {
    const path = join(root, 'references/upstream/scrcpy/LICENSE');
    const bytes = await readFile(path);
    if (sha256(bytes) !== fallbackLicenseHash) {
      throw new Error(`Official license unavailable and locked source LICENSE changed: ${error.message}`);
    }
    return { bytes, source: 'Apache-2.0 LICENSE from the locked scrcpy source checkout (v5.0.1).\n' +
      `Official v3.3.3 source: ${licenseUrl}\n` +
      `Locked source SHA-256: ${fallbackLicenseHash}\n` };
  }
  if (sha256(stdout) !== licenseHash) throw new Error('Official scrcpy 3.3.3 LICENSE hash mismatch');
  return { bytes: stdout, source: `${licenseUrl}\nSHA-256: ${licenseHash}\n` };
}

if (process.platform !== 'darwin') throw new Error('macOS packaging requires a macOS host');
const arch = process.argv[2] || process.arch;
if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported macOS architecture: ${arch}`);

const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (packageJson.main !== 'src/main/index.mjs') throw new Error('package.json main must be src/main/index.mjs');
for (const path of [
  join(root, 'src/main/index.mjs'),
  join(root, 'src/mcp/index.mjs'),
  join(root, 'dist/renderer/index.html'),
  join(root, 'dist/renderer/index.js'),
  join(root, 'dist/renderer/index.css'),
]) await requireFile(path);

const serverSource = join(root, '.m0', serverName);
await requireFile(serverSource);
if (sha256(await readFile(serverSource)) !== serverHash) throw new Error('scrcpy server SHA-256 mismatch');
const platformTools = join(root, '.m0', 'platform-tools');
const adbSource = join(platformTools, 'adb');
try {
  await requireFile(adbSource);
  await execFile(adbSource, ['version']);
} catch (error) {
  throw new Error(`Android Platform Tools missing in .m0/platform-tools; run npm run prepare:assets (${error.message})`);
}
const adbArchs = (await execFile('lipo', ['-archs', adbSource])).stdout.trim().split(/\s+/);
if (!adbArchs.includes(arch === 'x64' ? 'x86_64' : arch)) throw new Error(`Bundled adb lacks ${arch}: ${adbArchs.join(' ')}`);
const license = await getLicense();
await execFile(join(root, 'native-bluetooth/build.sh'), [arch === 'x64' ? 'x86_64' : arch]);
const helperSource = join(root, '.m0', 'native-bluetooth', 'AgenMobiMacMouse.app');
await requireFile(join(helperSource, 'Contents', 'MacOS', 'AgenMobiMacMouse'));
await requireFile(join(helperSource, 'Contents', 'Resources', 'HID-MIT-LICENSE.txt'));
await mkdir(releases, { recursive: true });

// The external Node MCP entry point must remain an ordinary file, so asar stays off.
const apps = await packager({
  dir: root,
  out: join(releases, packageJson.version),
  name: 'AgenMobi',
  platform: 'darwin',
  arch,
  asar: false,
  prune: true,
  overwrite: true,
  appBundleId: 'app.agenmobi.desktop',
  icon: join(root, 'assets/icon/AgenMobi.icns'),
  appCategoryType: 'public.app-category.developer-tools',
  extendInfo: {
    NSLocalNetworkUsageDescription: '在局域网内接收 iPhone 的投屏画面。',
    NSBonjourServices: ['_airplay._tcp', '_raop._tcp'],
  },
  ignore(path) {
    // Packager passes a slash-prefixed path relative to dir to IgnoreFunction.
    const relativePath = path.startsWith(root) ? relative(root, path) : path.replace(/^[/\\]+/, '');
    if (!relativePath || relativePath === '.') return false;
    const parts = relativePath.split(sep);
    if (excluded.has(parts[0])) return true;
    if (parts[0] === 'node_modules' && (parts[1] === '.bin' || parts[1] === 'electron')) return true;
    if (relativePath === 'package-lock.json') return true;
    if (parts.some(part => part === '.git' || part === '.DS_Store')) return true;
    return false;
  },
});
if (apps.length !== 1) throw new Error(`Expected one app bundle, received ${apps.length}`);
const app = join(apps[0], 'AgenMobi.app');
const resources = join(app, 'Contents', 'Resources');
const helperDestination = join(resources, 'native-bluetooth', 'AgenMobiMacMouse.app');
await mkdir(join(resources, 'native-bluetooth'), { recursive: true });
await execFile('ditto', [helperSource, helperDestination]);
await execFile('codesign', ['--verify', '--deep', '--strict', helperDestination]);
await prepareMedia(arch, join(app, 'Contents'));
const mcpEntry = join(resources, 'app', 'src', 'mcp', 'index.mjs');
await requireFile(mcpEntry);
await requireFile(join(resources, 'app', 'assets', 'icon', 'icon-512.png'));
await copyFile(serverSource, join(resources, serverName));
if (sha256(await readFile(join(resources, serverName))) !== serverHash) throw new Error('Packaged scrcpy server hash mismatch');
await writeFile(join(resources, 'scrcpy-LICENSE.txt'), license.bytes);
await writeFile(join(resources, 'scrcpy-LICENSE-SOURCE.txt'), license.source);
// The main process falls back to Contents/Resources/platform-tools/adb so a fresh Mac can connect devices.
const bundledTools = join(resources, 'platform-tools');
await mkdir(bundledTools, { recursive: true });
const bundledAdb = join(bundledTools, 'adb');
await copyFile(adbSource, bundledAdb);
await chmod(bundledAdb, 0o755);
for (const name of ['NOTICE.txt', 'source.properties']) {
  await copyFile(join(platformTools, name), join(bundledTools, name)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}
console.log(`Bundled ${(await execFile(bundledAdb, ['version'])).stdout.split('\n')[0]}`);

// Seal local builds inside out after copying the final native tools. No developer
// identity is selected here. Distribution still requires Developer ID + notarization.
const frameworks = join(app, 'Contents', 'Frameworks');
const signLocal = file => execFile('codesign', ['--force', '--sign', '-', file]);
for (const name of await readdir(frameworks)) {
  const bundle = join(frameworks, name);
  if (name.endsWith('.framework')) {
    for (const directory of ['Helpers', 'Libraries']) {
      const binaries = join(bundle, 'Versions', 'A', directory);
      for (const child of await readdir(binaries).catch(() => [])) {
        if (child.endsWith('.dylib') || directory === 'Helpers') await signLocal(join(binaries, child));
      }
    }
    if (name === 'Squirrel.framework') await signLocal(join(bundle, 'Versions/A/Resources/ShipIt'));
    await signLocal(bundle);
  } else if (name.endsWith('.app')) await signLocal(bundle);
}
await signLocal(app);
await execFile('codesign', ['--verify', '--deep', '--strict', app]);

const dmg = join(releases, `AgenMobi-${packageJson.version}-darwin-${arch}.dmg`);
const staging = await mkdtemp(join(releases, '.dmg-'));
try {
  const contents = join(staging, 'contents');
  const temporaryDmg = join(staging, 'AgenMobi.dmg');
  await mkdir(contents);
  await execFile('ditto', [app, join(contents, 'AgenMobi.app')]);
  await symlink('/Applications', join(contents, 'Applications'));
  await execFile('hdiutil', [
    'create', '-volname', 'AgenMobi', '-srcfolder', contents, '-format', 'UDZO', temporaryDmg,
  ]);
  await rename(temporaryDmg, dmg);
} finally {
  await rm(staging, { recursive: true, force: true });
}

console.log(`App: ${app}`);
console.log(`DMG: ${dmg}`);
console.log('Ad hoc local build. Public distribution requires Developer ID signing and notarization.');
