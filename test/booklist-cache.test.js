import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBooklistCache } from '../src/booklist-cache.js';
import { startLibrary } from '../src/server.js';

const post = (origin, route, input) => fetch(new URL(route, origin), {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(input),
});

test('booklist cache persists search/detail entries, honours ttl and prunes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-blcache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = createBooklistCache({ dataDir: dir, searchTtl: 60_000, detailTtl: 60_000 });
  assert.equal(await cache.getSearch('a'), null);
  await cache.setSearch('a', { booklists: [{ title: 'A' }] });
  await cache.setDetail('https://demo.example/booklist/1/a/x.html', { title: 'Detail', at: 1, books: [{ id: '/book/1/x', title: '书' }] });
  assert.deepEqual(await cache.getSearch('a'), { booklists: [{ title: 'A' }] });
  assert.equal((await cache.getDetail('https://demo.example/booklist/1/a/x.html')).title, 'Detail');
  // 重新加载后仍可读取
  const reloaded = createBooklistCache({ dataDir: dir, searchTtl: 5000, detailTtl: 5000 });
  assert.equal((await reloaded.getSearch('a')).booklists[0].title, 'A');
  assert.equal((await reloaded.getDetail('https://demo.example/booklist/1/a/x.html')).title, 'Detail');
  // TTL 过期
  await delay(70);
  const expired = createBooklistCache({ dataDir: dir, searchTtl: 30, detailTtl: 40 });
  assert.equal(await expired.getSearch('a'), null);
  assert.equal(await expired.getDetail('https://demo.example/booklist/1/a/x.html'), null, '默认不返回过期详情');
  assert.equal((await expired.getDetail('https://demo.example/booklist/1/a/x.html', { allowStale: true })).title, 'Detail', '允许过期回退');
  // 清理
  await expired.clear();
  assert.equal((await expired.getSearch('a')), null);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'booklist-cache.json'), 'utf8')), { version: 1, search: {}, details: {} });
});

