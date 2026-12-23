import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startLibrary } from '../src/server.js';

test('library imports browser uploads and local folder paths, optionally marking the folder for auto-import', async t => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'booknest-import-web-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const dataDir = path.join(root, 'data');
  const books = path.join(root, 'books');
  const folder = path.join(root, '待导入');
  await mkdir(path.join(folder, '子目录'), { recursive: true });
  await writeFile(path.join(folder, '甲书.txt'), '书名：甲书\n作者：甲\n第一章 开始\n内容');
  await writeFile(path.join(folder, '子目录', '乙书.txt'), '书名：乙书\n作者：乙\n第一章 开始\n内容');
  const service = await startLibrary({ dataDir, defaultDirectory: books, allowExports: false });
  t.after(() => service.close());
  const post = async (route, body) => {
    const response = await fetch(service.origin + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const get = async route => (await fetch(service.origin + route)).json();
  const upload = async (batch, name, content) => fetch(service.origin + '/api/library/import-upload?' + new URLSearchParams({ batch, name }), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Local-Client': '1' }, body: content,
  });

  // 1) 浏览器上传单本（支持子目录相对路径）
  const batch = '11111111-1111-4111-8111-111111111111';
  const uploaded = await upload(batch, '子目录/上传之书.txt', '书名：上传之书\n作者：乙\n第一章 开始\n上传正文');
  assert.equal(uploaded.status, 200);
  assert.equal((await upload(batch, 'bad.exe', 'x')).status, 400, '不支持的文件格式应拒绝');
  assert.equal((await upload('not-a-batch', 'x.txt', 'x')).status, 400, '无效批次应拒绝');
  assert.equal((await upload(batch, '../escape.txt', 'x')).status, 400, '路径穿越应拒绝');
  const linkCommit = await post('/api/library/import-commit', { batch, mode: 'link' });
  assert.equal(linkCommit.status, 400);
  assert.match(linkCommit.data.error, /只能复制/);
  const committed = await post('/api/library/import-commit', { batch, mode: 'copy' });
  assert.equal(committed.status, 200);
  assert.equal(committed.data.added, 1);
  assert.equal(committed.data.failed, 0);
  let library = await get('/api/library?page=1');
  assert.equal(library.total, 1);
  assert.equal(library.items[0].source, 'local');
  assert.equal(await readFile(path.join(books, '本地导入', '上传之书.txt'), 'utf8'), '书名：上传之书\n作者：乙\n第一章 开始\n上传正文');
  assert.deepEqual(await readdir(path.join(dataDir, 'import-uploads')), [], '提交后应清理临时上传目录');

  // 2) 按本机文件夹路径导入（关联模式），同时标记为监视目录
  const imported = await post('/api/library/import-paths', { roots: [folder], mode: 'link', watch: true });
  assert.equal(imported.status, 200);
  assert.equal(imported.data.added, 2);
  assert.equal(imported.data.failed, 0);
  assert.equal(imported.data.watch, true);
  assert.equal(imported.data.watchError, '');
  library = await get('/api/library?page=1');
  assert.equal(library.total, 3);
  assert.ok(library.items.filter(item => item.mode === 'link').length >= 2, '路径导入应保留关联原文件标记');
  const watch = await get('/api/library/watch');
  assert.ok(watch.folders.some(entry => entry.path === folder && entry.mode === 'link'), '文件夹应出现在自动入库监视列表');
  // 等待监视目录首轮扫描结束，避免与后续操作竞争
  await new Promise(resolve => setTimeout(resolve, 350));

  // 3) 重复路径导入跳过已有内容；非法路径与演示模式由路由拒绝
  const duplicate = await post('/api/library/import-paths', { roots: [folder], mode: 'link' });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.added, 0);
  assert.equal(duplicate.data.duplicate, 2);
  assert.equal((await post('/api/library/import-paths', { roots: ['relative/path'], mode: 'copy' })).status, 400);
  const cancelled = await post('/api/library/import-cancel', {});
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.cancelled, true);
});
