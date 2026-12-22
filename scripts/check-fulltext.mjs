// 书库全文检索回归：服务端检索真实演示书籍、UI 勾选「搜索全文」展示命中并点击定位到阅读器章节、空结果与关闭。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-fulltext-ui-'));
const resultsDir = path.resolve('test-results');
let service, browser;

const post = async (origin, route, body) => {
  const response = await fetch(new URL(route, origin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1', origin }, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.ok, true, `${route} -> ${JSON.stringify(data)}`);
  return data;
};
const waitFor = async (check, timeout = 15000) => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('等待超时');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
const paragraphs = (prefix, count) => Array.from({ length: count }, (_, i) => `<p>${prefix}第 ${i + 1} 段：${'这是用于验证全文检索定位到指定章节与偏移的正文内容。'.repeat(2)}</p>`).join('');
const mockBook = id => ({
  id, kind: 'chapters', format: 'TXT', title: '阅读器测试书', author: '测试作者', language: 'zh',
  chapters: [
    { index: 0, title: '第一章 起点', html: `<section class="chapter" id="ch1"><h1>第一章 起点</h1>${paragraphs('第一章', 20)}</section>` },
    { index: 1, title: '第二章 转折', html: `<section class="chapter" id="ch2"><h1>第二章 转折</h1>${paragraphs('第二章', 40)}</section>` },
  ],
  toc: [
    { title: '第一章 起点', depth: 1, chapter: 0, anchor: '' },
    { title: '第二章 转折', depth: 1, chapter: 1, anchor: '' },
  ],
});

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, version: '1.1.18', defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;

  const search = await post(origin, '/api/booklists/search', { query: '科学', order: 'popular', page: 1 });
  const listUrl = search.booklists[0].url;
  const opened = await post(origin, '/api/booklists/books', { url: listUrl });
  await post(origin, '/api/booklists/download', { url: listUrl, ids: [opened.books[0].id] });
  await waitFor(async () => {
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return state.queue.jobs.some(job => job.status === 'completed') && library.total >= 1;
  });
  const libraryData = await (await fetch(new URL('/api/library', origin))).json();
  const bookId = libraryData.items[0].id;
  const bookTitle = libraryData.items[0].title;

  // 1) 服务端全文检索真实演示书籍（演示占位文本包含书名）
  const apiResult = await (await fetch(new URL(`/api/library/fulltext?q=${encodeURIComponent(bookTitle)}`, origin))).json();
  assert.equal(apiResult.query, bookTitle);
  assert.ok(apiResult.total >= 1, `应检索到演示书籍正文中的书名，实际 ${JSON.stringify(apiResult)}`);
  assert.equal(apiResult.scanned >= 1, true);
  assert.equal(apiResult.hits[0].bookId, bookId);
  assert.equal(apiResult.hits[0].match, bookTitle);
  assert.equal(apiResult.books[0].id, bookId);
  const emptyResponse = await fetch(new URL('/api/library/fulltext?q=', origin));
  assert.equal(emptyResponse.status, 400);
  assert.match((await emptyResponse.json()).error, /请输入要搜索的内容/);
  const noHit = await (await fetch(new URL('/api/library/fulltext?q=zzzz-不存在的词', origin))).json();
  assert.equal(noHit.total, 0);
  assert.deepEqual(noHit.hits, []);

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (text.includes('ERR_ABORTED') || text.includes('status of 400')) return;
    pageErrors.push(text.slice(0, 200));
  });
  await page.route('**/api/reader/book/*', async route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: mockBook(id) });
  });
  let mode = 'hit';
  await page.route('**/api/library/fulltext*', async route => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('q') || '';
    if (mode === 'empty' || query.includes('不存在')) {
      return route.fulfill({ json: { query, total: 0, truncated: false, scanned: 1, hits: [], books: [] } });
    }
    return route.fulfill({ json: {
      query, total: 1, truncated: false, scanned: 1,
      books: [{ id: bookId, title: bookTitle, author: '测试作者', format: 'TXT', count: 1 }],
      hits: [{
        bookId, bookTitle, bookAuthor: '测试作者', format: 'TXT', chapter: 1, chapterTitle: '第二章 转折',
        offset: 900, end: 903, before: '这里是命中位置之前的内容片段', match: '关键词', after: '这里是命中位置之后的内容片段',
      }],
    } });
  });
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  assert.equal(await page.locator('#library-fulltext-toggle').isChecked(), false, '默认不开启全文检索');
  assert.equal(await page.locator('#library-fulltext-panel').isVisible(), false);

  // 2) 勾选搜索全文并输入关键词：展示命中片段
  await page.locator('#library-fulltext-toggle').check();
  await page.locator('#local-library-query').fill('关键词');
  await page.locator('#library-fulltext-panel:not([hidden])').waitFor();
  await page.locator('.library-fulltext-hit').first().waitFor();
  assert.match(await page.locator('#library-fulltext-title').textContent(), /全文搜索「关键词」/);
  assert.match(await page.locator('#library-fulltext-meta').textContent(), /找到 1 处/);
  const hitText = await page.locator('.library-fulltext-hit').first().innerText();
  assert.match(hitText, /第二章 转折/);
  assert.match(hitText, /关键词/);
  assert.equal(await page.locator('.library-fulltext-hit mark').first().textContent(), '关键词');
  assert.match(await page.locator('.library-fulltext-hit span').first().textContent(), /命中位置之前/);
  await page.screenshot({ path: path.join(resultsDir, 'library-fulltext.png') });

  // 3) 点击命中结果：打开阅读器并定位到对应章节与偏移
  await page.locator('.library-fulltext-hit').first().click();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第二章 转折'));
  await page.waitForTimeout(300);
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第二章 转折/, '应跳转到命中结果所在章节');
  const positionText = await page.locator('#reader-position-text').textContent();
  const pageMatch = /^第 (\d+) \/ (\d+) 页$/.exec(positionText.trim());
  assert.ok(pageMatch && Number(pageMatch[1]) > 1, `应按命中偏移定位到章节内较后的页面，实际 ${positionText}`);
  assert.match(await page.locator('#reader-toast').textContent(), /已定位到第 2 章 · 搜索结果/);
  await page.screenshot({ path: path.join(resultsDir, 'reader-fulltext-jump.png') });
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(400);

  // 4) 无结果提示
  mode = 'empty';
  await page.locator('#local-library-query').fill('不存在的内容');
  await page.locator('.library-fulltext-empty').waitFor();
  assert.match(await page.locator('.library-fulltext-empty').textContent(), /没有在正文中找到/);
  assert.match(await page.locator('#library-fulltext-meta').textContent(), /找到 0 处/);

  // 5) 关闭面板与取消勾选
  await page.locator('#library-fulltext-close').click();
  await page.locator('#library-fulltext-panel').waitFor({ state: 'hidden' });
  mode = 'hit';
  await page.locator('#local-library-query').fill('关键词');
  await page.locator('#library-fulltext-panel:not([hidden])').waitFor();
  await page.locator('#library-fulltext-toggle').uncheck();
  await page.locator('#library-fulltext-panel').waitFor({ state: 'hidden' });

  assert.deepEqual(pageErrors, []);
  console.log('check-fulltext OK：服务端全文检索真实演示书籍（命中/空查询/无结果）、UI 勾选搜索全文、命中片段与高亮、点击命中跳转阅读器章节与偏移、无结果提示、关闭面板与取消勾选');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