test('booklist search and detail caches serve disk results and support forced refresh', async t => {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'booknest-blcache-server-'));
  let service;
  t.after(async () => {
    await service?.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
  });
  service = await startLibrary({ demo: true, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  let origin = service.origin;
  const first = await (await post(origin, '/api/booklists/search', { query: '科学' })).json();
  const realListTitle = first.booklists[0].title;
  assert.match(realListTitle, /科学/);
  assert.equal(first.cached, undefined);
  const cacheFile = path.join(dataDir, 'booklist-cache.json');
  let cached = JSON.parse(await readFile(cacheFile, 'utf8'));
  const searchKeys = Object.keys(cached.search);
  assert.equal(searchKeys.length, 1, '搜索结果应写入磁盘缓存');
  const second = await (await post(origin, '/api/booklists/search', { query: '科学' })).json();
  assert.equal(second.cached, true, '同进程重复搜索应命中内存缓存');
  assert.equal(second.booklists[0].title, realListTitle);

  // 打开书单后详情写入磁盘缓存
  const url = first.booklists[0].url;
  const detail = await (await post(origin, '/api/booklists/books', { url })).json();
  cached = JSON.parse(await readFile(cacheFile, 'utf8'));
  assert.ok(cached.details[url], '书单详情应写入磁盘缓存');
  assert.equal(cached.details[url].entry.title, detail.booklist.title);

  // 重启服务：修改磁盘缓存的内容，确认重启后搜索与书单详情确实来自磁盘缓存
  cached.search[searchKeys[0]].value.booklists[0].title = '缓存书单标题';
  cached.details[url].entry.title = '磁盘缓存书单';
  await writeFile(cacheFile, JSON.stringify(cached));
  await service.close();
  service = await startLibrary({ demo: true, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  origin = service.origin;
  const fromDiskSearch = await (await post(origin, '/api/booklists/search', { query: '科学' })).json();
  assert.equal(fromDiskSearch.cached, true);
  assert.equal(fromDiskSearch.booklists[0].title, '缓存书单标题', '重启后应命中磁盘搜索缓存');
  const forcedSearch = await (await post(origin, '/api/booklists/search', { query: '科学', refresh: true })).json();
  assert.equal(forcedSearch.cached, undefined);
  assert.equal(forcedSearch.booklists[0].title, realListTitle, '强制刷新应跳过缓存重新读取');
  cached = JSON.parse(await readFile(cacheFile, 'utf8'));
  assert.equal(cached.search[searchKeys[0]].value.booklists[0].title, realListTitle, '强制刷新后缓存应更新');
  const fromDisk = await (await post(origin, '/api/booklists/books', { url, statusOnly: true })).json();
  assert.equal(fromDisk.booklist.title, '磁盘缓存书单', '重启后 statusOnly 应复用磁盘缓存');
  assert.equal(fromDisk.books.length, detail.books.length);
  const normal = await (await post(origin, '/api/booklists/books', { url })).json();
  assert.equal(normal.booklist.title, '磁盘缓存书单', '未过期详情缓存应直接复用');
  const refreshed = await (await post(origin, '/api/booklists/books', { url, refresh: true })).json();
  assert.equal(refreshed.booklist.title, detail.booklist.title, 'refresh 应忽略缓存重新读取');
  cached = JSON.parse(await readFile(cacheFile, 'utf8'));
  assert.equal(cached.details[url].entry.title, detail.booklist.title, '刷新后应更新磁盘缓存');
});

test('themed booklist owned check can require the same format and downloads respect it', async t => {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'booknest-blformat-'));
  const bookId = randomUUID();
  const textPath = path.join(dataDir, '已有.txt');
  let service;
  t.after(async () => {
    await service?.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
  });
  await mkdir(dataDir, { recursive: true });
  await writeFile(textPath, '这是一本用于测试同格式查重的已有书籍文本。\n');
  // 书库中已有第 1 本演示书（PDF 版本）的 TXT 版本：任意格式算已有，但同格式不算
  await writeFile(path.join(dataDir, 'local-library.json'), JSON.stringify({
    version: 1,
    entries: [{
      id: bookId, file: textPath, filename: '已有.txt', title: '已有 TXT', author: '某作者', format: 'TXT',
      year: '2020', language: 'zh', completedAt: '2026-01-01T00:00:00.000Z',
      jobs: [], editions: [{ key: 'https://demo.example/book/1', format: 'PDF' }],
    }],
  }));
  service = await startLibrary({ demo: true, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  const search = await (await post(origin, '/api/booklists/search', { query: '科学', refresh: true })).json();
  const url = search.booklists[0].url;

  // 默认任意格式算已有：书库中的 TXT 版本让同版本的 PDF 也算已有
  const any = await (await post(origin, '/api/booklists/books', { url })).json();
  assert.equal(any.books.length, 9);
  assert.equal(any.booklist.owned, 1);
  assert.equal(any.books[0].owned, true);
  assert.equal(any.books[0].ownedFormat, 'TXT');
  assert.equal(any.books[1].owned, false);

  // 仅同格式算已有：PDF 版本不再算已有
  const same = await (await post(origin, '/api/booklists/books', { url, sameFormatOnly: true })).json();
  assert.equal(same.booklist.sameFormatOnly, true);
  assert.equal(same.booklist.owned, 0);
  assert.equal(same.booklist.downloadable, 9);
  assert.equal(same.books[0].owned, false);
  assert.equal(same.books[0].ownedFormat, '');
  const sameStatus = await (await post(origin, '/api/booklists/books', { url, statusOnly: true, sameFormatOnly: true })).json();
  assert.equal(sameStatus.booklist.owned, 0);

  // 下载：默认剔除已有版本；同格式模式下该版本允许下载
  const firstId = any.books[0].id;
  const skipped = await (await post(origin, '/api/booklists/download', { url, ids: [firstId] })).json();
  assert.equal(skipped.added, 0);
  assert.equal(skipped.skippedLibrary, 1);
  assert.match(skipped.message, /已全部在书库中/);
  const allowed = await (await post(origin, '/api/booklists/download', { url, ids: [firstId], sameFormatOnly: true })).json();
  assert.equal(allowed.sameFormatOnly, true);
  assert.equal(allowed.skippedLibrary, 0);
  assert.equal(allowed.added, 1);
});
