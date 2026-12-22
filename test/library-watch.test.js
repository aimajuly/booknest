import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startLibrary } from '../src/server.js';

test('library watch auto-imports new books, skips duplicates and supports link mode', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'booknest-watch-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const downloads = path.join(root, 'downloads');
  const watchDir = path.join(root, 'watch');
  const linkDir = path.join(root, 'link-watch');
  await mkdir(downloads, { recursive: true });
  await mkdir(path.join(watchDir, '子目录'), { recursive: true });
  await mkdir(linkDir, { recursive: true });
  const service = await startLibrary({ dataDir, defaultDirectory: downloads, allowExports: false });
  t.after(() => service.close());
  const post = async (route, body) => {
    const response = await fetch(service.origin + route, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const get = async route => (await fetch(service.origin + route)).json();
  const library = () => get('/api/library?page=1');

  // 参数校验
  assert.equal((await post('/api/library/watch', { action: 'add', path: 'relative/path' })).status, 400);
  assert.equal((await post('/api/library/watch', { action: 'add', path: path.join(root, 'missing') })).status, 400);
  assert.equal((await post('/api/library/watch', { action: 'unknown' })).status, 400);
  assert.deepEqual((await get('/api/library/watch')).folders, []);

  // 先放入新书与无关文件，再添加监视目录（复制模式）：添加后自动扫描入库
  await writeFile(path.join(watchDir, '新书一.txt'), '第一章 开始\n这是第一本自动入库的测试书。\n\n第二章 继续\n内容。', 'utf8');
  await writeFile(path.join(watchDir, '子目录', '新书二.txt'), '第一章 子目录\n这是子目录里的自动入库测试书。', 'utf8');
  await writeFile(path.join(watchDir, 'ignore.part'), 'incomplete', 'utf8');
  const added = await post('/api/library/watch', { action: 'add', path: watchDir, mode: 'copy' });
  assert.equal(added.status, 200);
  assert.equal(added.data.folders.length, 1);
  assert.equal(added.data.folders[0].mode, 'copy');
  assert.equal((await post('/api/library/watch', { action: 'add', path: watchDir })).status, 400, '重复目录应拒绝');
  let first = await library();
  for (let i = 0; i < 60 && first.total < 2; i++) {
    await delay(250);
    first = await library();
  }
  assert.equal(first.total, 2, '添加监视目录后应自动扫描导入两本新书');
  const afterAdd = await get('/api/library/watch');
  assert.equal(afterAdd.folders[0].lastResult.added, 2, '自动扫描结果应记录新增 2 本');
  assert.equal(afterAdd.folders[0].lastError, '');
  assert.deepEqual(first.items.map(item => item.format).sort(), ['TXT', 'TXT']);
  assert.ok(first.items.every(item => item.source === 'local' && item.availability === 'available'));
  const imported = await readdir(path.join(downloads, '本地导入'), { recursive: true });
  assert.ok(imported.some(name => String(name).includes('新书一')), '复制模式应把书复制到书库目录');

  // 再次手动扫描：相同内容计为重复，不新增
  const again = await post('/api/library/watch', { action: 'scan' });
  assert.equal(again.data.folders[0].lastResult.added, 0);
  assert.equal(again.data.folders[0].lastResult.duplicate, 2);
  assert.equal((await library()).total, 2);

  // 不手动扫描：轮询发现新文件后自动入库
  await writeFile(path.join(watchDir, '新书三.txt'), '第一章 自动发现\n无需手动扫描就会被加入书库。', 'utf8');
  let total = 0;
  for (let i = 0; i < 60 && total < 3; i++) {
    await delay(250);
    total = (await library()).total;
  }
  assert.equal(total, 3, '定时扫描应自动发现新书');

  // 关联模式：不复制文件，直接关联原位置（添加后自动扫描入库）
  await writeFile(path.join(linkDir, '关联之书.txt'), '第一章 关联\n这本书以关联原文件的方式入库。', 'utf8');
  const linked = await post('/api/library/watch', { action: 'add', path: linkDir, mode: 'link' });
  assert.equal(linked.status, 200);
  assert.equal(linked.data.folders.length, 2);
  let all = await library();
  for (let i = 0; i < 60 && all.total < 4; i++) {
    await delay(250);
    all = await library();
  }
  assert.equal(all.total, 4, '关联目录的新书应自动入库');
  const linkedItem = all.items.find(item => item.filename.includes('关联之书'));
  assert.equal(linkedItem.mode, 'link', '关联模式应保留 link 标记');
  const linkedSnapshot = await get('/api/library/watch');
  const linkFolder = linkedSnapshot.folders.find(folder => folder.path === linkDir);
  assert.equal(linkFolder.lastResult.added, 1, '关联模式自动扫描应记录新增 1 本');

  // 移除监视目录后不再扫描
  const firstFolder = (await get('/api/library/watch')).folders.find(folder => folder.path === watchDir);
  const removed = await post('/api/library/watch', { action: 'remove', id: firstFolder.id });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.folders.length, 1);
  await writeFile(path.join(watchDir, '移除后不再入库.txt'), '第一章 不再监视\n移除监视目录后不应自动入库。', 'utf8');
  await post('/api/library/watch', { action: 'scan' });
  const final = await library();
  assert.equal(final.total, 4, '移除后的目录不应再入库');
});
