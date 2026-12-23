import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startLibrary } from '../src/server.js';

async function fixture() {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'booknest-themed-'));
  return {
    options: { demo: true, dataDir, defaultDirectory: path.join(dataDir, 'books') },
    async remove() {
      assert.equal(path.dirname(await realpath(dataDir)), temp);
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

function post(origin, route, input) {
  return fetch(new URL(route, origin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(input),
  });
}

async function waitFor(check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时');
    await new Promise(resolve => setTimeout(resolve, 80));
  }
}

test('themed booklists: search, read, one-click download skips books already in the library', { timeout: 25000 }, async t => {
  const { options, remove } = await fixture();
  let service;
  try {
    service = await startLibrary(options);
    const origin = service.origin;

    const search = await (await post(origin, '/api/booklists/search', { query: '科学' })).json();
    assert.equal(search.booklists.length, 1);
    assert.match(search.booklists[0].title, /科学/);
    const url = search.booklists[0].url;

    // 打开书单：读取全部书籍（演示书单固定 9 本），初始书库为空
    const opened = await (await post(origin, '/api/booklists/books', { url })).json();
    assert.equal(opened.books.length, 9);
    assert.equal(opened.booklist.total, 9);
    assert.equal(opened.booklist.owned, 0);
    assert.equal(opened.booklist.downloadable, 9);
    assert.deepEqual(opened.books.map(book => book.order), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(opened.books.every(book => book.owned === false && book.queueState === ''), true);

    // 先单独下载第 1 本，等它完成并进入书库
    const first = opened.books[0];
    const single = await (await post(origin, '/api/booklists/download', { url, ids: [first.id] })).json();
    assert.equal(single.added, 1);
    assert.equal(single.skippedLibrary, 0);
    await waitFor(async () => {
      const state = await (await fetch(new URL('/api/state', origin))).json();
      const library = await (await fetch(new URL('/api/library', origin))).json();
      return state.queue.jobs.some(job => job.book.url === first.url && job.status === 'completed') && library.total === 1;
    });

    // 再次打开（statusOnly 用缓存）：第 1 本标记为书库已有，可下载剩 8 本
    const refreshed = await (await post(origin, '/api/booklists/books', { url, statusOnly: true })).json();
    assert.equal(refreshed.booklist.owned, 1);
    assert.equal(refreshed.booklist.downloadable, 8);
    assert.equal(refreshed.books[0].owned, true);
    assert.ok(refreshed.books[0].ownedFormat);
    assert.equal(refreshed.books[1].owned, false);

    // 一键下载整张书单（不传 ids）：书库已有的一本被自动剔除，其余按书单顺序入队
    const all = await (await post(origin, '/api/booklists/download', { url })).json();
    assert.equal(all.total, 9);
    assert.equal(all.skippedLibrary, 1);
    assert.equal(all.added, 8);
    assert.equal(all.skippedQueue, 0);
    await waitFor(async () => {
      const state = await (await fetch(new URL('/api/state', origin))).json();
      const completed = state.queue.jobs.filter(job => job.status === 'completed');
      return completed.length === 9;
    });
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const urls = state.queue.jobs.map(job => job.book.url);
    assert.equal(urls.length, 9);
    assert.equal(new Set(urls).size, 9, '书库已有的书不应生成新的下载任务');
    assert.deepEqual(urls, [first.url, ...opened.books.slice(1).map(book => book.url)]);

    // 全部已在书库：再次一键下载不再新增任务
    const library = await waitFor(async () => {
      const list = await (await fetch(new URL('/api/library', origin))).json();
      return list.total === 9 ? list : null;
    });
    assert.equal(library.total, 9);
    const again = await (await post(origin, '/api/booklists/download', { url })).json();
    assert.equal(again.added, 0);
    assert.equal(again.skippedLibrary, 9);
    assert.match(again.message, /已全部在书库中/);
    const finalState = await (await fetch(new URL('/api/state', origin))).json();
    assert.equal(finalState.queue.jobs.length, 9);
  } finally {
    await service?.close();
    await remove();
  }
});

test('themed booklists: invalid requests are rejected without touching the queue', { timeout: 12000 }, async t => {
  const { options, remove } = await fixture();
  let service;
  try {
    service = await startLibrary(options);
    const origin = service.origin;
    const search = await (await post(origin, '/api/booklists/search', { query: '', order: 'not-an-order', page: 'abc' })).json();
    assert.equal(search.page, 1);
    assert.ok(Array.isArray(search.booklists));
    const badSearch = await fetch(new URL('/api/booklists/search', origin), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: '{bad json',
    });
    assert.equal(badSearch.status, 400);

    const badUrl = await post(origin, '/api/booklists/books', { url: 'https://evil.example/booklist/1/abc/x.html' });
    assert.equal(badUrl.status, 400);
    assert.match((await badUrl.json()).error, /书单链接/);

    const good = (await search.booklists[0]).url;
    const statusOnlyMiss = await post(origin, '/api/booklists/books', { url: good, statusOnly: true });
    assert.equal(statusOnlyMiss.status, 400);
    const missing = await post(origin, '/api/booklists/download', { url: good, ids: ['/book/999/not-in-list'] });
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).error, /不在当前书单/);
    const empty = await post(origin, '/api/booklists/download', { url: good, ids: [] });
    assert.equal(empty.status, 400);
    const state = await (await fetch(new URL('/api/state', origin))).json();
    assert.equal(state.queue.jobs.length, 0);
  } finally {
    await service?.close();
    await remove();
  }
});
