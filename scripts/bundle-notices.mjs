// esbuild's legal comments do not cover every library. Include the license
// files shipped by each npm package used in this specific bundle.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeNotices(destination, ...builds) {
  const packages = new Set();
  for (const { metafile } of builds) {
    for (const file of Object.keys(metafile.inputs)) {
      const match = file.replaceAll('\\', '/').match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/);
      if (match) packages.add(match[0]);
    }
  }
  const texts = [];
  for (const dir of [...packages].sort()) {
    const { name, version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const names = (await readdir(dir)).filter(n => /^(?:licen[cs]e|copying|notice)(?:[.\-_]|$)/i.test(n));
    if (!names.length) throw new Error('Review missing third-party license for ' + name);
    for (const file of names.sort()) {
      texts.push(name + ' ' + version + ' — ' + file + '\n\n' + (await readFile(join(dir, file), 'utf8')).trim());
    }
  }
  await writeFile(destination, texts.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n');
}
