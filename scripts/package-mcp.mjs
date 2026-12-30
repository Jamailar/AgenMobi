// The sending computer needs the Codex CLI and Node, but no desktop install.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { root, releases } from './runtime-assets.mjs';

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const manifest = {
  name: 'agenmobi-mcp-media', version: pkg.version, private: true, type: 'module',
  engines: pkg.engines, license: pkg.license, scripts: { 'mcp:send': pkg.scripts['mcp:send'] },
};
const files = { 'package.json': strToU8(JSON.stringify(manifest, null, 2) + '\n') };
for (const name of ['LICENSE', 'scripts/mcp/codex.mjs', 'scripts/mcp/send-media.mjs']) {
  files[name] = await readFile(join(root, name));
}
files['README.txt'] = strToU8([
  'AgenMobi MCP media · ' + pkg.version,
  '',
  'Use Node.js 22.12+ and a signed-in Codex CLI on the computer with the files.',
  'Enable phone control and media transfer for this agent, then reconnect.',
  '在素材所在的电脑上使用 Node.js 22.12+ 和已登录的 Codex CLI。为 Agent 开启控制和媒体传输权限后重新连接。',
  '',
  'In this folder, replace SERVER with your Codex MCP server name and PHONE_ID with a device ID.',
  '在此目录执行命令。将 SERVER 换成连接名，将 PHONE_ID 换成设备 ID。无需 npm install。',
  'codex mcp list',
  'npm run mcp:send -- --server SERVER --list',
  'npm run mcp:send -- --server SERVER --device PHONE_ID ./cover.png ./page-2.jpg',
  'npm run mcp:send -- --server SERVER --device PHONE_ID ./clip.mp4',
  '',
  'Check the album and files on the phone before publishing. The transfer only imports media.',
  '传输完成后请核对手机相册、素材和账号。导入素材不会自动发布。',
  '',
].join('\n'));
const name = 'AgenMobi-' + pkg.version + '-mcp-media';
await mkdir(releases, { recursive: true });
const output = join(releases, name + '.zip');
await writeFile(output, zipSync({ [name]: files }, { mtime: new Date(2000, 0, 1) }));
console.log('Codex media helper:', output);
