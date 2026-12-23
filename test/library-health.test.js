import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startLibrary } from '../src/server.js';
import { groupHealthDuplicates, summarizeHealthStorage, healthGroupKey, directoryUsage } from '../src/library-health.js';

test('health duplicate grouping normalizes titles and flags same-format duplicates', () => {
  assert.equal(healthGroupKey({ title: ' 三体 · 全集！ ' }), healthGroupKey({ title: '三体全集' }));
  const entries = [
    { id: 'a', title: '三体', author: '刘慈欣', format: 'EPUB', availability: 'available', bytes: 100, filename: 'a.epub' },
    { id: 'b', title: '《三体》', author: '刘慈欣', format: 'PDF', availability: 'available', bytes: 300, filename: 'b.pdf' },
    { id: 'c', title: '三体', author: '刘慈欣', format: 'EPUB', availability: 'missing', bytes: 0, filename: 'c.epub' },
    { id: 'd', title: '孤独', author: '', format: 'TXT', availability: 'available', bytes: 50, filename: 'd.txt' },
  ];
  const groups = groupHealthDuplicates(entries);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 3);
  assert.deepEqual(groups[0].formats, ['EPUB', 'PDF']);
  assert.equal(groups[0].sameFormatDuplicate, true, '同格式出现两本时应标记重复版本');
  assert.equal(groups[0].availableCount, 2);
  assert.equal(groups[0].totalBytes, 400);
  assert.deepEqual(groups[0].authors, ['刘慈欣']);
  assert.deepEqual(groups[0].items.map(item => item.id), ['a', 'b', 'c']);
  // 多格式各一本不算同格式重复
  const multi = groupHealthDuplicates([
    { id: 'x', title: '同一本', format: 'EPUB', availability: 'available', bytes: 10 },
    { id: 'y', title: '同一本', format: 'MOBI', availability: 'available', bytes: 20 },
  ]);
  assert.equal(multi.length, 1);
  assert.equal(multi[0].sameFormatDuplicate, false);
  assert.deepEqual(multi[0].formats, ['EPUB', 'MOBI']);
});

test('health storage summary ignores unavailable files and sorts formats by size', () => {
  const summary = summarizeHealthStorage([
    { format: 'EPUB', availability: 'available', bytes: 100 },
    { format: 'PDF', availability: 'available', bytes: 500 },
    { format: 'EPUB', availability: 'available', bytes: 200 },
    { format: 'PDF', availability: 'missing', bytes: 99999 },
  ]);
  assert.equal(summary.totalBytes, 800);
  assert.equal(summary.files, 3);
  assert.deepEqual(summary.byFormat, [
    { format: 'PDF', count: 1, bytes: 500 },
    { format: 'EPUB', count: 2, bytes: 300 },
  ]);
});

