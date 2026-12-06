'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');
const { createBridge, WorkspaceFiles, locateCodex } = require('../app/src/main/assets/bridge.cjs');
const TEMP = require('node:os').tmpdir();

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(TEMP, 'codex-files-test-'));
  const project = path.join(root, 'project'); await fs.mkdir(project);
  const bridge = await createBridge({ home: root, workspace: project });
  t.after(async () => { await bridge.close(); await fs.rm(root, { recursive: true, force: true }); });
  const fetchLocal = (route, init = {}) => fetch('http://127.0.0.1:' + bridge.port + route, { ...init, headers: { authorization: 'Bearer ' + bridge.token, ...init.headers } });
  const call = async (route, body) => {
    const response = await fetchLocal(route, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const upload = async (name, data, stream = false) => {
    const response = await fetchLocal('/upload?name=' + encodeURIComponent(name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: stream ? Readable.from([data.subarray(0, 23), data.subarray(23)]) : data, ...(stream ? { duplex: 'half' } : {}) });
    return { status: response.status, body: await response.json() };
  };
  return { root, project, bridge, fetchLocal, call, upload };
}
function crc32(data) {
  let crc = 0xffffffff;
  for (const value of data) { crc ^= value; for (let i = 0; i < 8; i++) crc = crc & 1 ? crc >>> 1 ^ 0xedb88320 : crc >>> 1; }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const local = [], table = []; let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(value), compressed = zlib.deflateRawSync(data), crc = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    const center = Buffer.alloc(46); center.writeUInt32LE(0x02014b50); center.writeUInt16LE(20, 4); center.writeUInt16LE(20, 6);
    center.writeUInt16LE(0x800, 8); center.writeUInt16LE(8, 10); center.writeUInt32LE(crc, 16); center.writeUInt32LE(compressed.length, 20);
    center.writeUInt32LE(data.length, 24); center.writeUInt16LE(filename.length, 28); center.writeUInt32LE(offset, 42);
    local.push(header, filename, compressed); table.push(center, filename); offset += header.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(table), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

test('arbitrary binary, empty and Unicode text files upload and download without changing bytes', async t => {
  const { project, upload, fetchLocal, call } = await fixture(t);
  const files = [['报告.pdf', Buffer.from('%PDF-1.4\nMock PDF bytes\0\xff', 'binary')], ['样本.bin', crypto.randomBytes(256 * 1024)],
    ['代码.py', Buffer.from('print("中文 👋")\n')], ['empty.csv', Buffer.alloc(0)], ['音频.mp3', crypto.randomBytes(1024)]];
  for (const [name, data] of files) {
    const result = await upload(name, data, true);
    assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.name, name);
    assert.ok(result.body.path.startsWith(path.join(project, '.codex-uploads') + '/'));
    assert.equal(result.body.hash, crypto.createHash('sha256').update(data).digest('hex'));
    const response = await fetchLocal('/download?path=' + encodeURIComponent(result.body.path));
    assert.equal(response.status, 200); assert.equal(Number(response.headers.get('content-length')), data.length);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
    const info = await call('/file/info?path=' + encodeURIComponent(result.body.path));
    assert.equal(info.body.name, name); assert.equal(info.body.size, data.length);
  }
});

test('streaming file transfer exceeds the former image-only limit and keeps a 20 MB file intact', async t => {
  const { upload, fetchLocal } = await fixture(t);
  const content = Buffer.alloc(20 * 1024 * 1024, 0x5a), expected = crypto.createHash('sha256').update(content).digest('hex');
  const uploaded = await upload('large-archive.zip', content, true);
  assert.equal(uploaded.status, 200); assert.equal(uploaded.body.size, content.length); assert.equal(uploaded.body.hash, expected);
  const response = await fetchLocal('/download?path=' + encodeURIComponent(uploaded.body.path));
  const hash = crypto.createHash('sha256'); let size = 0;
  for await (const chunk of response.body) { hash.update(chunk); size += chunk.length; }
  assert.equal(size, content.length); assert.equal(hash.digest('hex'), expected);
});

test('an interrupted upload removes its incomplete file', async t => {
  const { project, bridge } = await fixture(t);
  const http = require('node:http');
  const request = http.request({ hostname: '127.0.0.1', port: bridge.port, path: '/upload?name=interrupted.bin', method: 'POST',
    headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/octet-stream' } });
  request.on('error', () => {}); request.write(Buffer.alloc(65536, 1));
  const started = Date.now() + 3000;
  while (!bridge.files.uploading && Date.now() < started) await new Promise(r => setTimeout(r, 10));
  assert.equal(bridge.files.uploading, 1); request.destroy();
  const done = Date.now() + 3000;
  while (bridge.files.uploading && Date.now() < done) await new Promise(r => setTimeout(r, 10));
  assert.equal(bridge.files.uploading, 0);
  const entries = await fs.readdir(path.join(project, '.codex-uploads')); assert.deepEqual(entries, []);
});

test('upload names are sanitized, duplicate names remain separate, and private permissions are preserved', async t => {
  const { upload } = await fixture(t);
  const a = await upload('../../same.txt', Buffer.from('first'));
  const b = await upload('same.txt', Buffer.from('second'));
  assert.equal(a.body.name, 'same.txt'); assert.notEqual(a.body.path, b.body.path);
  assert.equal(await fs.readFile(a.body.path, 'utf8'), 'first');
  assert.equal(await fs.readFile(b.body.path, 'utf8'), 'second');
  assert.equal((await fs.stat(a.body.path)).mode & 0o777, 0o600);
});

test('images use vision attachments and other files remain tool-readable file attachments', async t => {
  const { upload } = await fixture(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0xkAAAAASUVORK5CYII=', 'base64');
  assert.equal((await upload('image.png', png)).body.kind, 'image');
  assert.equal((await upload('data.zip', zip({ 'test.txt': 'text' }))).body.kind, 'file');
});

test('Office, ODF and EPUB documents keep originals and expose extracted Unicode text', async t => {
  const { upload } = await fixture(t);
  const cases = [
    ['notes.docx', { 'word/document.xml': '<w:document><w:p><w:t>中文 &amp; text</w:t></w:p><w:p><w:t>Second paragraph</w:t></w:p></w:document>' }, /中文 & text\nSecond paragraph/],
    ['table.xlsx', { 'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><t>小明</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><row><c t="s"><v>0</v></c><c><v>42</v></c></row><row><c t="s"><v>1</v></c></row></worksheet>' }, /姓名\t42\n小明/],
    ['slides.pptx', { 'ppt/slides/slide1.xml': '<a:p><a:r><a:t>幻灯片一</a:t></a:r></a:p>' }, /幻灯片一/],
    ['document.odt', { 'content.xml': '<text:p>开放文档</text:p>' }, /开放文档/],
    ['book.epub', { 'OEBPS/chapter.xhtml': '<html><body><p>章节一</p><p>内容</p></body></html>' }, /章节一\n内容/]
  ];
  for (const [name, entries, expected] of cases) {
    const binary = zip(entries), result = await upload(name, binary);
    assert.equal(result.status, 200); assert.ok(result.body.previewPath, result.body.note);
    assert.match(await fs.readFile(result.body.previewPath, 'utf8'), expected);
    assert.deepEqual(await fs.readFile(result.body.path), binary);
  }
});

test('malformed documents preserve the original and describe the extraction limitation', async t => {
  const { upload } = await fixture(t);
  const original = Buffer.from('This is not a zip document');
  const result = await upload('broken.docx', original);
  assert.equal(result.status, 200); assert.equal(result.body.previewPath, null);
  assert.match(result.body.note, /原文件已保存/); assert.deepEqual(await fs.readFile(result.body.path), original);
});

test('upload refuses a symlinked upload directory without writing outside the project', async t => {
  const { root, project, upload } = await fixture(t);
  const outside = path.join(root, 'outside'); await fs.mkdir(outside); await fs.symlink(outside, path.join(project, '.codex-uploads'));
  const response = await upload('file.txt', Buffer.from('no'));
  assert.equal(response.status, 403); assert.deepEqual(await fs.readdir(outside), []);
});

test('explicit directory grants support read-only access, writable roots, persistence and revocation', async t => {
  const { root, bridge, call, fetchLocal } = await fixture(t);
  const external = path.join(root, 'external'); await fs.mkdir(external); await fs.writeFile(path.join(external, 'data.csv'), 'a,b\n1,2');
  const query = '?path=' + encodeURIComponent(path.join(external, 'data.csv'));
  assert.equal((await call('/file/info' + query)).status, 403);
  let access = await call('/access/add', { path: external, writable: false }); assert.equal(access.status, 200);
  const opened = await call('/file' + query); assert.equal(opened.body.text, 'a,b\n1,2');
  assert.equal((await call('/file', { path: path.join(external, 'data.csv'), text: 'no', hash: opened.body.hash })).status, 403);
  const downloaded = await fetchLocal('/download' + query); assert.equal(await downloaded.text(), 'a,b\n1,2');
  access = await call('/access/add', { path: external, writable: true }); assert.equal(access.status, 200);
  assert.equal((await call('/file', { path: path.join(external, 'data.csv'), text: 'changed', hash: opened.body.hash })).status, 200);
  assert.ok(bridge.files.runtime().args[1].includes(external));
  const reloaded = await new WorkspaceFiles(root, path.join(root, '.local/share/codex-termux-app'), () => root).load();
  assert.equal(reloaded.roots[0].path, external);
  await call('/access/remove', { id: access.body.roots[0].id });
  assert.equal((await call('/file/info' + query)).status, 403);
});

test('canonical paths prevent a granted directory from exposing ungranted symlink targets', async t => {
  const { root, call } = await fixture(t);
  const dir = path.join(root, 'allowed'); await fs.mkdir(dir);
  await fs.writeFile(path.join(root, 'private.txt'), 'private'); await fs.symlink(path.join(root, 'private.txt'), path.join(dir, 'link'));
  await call('/access/add', { path: dir });
  assert.equal((await call('/file/info?path=' + encodeURIComponent(path.join(dir, 'link')))).status, 403);
});

test('directory selection lists real folders and root changes are blocked while a task runs', async t => {
  const { root, bridge, call } = await fixture(t);
  const listing = await call('/directories?path=' + encodeURIComponent(root));
  assert.equal(listing.status, 200); assert.ok(listing.body.directories.some(dir => dir.name === 'project'));
  bridge.rpc.activeTurns.add('active');
  assert.equal((await call('/access/add', { path: root })).status, 409);
});

test('completed turns register generated arbitrary formats for download', async t => {
  const { project, bridge, call } = await fixture(t);
  bridge.files.snapshots.set('thread', { workspace: project, files: await bridge.files.scan() });
  await fs.writeFile(path.join(project, 'result.pdf'), Buffer.from('%PDF-test'));
  await fs.writeFile(path.join(project, 'result.xlsx'), zip({ 'xl/worksheets/sheet1.xml': '<worksheet/>' }));
  bridge.emit({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  await bridge.files.jobs;
  const result = await call('/artifacts');
  assert.deepEqual(result.body.files.map(file => file.name).sort(), ['result.pdf', 'result.xlsx']);
  assert.equal(result.body.files.find(file => file.name === 'result.pdf').mime, 'application/pdf');
});

test('installed Codex reads additional writable directories from its real configuration', async t => {
  try { locateCodex(); } catch { t.skip('Codex Termux is not installed'); return; }
  const { root, bridge, call } = await fixture(t);
  const writable = path.join(root, 'writable'); await fs.mkdir(writable);
  await call('/access/add', { path: writable, writable: true });
  const result = await bridge.rpc.request('config/read', { includeLayers: false });
  assert.ok(result.config.sandbox_workspace_write.writable_roots.includes(writable));
});
