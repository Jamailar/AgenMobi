import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function buildRenderer(web = false) {
  const src = web ? 'src/renderer/web' : 'src/renderer';
  const output = web ? 'dist/web/public' : 'dist/renderer';
  await mkdir(output, { recursive: true });
  const [, , bundle] = await Promise.all([
    copyFile(join(src, 'index.html'), join(output, 'index.html')),
    web && copyFile('assets/icon/icon-512.png', join(output, 'icon.png')),
    build({ entryPoints: [join(src, 'index.tsx')], metafile: true, bundle: true, minify: true,
      jsx: 'automatic', format: 'esm', outfile: join(output, web ? 'app.js' : 'index.js') }),
  ]);
  return bundle;
}
