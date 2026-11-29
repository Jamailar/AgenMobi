import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPublicUrl, createWorkspace, isPrivateAddress, safeFileName } from '../src/main/workspace.mjs';

const image = { convert: async () => ({ data: Buffer.from('jpeg'), width: 4, height: 3 }) };
const publicLookup = async () => [{ address: '93.184.216.34' }];

async function setup(options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'agenmobi-ws-'));
  const source = join(base, 'source');
  await mkdir(source);
  return { base, source, workspace: createWorkspace({ root: join(base, 'run'), image, lookup: publicLookup, ...options }) };
}

test('private and loopback addresses are recognised', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateAddress(address), false, address);
});

test('URLs must be public http(s)', async () => {
  await assert.rejects(assertPublicUrl('file:///etc/passwd', publicLookup), /http/);
  await assert.rejects(assertPublicUrl('http://localhost:3000', publicLookup), /本机/);
  await assert.rejects(assertPublicUrl('http://127.0.0.1/', publicLookup), /本机/);
  await assert.rejects(assertPublicUrl('https://internal.example/', async () => [{ address: '10.0.0.2' }]), /本机/);
  assert.equal((await assertPublicUrl('https://example.com/a', publicLookup)).hostname, 'example.com');
});

test('file names are cleaned but keep Chinese', () => {
  assert.equal(safeFileName('周末 散步.JPG'), '周末 散步.jpg');
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('a"b\\c;d.png'), 'a_b_c_d.png');
  assert.equal(safeFileName('...'), 'file');
});

test('attachments are copied in, paths cannot escape, text is paged', async () => {
  const { source, workspace } = await setup();
  await writeFile(join(source, 'post.md'), '你好'.repeat(15_000));
  await writeFile(join(source, 'photo.heic'), 'heic');
  await workspace.importFiles([join(source, 'post.md'), join(source, 'photo.heic')]);
  workspace.addUrls(['https://example.com/a', 'https://example.com/a']);
  const listing = await workspace.listing();
  assert.deepEqual(listing.files.map(file => [file.path, file.kind]), [['inputs/post.md', 'text'], ['inputs/photo.heic', 'image']]);
  assert.deepEqual(listing.urls, ['https://example.com/a']);

  assert.throws(() => workspace.resolvePath('../source/post.md'), /inputs/);
  assert.throws(() => workspace.resolvePath('/etc/passwd'), /inputs/);
  assert.throws(() => workspace.resolvePath('inputs/x', { write: true }), /work/);

  const first = await workspace.readFile('inputs/post.md');
  assert.equal(first.text.length, 20_000);
  const second = await workspace.readFile('inputs/post.md', { offset: first.nextOffset });
  assert.equal(second.text.length, 10_000);
  assert.equal(second.nextOffset, undefined);

  const picture = await workspace.readFile('inputs/photo.heic');
  assert.equal(picture.kind, 'image');
  const converted = await workspace.convertImage('inputs/photo.heic', { crop: [3, 4] });
  assert.equal(converted.path, 'work/photo.jpg');

  const note = await workspace.writeText('../标题', '周末散步');
  assert.equal(note.path, 'work/标题.txt');
  assert.equal(await readFile(workspace.resolvePath(note.path), 'utf8'), '周末散步');
});

test('phone media validation accepts MP4 and supported images only', async () => {
  const { source, workspace } = await setup();
  await writeFile(join(source, 'clip.MP4'), 'video');
  await writeFile(join(source, 'cover.png'), 'image');
  await writeFile(join(source, 'movie.mov'), 'other');
  await workspace.importFiles([join(source, 'clip.MP4'), join(source, 'cover.png'), join(source, 'movie.mov')]);
  assert.deepEqual((await workspace.validatePhoneMediaPath('inputs/clip.mp4')).kind, 'video');
  assert.deepEqual((await workspace.validatePhoneMediaPath('inputs/cover.png')).kind, 'image');
  await assert.rejects(workspace.validatePhoneMediaPath('inputs/movie.mov'), /MP4/);
  await assert.rejects(workspace.validatePhoneMediaPath('../source/clip.MP4'), /inputs/);
  assert.match((await workspace.readFile('inputs/clip.mp4')).hint, /send_video/);
});

test('downloads follow redirects only to public hosts', async () => {
  const fetcher = async url => url === 'https://example.com/img'
    ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/p.jpg' } })
    : url === 'https://cdn.example.com/p.jpg' ? new Response('jpgdata', { headers: { 'content-type': 'image/jpeg' } })
      : new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
  const { workspace } = await setup({ fetcher, allowPrivateNetwork: false });
  const saved = await workspace.download('https://example.com/img');
  assert.equal(saved.path, 'work/p.jpg');
  await assert.rejects(workspace.download('https://example.com/evil'), /本机/);
});

test('by default LAN and localhost links are downloadable', async () => {
  const fetcher = async url => url === 'http://192.168.1.20/clip.mp4' ? new Response('mp4data', { headers: { 'content-type': 'video/mp4' } })
    : new Response(null, { status: 404 });
  const { workspace } = await setup({ fetcher });
  assert.equal((await workspace.download('http://192.168.1.20/clip.mp4')).path, 'work/clip.mp4');
});

test('any Mac file can be copied or read by absolute path, ~/ path or file:// URL', async () => {
  const { source, workspace } = await setup();
  await writeFile(join(source, 'page.html'), '<img src="cover.png">');
  await writeFile(join(source, 'cover.png'), 'png');
  await writeFile(join(source, 'notes.txt'), '本机笔记');
  await workspace.importFiles([join(source, 'page.html')]);
  assert.equal(workspace.htmlSource('inputs/page.html'), join(source, 'page.html'));
  assert.equal((await workspace.download(pathToFileURL(join(source, 'cover.png')).href)).path, 'work/cover.png');
  assert.equal((await workspace.download(join(source, 'notes.txt'))).path, 'work/notes.txt');
  const read = await workspace.readFile(join(source, 'notes.txt'));
  assert.equal(read.text, '本机笔记');
  assert.equal(read.path, 'inputs/notes.txt');
  // Reading the same Mac file again reuses the earlier copy.
  assert.equal((await workspace.readFile(pathToFileURL(join(source, 'notes.txt')).href)).path, 'inputs/notes.txt');
  await assert.rejects(workspace.readFile(join(source, 'missing.txt')), { code: 'NOT_FOUND' });
  await assert.rejects(workspace.readFile('../escape.txt'), /inputs/);
});

test('documents are read as text through the system extractor', async () => {
  const { source, workspace } = await setup({ extractText: async path => `extracted:${path.endsWith('.docx')}` });
  await writeFile(join(source, 'brief.docx'), 'binary');
  const read = await workspace.readFile(join(source, 'brief.docx'));
  assert.equal(read.kind, 'document');
  assert.equal(read.text, 'extracted:true');
  const failing = await setup({ extractText: async () => { throw new Error('missing tool'); } });
  await writeFile(join(failing.source, 'scan.pdf'), 'binary');
  assert.match((await failing.workspace.readFile(join(failing.source, 'scan.pdf'))).hint, /pdftotext/);
});
