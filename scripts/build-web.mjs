import { writeNotices } from './bundle-notices.mjs';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { buildRenderer } from './build-renderer.mjs';
import { copyServer } from './runtime-assets.mjs';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const [, browser, server] = await Promise.all([
  copyServer('dist/web', { license: false }),
  buildRenderer(true),
  build({ entryPoints: ['src/web/index.mjs'], bundle: true, metafile: true, platform: 'node', target: 'node22', format: 'esm',
    banner: { js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);' },
    define: { 'process.env.AGENMOBI_VERSION': JSON.stringify(version) }, outfile: 'dist/web/server.mjs' }),
]);
await writeNotices('dist/web/THIRD-PARTY-NOTICES.txt', browser, server);