test('library health reports duplicates, missing files, caches, relinks missing files and clears caches', async t => {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'booknest-health-'));
  const books = path.join(dataDir, 'books');
  const dirA = path.join(dataDir, 'dirA');
  const dirB = path.join(dataDir, 'dirB');
  const dirC = path.join(dataDir, 'dirC');
  let service;
  t.after(async () => {
    await service?.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
  });
  for (const dir of [books, dirA, dirB, dirC]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(dirA, '重复书.txt'), '第一本重复内容的测试文本，用于书库体检回归。\n');
  await writeFile(path.join(dirB, '重复书.txt'), '第二本重复内容的测试文本，用于书库体检回归。\n');
  await writeFile(path.join(dirC, '失效书.txt'), '这本文件稍后会从磁盘移除以模拟失效链接。\n');
  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;
  // 伪造应用缓存目录（服务启动后会清理过期上传，因此在其后创建）
  await mkdir(path.join(dataDir, 'cover-cache'), { recursive: true });
  await writeFile(path.join(dataDir, 'cover-cache', 'a.json'), Buffer.alloc(1024, 1));
  await mkdir(path.join(dataDir, 'fulltext'), { recursive: true });
  await writeFile(path.join(dataDir, 'fulltext', 'b.json'), Buffer.alloc(2048, 2));
  await mkdir(path.join(dataDir, 'import-uploads', 'batch'), { recursive: true });
  await writeFile(path.join(dataDir, 'import-uploads', 'batch', 'c.bin'), Buffer.alloc(512, 3));
  await writeFile(path.join(dataDir, 'not-a-cache.txt'), 'keep me');
  const post = async (route, body) => {
    const response = await fetch(new URL(route, origin), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1', origin }, body: JSON.stringify(body),
    });
    const data = await response.json();
    return { status: response.status, data };
  };
  const imported = await post('/api/library/import-paths', { roots: [dirA, dirB, dirC], mode: 'link' });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  const waitLibrary = async check => {
    const started = Date.now();
    for (;;) {
      const library = await (await fetch(new URL('/api/library', origin))).json();
      const value = await check(library);
      if (value) return value;
      if (Date.now() - started > 15000) throw new Error('等待入库超时');
      await new Promise(resolve => setTimeout(resolve, 120));
    }
  };
  const library = await waitLibrary(list => (list.total >= 3 ? list : null));
  assert.equal(library.items.length, 3);

  const first = await (await fetch(new URL('/api/library/health', origin))).json();
  assert.equal(first.summary.total, 3);
  assert.equal(first.summary.available, 3);
  assert.equal(first.summary.missing, 0);
  assert.equal(first.summary.duplicateGroups, 1, '同名两本应归为一个重复组');
  assert.equal(first.summary.duplicateItems, 2);
  assert.equal(first.summary.sameFormatGroups, 1);
  assert.equal(first.duplicates[0].count, 2);
  assert.deepEqual(first.duplicates[0].formats, ['TXT']);
  const txtBytes = (await Promise.all(['dirA', 'dirB', 'dirC'].map(async dir => (await import('node:fs/promises')).stat(path.join(dataDir, dir, dir === 'dirC' ? '失效书.txt' : '重复书.txt'))))).reduce((sum, info) => sum + info.size, 0);
  assert.equal(first.summary.storageBytes, txtBytes);
  assert.equal(first.storage.byFormat[0].format, 'TXT');
  assert.equal(first.storage.byFormat[0].count, 3);
  const cache = Object.fromEntries(first.storage.caches.map(item => [item.id, item]));
  assert.equal(cache['cover-cache'].bytes, 1024);
  assert.equal(cache['cover-cache'].files, 1);
  assert.equal(cache['fulltext'].bytes, 2048);
  assert.equal(cache['import-uploads'].bytes, 512);
  assert.equal(first.summary.cacheBytes, 1024 + 2048 + 512);
  assert.equal(cache['cover-cache'].clearable, true);

  // 失效文件：移除磁盘文件后体检应发现，重定位到新目录后恢复可用
  await rm(path.join(dirC, '失效书.txt'));
  const missing = await (await fetch(new URL('/api/library/health', origin))).json();
  assert.equal(missing.summary.missing, 1);
  assert.equal(missing.missing[0].title, '失效书');
  assert.equal(missing.missing[0].availability, 'missing');
  assert.equal(missing.missing[0].format, 'TXT');

  // 空目录：无法重定位，返回未解决列表
  const emptyDir = path.join(dataDir, 'empty');
  await mkdir(emptyDir, { recursive: true });
  const unresolved = await post('/api/library/health/relink', { directory: emptyDir });
  assert.equal(unresolved.status, 200);
  assert.equal(unresolved.data.updated.length, 0);
  assert.equal(unresolved.data.unresolved.length, 1);
  assert.equal(unresolved.data.unresolved[0].title, '失效书');

  // 找到同名合法文件：重新关联
  const moved = path.join(dataDir, 'moved');
  await mkdir(moved, { recursive: true });
  await writeFile(path.join(moved, '失效书.txt'), '这是重新关联后的文件内容，足以通过文本格式校验。\n');
  await writeFile(path.join(moved, '其他书.txt'), '无关文件，不应被关联。\n');
  const relinked = await post('/api/library/health/relink', { directory: moved });
  assert.equal(relinked.status, 200);
  assert.equal(relinked.data.updated.length, 1);
  assert.equal(relinked.data.updated[0].title, '失效书');
  assert.equal(relinked.data.updated[0].filename, '失效书.txt');
  assert.equal(relinked.data.unresolved.length, 0);
  const afterRelink = await (await fetch(new URL('/api/library/health', origin))).json();
  assert.equal(afterRelink.summary.missing, 0);
  assert.equal(afterRelink.summary.available, 3);
  const listAfter = await (await fetch(new URL('/api/library', origin))).json();
  const repaired = listAfter.items.find(item => item.title === '失效书');
  assert.equal(repaired.availability, 'available');

  // 非法目录与空选择
  const badDir = await post('/api/library/health/relink', { directory: path.join(dataDir, 'no-such-dir') });
  assert.equal(badDir.status, 400);
  assert.match(badDir.data.error, /找不到所选文件夹/);
  const noTargets = await post('/api/library/health/clear-caches', { targets: [] });
  assert.equal(noTargets.status, 400);
  assert.match(noTargets.data.error, /请选择要清理的缓存/);
  const unknownTarget = await post('/api/library/health/clear-caches', { targets: ['../outside'] });
  assert.equal(unknownTarget.status, 400, '只允许清理白名单缓存目录');

  // 清理缓存：只删除所选白名单目录，不动书库与其它文件
  const cleared = await post('/api/library/health/clear-caches', { targets: ['cover-cache', 'fulltext'] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.data.cleared, ['cover-cache', 'fulltext']);
  assert.equal(cleared.data.freedBytes, 3072);
  assert.equal(cleared.data.deletedFiles, 2);
  const cachedAfter = await directoryUsage(path.join(dataDir, 'cover-cache'));
  assert.equal(cachedAfter.exists, false);
  const keepAfter = await directoryUsage(path.join(dataDir, 'import-uploads'));
  assert.equal(keepAfter.bytes, 512, '未选中的缓存应保留');
  assert.equal(await (await import('node:fs/promises')).readFile(path.join(dataDir, 'not-a-cache.txt'), 'utf8'), 'keep me');
  const finalReport = await (await fetch(new URL('/api/library/health', origin))).json();
  assert.equal(finalReport.summary.cacheBytes, 512);
  assert.equal(finalReport.summary.available, 3);
});
