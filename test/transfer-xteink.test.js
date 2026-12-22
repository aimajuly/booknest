import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createXteinkTransfer, normalizeXteinkTarget } from '../src/transfer-xteink.js';

const target = { url: 'http://192.168.1.50', dir: '/Books/' };

test('Xteink accepts only private device addresses or e-paper.local and normalizes the directory', () => {
  assert.deepEqual(normalizeXteinkTarget({ url: ' http://192.168.1.50/ ' }), { url: 'http://192.168.1.50', dir: '/' });
  assert.deepEqual(normalizeXteinkTarget({ url: 'http://e-paper.local', dir: '' }), { url: 'http://e-paper.local', dir: '/' });
  assert.deepEqual(normalizeXteinkTarget({ url: 'http://192.168.1.50:8080', dir: 'Books' }), { url: 'http://192.168.1.50:8080', dir: '/Books/' });
  assert.equal(normalizeXteinkTarget({ url: 'http://[fd12::1]', dir: '/我的书/' }).dir, '/我的书/');
  for (const url of [
    '', 'https://192.168.1.50', 'http://127.0.0.1', 'http://1.1.1.1', 'http://e-paper.local.evil',
    'http://192.168.1.50:0', 'http://192.168.1.50:8080/#', 'http://192.168.1.50/list',
    'http://user@192.168.1.50', 'http://192.168.1.50?x=1', 'http:///192.168.1.50',
  ]) assert.throws(() => normalizeXteinkTarget({ url }), /局域网地址/);
  for (const dir of ['../secret', '/Books/../', '/Books\\x', '/bad\u0000dir']) {
    assert.throws(() => normalizeXteinkTarget({ url: 'http://192.168.1.50', dir }), /目标目录无效/);
  }
});

test('Xteink uploads named files to the device, converts TXT to UTF-8 and verifies the stored file', async t => {
  const destination = await mkdtemp(path.join(tmpdir(), 'xteink-transfer-'));
  const epub = Buffer.from('epub-bytes\n'.repeat(2000));
  const epubFile = path.join(destination, '示例.epub');
  const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]); // “你好\n” 的 GB18030 编码
  const txtFile = path.join(destination, '示例.txt');
  t.after(async () => {
    await rm(epubFile, { force: true });
    await rm(txtFile, { force: true });
    await rmdir(destination);
  });
  await writeFile(epubFile, epub);
  await writeFile(txtFile, gbkBytes);

  let statusMode = 'current';
  let behavior = 'store';
  const directories = new Set(['/', '/Books/']);
  const files = [];
  const paths = [];
  const uploads = [];
  let lastUploadHeaders;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    paths.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/status') {
      if (statusMode === 'legacy') return res.writeHead(404).end('not found');
      return res.end(JSON.stringify({ isOk: 'true', type: 'SD', totalBytes: 1048576, usedBytes: 1024, id: 'x4-test' }));
    }
    if (url.pathname === '/Read_staNameIp') return res.end('XT-EPD 192.168.1.50');
    if (url.pathname === '/Read_info') return res.end('Version:V6.2.4<br>ID:XT123<br>STA-MAC:AA<br>AP-MAC:BB');
    if (url.pathname === '/list') {
      const dir = url.searchParams.get('dir') || '/';
      if (!directories.has(dir)) return res.end('<html>not a directory</html>');
      const entries = [];
      if (dir === '/') entries.push({ name: 'Books', type: 'dir', size: 0 });
      for (const file of files) if (file.dir === dir) entries.push({ name: file.name, type: 'file', size: file.content.length });
      return res.end(JSON.stringify(entries));
    }
    if (req.method === 'POST' && url.pathname === '/edit') {
      lastUploadHeaders = req.headers;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      uploads.push(raw);
      if (behavior === 'reject') return res.writeHead(500).end('error');
      if (behavior === 'silent') return res.end('OK');
      const boundary = req.headers['content-type'].split('boundary=')[1];
      const headerEnd = raw.indexOf('\r\n\r\n');
      const header = raw.subarray(0, headerEnd).toString('utf8');
      const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
      const content = raw.subarray(headerEnd + 4, raw.length - footer.length);
      const remote = /filename="([^"]+)"/.exec(header)[1];
      const slash = remote.lastIndexOf('/');
      const dir = remote.slice(0, slash + 1);
      const name = remote.slice(slash + 1);
      files.push({ dir, name, content });
      return res.end('OK');
    }
    res.writeHead(404).end('missing');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const { port } = server.address();
  const transfer = createXteinkTransfer({ requestImpl(url, options, callback) {
    assert.equal(url.origin, target.url);
    return request(`http://127.0.0.1:${port}${url.pathname}${url.search}`, options, callback);
  } });

  assert.deepEqual(await transfer.test(target), { status: 'ready', message: '已连接阅星瞳（XT-EPD）' });
  const epubBook = { file: epubFile, filename: '示例.epub', format: 'EPUB', bytes: epub.length };
  assert.equal((await transfer.send(target, epubBook)).status, 'sent');
  assert.equal(files.length, 1);
  assert.equal(files[0].dir, '/Books/');
  assert.equal(files[0].name, '示例.epub');
  assert.deepEqual(files[0].content, epub);
  assert.equal(Number(lastUploadHeaders['content-length']), uploads[0].length);
  assert.match(uploads[0].toString('utf8'), /name="data"; filename="\/Books\/示例\.epub"/);

  const txtBook = { file: txtFile, filename: '示例.txt', format: 'TXT', bytes: gbkBytes.length };
  assert.equal((await transfer.send(target, txtBook)).status, 'sent');
  assert.equal(files[1].name, '示例.txt');
  assert.deepEqual(files[1].content, Buffer.from('你好\n', 'utf8'));

  // 固件返回 200 但没有真正写入：不得报告已送达
  behavior = 'silent';
  assert.equal((await transfer.send(target, { ...epubBook, filename: '未写入.epub' })).status, 'unconfirmed');
  behavior = 'store';

  // 固件拒绝上传
  behavior = 'reject';
  await assert.rejects(transfer.send(target, epubBook), /拒绝上传/);
  behavior = 'store';

  // 目标目录不存在时不上传
  const postsBefore = paths.filter(entry => entry.startsWith('POST ')).length;
  await assert.rejects(transfer.send({ url: target.url, dir: '/Missing/' }, epubBook), /目标目录不存在/);
  assert.equal(paths.filter(entry => entry.startsWith('POST ')).length, postsBefore);

  // 不支持的文件格式
  await assert.rejects(transfer.send(target, { ...epubBook, format: 'PDF' }), /仅支持 EPUB 和 TXT/);

  // 较老固件没有 /status 时回退到 /Read_info
  statusMode = 'legacy';
  assert.deepEqual(await transfer.test(target), { status: 'ready', message: '已连接阅星瞳（固件 V6.2.4）' });
});
