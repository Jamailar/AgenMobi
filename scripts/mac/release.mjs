import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { root } from '../runtime-assets.mjs';

const run = promisify(execFile);
const identity = process.env.AGENMOBI_MAC_IDENTITY || '-';
const profile = process.env.AGENMOBI_NOTARY_PROFILE;
if (profile && identity === '-') throw new Error('Notarization requires AGENMOBI_MAC_IDENTITY');

async function sign(path, entitlements) {
  const options = identity === '-' ? [] : ['--timestamp', '--options', 'runtime'];
  if (identity !== '-' && entitlements) options.push('--entitlements', join(root, 'scripts/mac', entitlements));
  await run('codesign', ['--force', '--sign', identity, ...options, path]);
}

export async function signApp(app) {
  // Seal nested code before its enclosing framework or app. No signing
  // credentials or developer identity are included in the source tree.
  const contents = join(app, 'Contents');
  const resources = join(contents, 'Resources');
  const frameworks = join(contents, 'Frameworks');
  await sign(join(resources, 'carrier-balance-ocr'));
  await sign(join(resources, 'platform-tools/adb'));
  await sign(join(resources, 'native-bluetooth/AgenMobiMacMouse.app'), 'bluetooth.plist');
  for (const helper of ['ffmpeg', 'ffprobe', 'media-guard']) await sign(join(contents, 'Helpers', helper));
  for (const name of await readdir(frameworks)) {
    const bundle = join(frameworks, name);
    if (name.endsWith('.framework')) {
      for (const directory of ['Helpers', 'Libraries']) {
        const binaries = join(bundle, 'Versions/A', directory);
        for (const child of await readdir(binaries).catch(() => [])) {
          if (child.endsWith('.dylib') || directory === 'Helpers') await sign(join(binaries, child));
        }
      }
      if (name === 'Squirrel.framework') await sign(join(bundle, 'Versions/A/Resources/ShipIt'));
      await sign(bundle);
    } else if (name.endsWith('.app')) await sign(bundle, 'electron.plist');
    else if (name.endsWith('.dylib')) await sign(bundle);
  }
  // Signatures change Mach-O bytes. Retain the original cache manifest and
  // write checksums for the copies that actually ship in the signed app.
  const manifest = join(resources, 'media/checksums');
  const paths = (await readFile(manifest, 'utf8')).trim().split('\n').map(line => line.slice(66));
  const checks = [];
  for (const file of [...paths, 'Helpers/media-guard']) {
    const hash = createHash('sha256').update(await readFile(join(contents, file))).digest('hex');
    checks.push(hash + '  ' + file);
  }
  await writeFile(manifest, checks.join('\n') + '\n');
  await sign(app, 'electron.plist');
  await run('codesign', ['--verify', '--deep', '--strict', app]);
  console.log(identity === '-' ? 'Ad hoc signature verified.' : 'Developer ID signature verified.');
}

async function notarize(upload, artifact) {
  console.log('Submitting ' + (artifact.endsWith('.app') ? 'application' : 'disk image') + ' for notarization...');
  const args = ['notarytool', 'submit', upload, '--keychain-profile', profile, '--wait',
    '--timeout', '30m', '--no-progress', '--output-format', 'json'];
  const { stdout } = await run('xcrun', args);
  const { status, id } = JSON.parse(stdout);
  console.log('Notary submission', id, status);
  if (status !== 'Accepted') throw new Error('Notarization failed. Review the notary log for this submission.');
  await run('xcrun', ['stapler', 'staple', artifact]);
  await run('xcrun', ['stapler', 'validate', artifact]);
}

export async function packageDmg(app, dmg) {
  const staging = await mkdtemp(join(dirname(dmg), '.dmg-'));
  try {
    if (profile) {
      const zip = join(staging, 'AgenMobi.zip');
      await run('ditto', ['-c', '-k', '--keepParent', app, zip]);
      await notarize(zip, app);
      await rm(zip);
    }
    const contents = join(staging, 'contents');
    const temporaryDmg = join(staging, 'AgenMobi.dmg');
    await mkdir(contents);
    await run('ditto', [app, join(contents, 'AgenMobi.app')]);
    await symlink('/Applications', join(contents, 'Applications'));
    await run('hdiutil', ['create', '-volname', 'AgenMobi', '-srcfolder', contents, '-format', 'UDZO', temporaryDmg]);
    if (identity !== '-') {
      await run('codesign', ['--force', '--sign', identity, '--timestamp', temporaryDmg]);
      await run('codesign', ['--verify', '--strict', temporaryDmg]);
    }
    if (profile) await notarize(temporaryDmg, temporaryDmg);
    await rename(temporaryDmg, dmg);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
