import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { cache, prepareAdb, prepareServer } from '../scripts/runtime-assets.mjs';

await prepareServer();
console.log('scrcpy server SHA-256 verified');
const bundled = ['darwin', 'win32'].includes(process.platform) &&
  await prepareAdb(process.platform, join(cache, 'platform-tools'));
const adb = process.env.AGENMOBI_ADB || bundled;
if (adb) console.log(execFileSync(adb, ['version'], { encoding: 'utf8', windowsHide: true }).split('\n')[0]);
