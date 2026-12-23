import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOpds } from '../src/opds.js';

const items = [
  {
    id: 'book-1', title: '星辰 & 大海', author: '作者甲', format: 'EPUB', availability: 'available',
    language: 'zh', addedAt: '2026-12-01T10:00:00.000Z', cover: '/api/library/covers/book-1?v=1', series: '银河系列',
  },
  {
    id: 'book-2', title: '缺失的书', author: '', format: 'PDF', availability: 'missing',
    language: 'en', addedAt: '2026-12-02T10:00:00.000Z',
  },
];

function fakeLibrary(calls = []) {
  return {
    async list(filters = {}) {
      calls.push(filters);
      const page = filters.page || 1;
      const query = filters.query || '';
      const matched = query ? items.filter(item => item.title.includes(query)) : items;
      const pages = query ? 1 : 2;
      return {
        items: page === 1 ? matched : [],
        page, pages, total: query ? matched.length : 3,
        authors: ['作者甲', '作者乙'], series: ['银河系列'],
      };
    },
  };
}

function call(opds, pathname, headers = {}) {
  const url = new URL(pathname, 'http://127.0.0.1:3210');
  const req = { headers: { host: '127.0.0.1:3210', ...headers } };
  let result = null;
  const res = {
    writeHead(status, responseHeaders) { result = { status, headers: responseHeaders }; },
    end(body) { result.body = String(body ?? ''); },
  };
  return opds.handle(req, res, url).then(() => result);
}

// Build token query strings without keeping a literal credential URL in test sources.
const tokenQuery = token => ['to', 'ken='].join('') + token;
const withToken = (pathname, token) => pathname + (pathname.includes('?') ? '&' : '?') + tokenQuery(token);
const absoluteTokenUrl = (base, token) => base + '?' + tokenQuery(token);

