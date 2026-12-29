import { root, releases, cache, copyServer, prepareAdb } from './runtime-assets.mjs';
import { packageDmg, signApp } from './mac/release.mjs';
import { desktopIgnore } from './desktop-files.mjs';
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { prepareMedia } from './prepare-media.mjs';
import { packager } from '@electron/packager';

const execFile = promisify(execFileCallback);
async function requireFile(path) {
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`Required file is not regular: ${path}`);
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

const adbSource = await prepareAdb('darwin', join(cache, 'packages', 'darwin'));
await execFile(adbSource, ['version']);
const adbArchs = (await execFile('lipo', ['-archs', adbSource])).stdout.trim().split(/\s+/);
if (!adbArchs.includes(arch === 'x64' ? 'x86_64' : arch)) throw new Error(`Bundled adb lacks ${arch}: ${adbArchs.join(' ')}`);
await execFile(join(root, 'native-bluetooth/build.sh'), [arch === 'x64' ? 'x86_64' : arch]);
const helperSource = join(root, '.m0', 'native-bluetooth', 'AgenMobiMacMouse.app');
const balanceOcr = join(root, '.m0', 'carrier-balance-ocr');
await execFile('swiftc', ['-target', (arch === 'x64' ? 'x86_64' : arch) + '-apple-macos13.0',
  '-O', 'scripts/carrier-balance-ocr.swift', '-o', balanceOcr], { cwd: root });
await requireFile(join(helperSource, 'Contents', 'MacOS', 'AgenMobiMacMouse'));
await requireFile(join(helperSource, 'Contents', 'Resources', 'HID-MIT-LICENSE.txt'));
await mkdir(releases, { recursive: true });

// The external Node MCP entry point must remain an ordinary file, so asar stays off.
const apps = await packager({
  // Packager empties its own scratch directory before each build.
  tmpdir: join(tmpdir(), 'agenmobi-darwin-' + arch),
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
    NSLocalNetworkUsageDescription: '在局域网内连接手机，接收投屏和提供 Web 访问。',
    NSBonjourServices: ['_airplay._tcp', '_raop._tcp'],
  },
  ignore: desktopIgnore,
});
if (apps.length !== 1) throw new Error(`Expected one app bundle, received ${apps.length}`);
const app = join(apps[0], 'AgenMobi.app');
const resources = join(app, 'Contents', 'Resources');
await copyFile(join(apps[0], 'LICENSE'), join(resources, 'Electron-LICENSE.txt'));
await copyFile(join(apps[0], 'LICENSES.chromium.html'), join(resources, 'LICENSES.chromium.html'));
await copyFile(balanceOcr, join(resources, 'carrier-balance-ocr'));
await chmod(join(resources, 'carrier-balance-ocr'), 0o755);
const helperDestination = join(resources, 'native-bluetooth', 'AgenMobiMacMouse.app');
await mkdir(join(resources, 'native-bluetooth'), { recursive: true });
await execFile('ditto', [helperSource, helperDestination]);
await execFile('codesign', ['--verify', '--deep', '--strict', helperDestination]);
await prepareMedia(arch, join(app, 'Contents'));
const mcpEntry = join(resources, 'app', 'src', 'mcp', 'index.mjs');
await requireFile(mcpEntry);
await requireFile(join(resources, 'app', 'assets', 'icon', 'icon-512.png'));
await requireFile(join(resources, 'app', 'dist/web/public/app.js'));
await copyServer(resources);
const bundledAdb = await prepareAdb('darwin', join(resources, 'platform-tools'));
console.log(`Bundled ${(await execFile(bundledAdb, ['version'])).stdout.split('\n')[0]}`);

await signApp(app);
const dmg = join(releases, `AgenMobi-${packageJson.version}-darwin-${arch}.dmg`);
await packageDmg(app, dmg);
console.log('App:', app);
console.log('DMG:', dmg);
