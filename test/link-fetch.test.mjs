import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchLink } from '../src/main/link-fetch.mjs';

test('local files are read by file:// URL or absolute path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'link-fetch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'clip.mp4'), 'video');
  for (const link of [pathToFileURL(join(dir, 'clip.mp4')).href, join(dir, 'clip.mp4')]) {
    const file = await fetchLink(link);
    assert.equal(file.filename, 'clip.mp4');
    assert.equal(file.mediaType, 'video/mp4');
    assert.equal(file.data.toString(), 'video');
  }
  await assert.rejects(fetchLink(join(dir, 'missing.mp4')), { code: 'NOT_FOUND' });
  await assert.rejects(fetchLink(join(dir, 'clip.mp4'), { maxBytes: 2 }), { code: 'FILE_TOO_LARGE' });
});

test('LAN links are fetched with redirects, names and size limits', async () => {
  const fetcher = async url => {
    if (url === 'http://192.168.1.5/share') return new Response(null, { status: 302, headers: { location: '/files/42' } });
    if (url === 'http://192.168.1.5/files/42') return new Response('img', { headers: { 'content-type': 'image/png', 'content-disposition': 'attachment; filename="cover"' } });
    return new Response('nope', { status: 404 });
  };
  const file = await fetchLink('http://192.168.1.5/share', { fetcher });
  assert.deepEqual([file.filename, file.mediaType, file.data.toString()], ['cover.png', 'image/png', 'img']);
  await assert.rejects(fetchLink('http://192.168.1.5/other', { fetcher }), { code: 'DOWNLOAD_FAILED' });
  await assert.rejects(fetchLink('http://192.168.1.5/share', { fetcher, maxBytes: 1 }), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(fetchLink('http://10.0.0.1/x', { fetcher, allowPrivateNetwork: false }), { code: 'URL_BLOCKED' });
});