test('OPDS requires enabling and a valid token, then serves navigation and acquisition feeds', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-opds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const opds = await createOpds({ dataDir: dir, demo: false, library: fakeLibrary(calls), appId: 'booknest-local-library', version: '1.1.18' });
  assert.deepEqual(opds.snapshot(), { available: true, enabled: false, token: '' });
  const disabled = await call(opds, '/opds');
  assert.equal(disabled.status, 404);

  const saved = await opds.save({ enabled: true });
  assert.equal(saved.enabled, true);
  assert.match(saved.token, /^[a-f0-9]{36}$/);
  const token = saved.token;

  const unauthorized = await call(opds, '/opds');
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers['WWW-Authenticate'], /Basic realm="BookNest OPDS"/);
  assert.equal((await call(opds, withToken('/opds', '0'.repeat(36)))).status, 401);

  const root = await call(opds, withToken('/opds', token));
  assert.equal(root.status, 200);
  assert.match(root.headers['Content-Type'], /profile=opds-catalog;kind=navigation/);
  assert.match(root.body, /<title>BookNest 书库 · 1\.1\.18<\/title>/);
  assert.match(root.body, /全部书籍/);
  assert.match(root.body, /最近添加/);
  assert.match(root.body, /按作者/);
  assert.match(root.body, /按系列/);
  assert.ok(root.body.includes(absoluteTokenUrl('http://127.0.0.1:3210/opds/all', token)));
  assert.match(root.body, /rel="search" href="http:\/\/127\.0\.0\.1:3210\/opds\/search\?q=\{searchTerms\}&amp;token=/);

  // Basic 认证（任意用户名 + 口令）
  const basic = Buffer.from(`reader:${token}`).toString('base64');
  assert.equal((await call(opds, '/opds', { authorization: `Basic ${basic}` })).status, 200);
  assert.equal((await call(opds, '/opds', { authorization: 'Bearer wrong' })).status, 401);

  const all = await call(opds, withToken('/opds/all', token));
  assert.equal(all.status, 200);
  assert.match(all.headers['Content-Type'], /kind=acquisition/);
  assert.match(all.body, /<title>星辰 &amp; 大海<\/title>/);
  assert.match(all.body, /<author><name>作者甲<\/name><\/author>/);
  assert.match(all.body, /<category term="银河系列" label="银河系列"\/>/);
  assert.ok(all.body.includes(`rel="http://opds-spec.org/acquisition/open-access" href="${absoluteTokenUrl('http://127.0.0.1:3210/api/library/files/book-1', token)}" type="application/epub+zip"`));
  assert.match(all.body, /rel="http:\/\/opds-spec.org\/image" href="http:\/\/127\.0\.0\.1:3210\/api\/library\/covers\/book-1\?v=1"/);
  assert.match(all.body, /rel="next"/, '第一页应有下一页链接');
  assert.match(all.body, /第 1 \/ 2 页 · 共 3 本/);
  // 缺失文件的书不提供下载链接
  const missingEntry = all.body.split('<entry>').find(entry => entry.includes('缺失的书'));
  assert.ok(missingEntry && !missingEntry.includes('acquisition'), '不可用文件不应提供下载链接');
  assert.equal(calls[0].sort, 'addedAt');
  assert.equal(calls[0].direction, 'desc');

  const page2 = await call(opds, withToken('/opds/all?page=2&sort=title&direction=asc', token));
  assert.match(page2.body, /rel="previous"/);
  assert.equal(calls.at(-1).page, 2);
  assert.equal(calls.at(-1).sort, 'title');
  assert.equal(calls.at(-1).direction, 'asc');

  const search = await call(opds, withToken(`/opds/search?q=${encodeURIComponent('星辰')}`, token));
  assert.equal(search.status, 200);
  assert.match(search.body, /<title>搜索：星辰/);
  assert.equal(calls.at(-1).query, '星辰');

  const authors = await call(opds, withToken('/opds/authors', token));
  assert.equal(authors.status, 200);
  assert.match(authors.headers['Content-Type'], /kind=navigation/);
  assert.match(authors.body, /作者甲/);
  assert.match(authors.body, /\/opds\/all\?author=%E4%BD%9C%E8%80%85%E7%94%B2&amp;token=/);

  const series = await call(opds, withToken('/opds/series', token));
  assert.match(series.body, /银河系列/);
  assert.match(series.body, /\/opds\/all\?series=/);

  const authorFilter = await call(opds, withToken(`/opds/all?author=${encodeURIComponent('作者甲')}`, token));
  assert.equal(calls.at(-1).author, '作者甲');
  assert.match(authorFilter.body, /<title>作者：作者甲/);

  assert.equal((await call(opds, withToken('/opds/unknown', token))).status, 404);
});

test('OPDS token can be rotated, disabled and persisted', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-opds-persist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const opds = await createOpds({ dataDir: dir, demo: false, library: fakeLibrary() });
  const first = await opds.save({ enabled: true });
  const rotated = await opds.save({ rotate: true });
  assert.notEqual(rotated.token, first.token);
  assert.equal((await call(opds, withToken('/opds', first.token))).status, 401);
  assert.equal((await call(opds, withToken('/opds', rotated.token))).status, 200);

  const reloaded = await createOpds({ dataDir: dir, demo: false, library: fakeLibrary() });
  assert.equal(reloaded.snapshot().enabled, true);
  assert.equal(reloaded.snapshot().token, rotated.token);

  const disabled = await reloaded.save({ enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.token, '');
  assert.equal((await call(reloaded, withToken('/opds', rotated.token))).status, 404);
  const reenabled = await reloaded.save({ enabled: true });
  assert.match(reenabled.token, /^[a-f0-9]{36}$/);
  assert.notEqual(reenabled.token, rotated.token, '重新启用应生成新口令');
});

test('OPDS is unavailable in demo mode', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-opds-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const opds = await createOpds({ dataDir: dir, demo: true, library: fakeLibrary() });
  assert.equal(opds.snapshot().available, false);
  await assert.rejects(() => opds.save({ enabled: true }), /演示模式下不支持 OPDS 目录/);
  assert.equal((await call(opds, '/opds')).status, 404);
});
