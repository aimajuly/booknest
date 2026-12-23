// P0 UI 回归：标签/智能书架、元数据编辑与作者/系列筛选、笔记导出与全局笔记页、阅读位置文本锚点。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-p0-ui-'));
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
const parsePage = text => {
  const match = /^第 (\d+) \/ (\d+) 页$/.exec(text.trim());
  assert.ok(match, `页码文本格式应为「第 x / y 页」，实际：${text}`);
  return { page: Number(match[1]), pages: Number(match[2]) };
};

const paragraphs = (prefix, count) => Array.from({ length: count }, (_, i) => `<p>${prefix}第 ${i + 1} 段：${'这是用于验证标签、元数据、笔记导出与阅读位置锚点的正文内容。'.repeat(2)}</p>`).join('');
const mockBook = id => ({
  id, kind: 'chapters', format: 'TXT', title: '阅读器测试书', author: '测试作者', language: 'zh',
  chapters: [
    { index: 0, title: '第一章 起点', html: `<section class="chapter" id="ch1"><h1>第一章 起点</h1>${paragraphs('第一章', 36)}</section>` },
    { index: 1, title: '第二章 转折', html: `<section class="chapter" id="ch2"><h1>第二章 转折</h1>${paragraphs('第二章', 30)}</section>` },
  ],
  toc: [
    { title: '第一章 起点', depth: 1, chapter: 0, anchor: '' },
    { title: '第二章 转折', depth: 1, chapter: 1, anchor: '' },
  ],
});

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;

  // 预置一本可阅读的演示书籍
  const search = await post(origin, '/api/booklists/search', { query: '科学', order: 'popular', page: 1 });
  const listUrl = search.booklists[0].url;
  const opened = await post(origin, '/api/booklists/books', { url: listUrl });
  await post(origin, '/api/booklists/download', { url: listUrl, ids: [opened.books[0].id] });
  let libraryItem;
  await waitFor(async () => {
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const library = await (await fetch(new URL('/api/library?page=1', origin))).json();
    libraryItem = library.items?.[0];
    return state.queue.jobs.some(job => job.status === 'completed') && library.total >= 1;
  });
  const bookId = libraryItem.id;
  const initialTitle = libraryItem.title;

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('ERR_ABORTED')) pageErrors.push(message.text().slice(0, 200)); });
  await page.route('**/api/reader/book/*', async route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: mockBook(id) });
  });
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();

  const openDetails = async () => {
    await page.locator('.library-cover-tile .library-cover-open').first().click();
    await page.locator('#library-book-dialog[open]').waitFor();
  };
  const closeDetails = async () => {
    await page.locator('#library-book-dialog form button[type="submit"]').click();
    await page.locator('#library-book-dialog').waitFor({ state: 'hidden' });
  };
  const submitLibrary = async () => {
    await page.locator('#local-library-search button[type="submit"]').click();
  };
  const resetFilters = async () => {
    if (await page.locator('#library-filters').isHidden()) await page.locator('#library-filters-toggle').click();
    await page.locator('#library-reset').click();
    await page.locator('#library-filters-toggle').click();
    await page.locator('#library-filters').waitFor({ state: 'hidden' });
    await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  };

  // 1) 标签：详情编辑、标签筛选、批量添加标签
  await openDetails();
  await page.locator('#library-book-details [data-library-action="edit-tags"]').click();
  await page.locator('#library-tags-dialog[open]').waitFor();
  await page.locator('#library-tags-input').fill('哲学，待读');
  await page.locator('#library-tags-save').click();
  await page.locator('#library-tags-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelectorAll('#library-book-details .library-tag-chip').length === 2);
  let reading = await page.evaluate(async id => (await (await fetch('/api/library?page=1')).json()).items.find(item => item.id === id)?.reading, bookId);
  assert.deepEqual(reading.tags, ['哲学', '待读']);
  await page.screenshot({ path: path.join(resultsDir, 'p0-library-tags.png') });
  await closeDetails();

  await page.locator('#library-filters-toggle').click();
  await page.locator('#library-filters').waitFor();
  await page.locator('[data-library-filter="tag"]').selectOption('哲学');
  await submitLibrary();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  assert.equal(await page.locator('.library-cover-tile').count(), 1, '标签筛选应匹配书籍');
  await page.locator('[data-library-filter="tag"]').selectOption('');
  await submitLibrary();
  await page.locator('#library-filters-toggle').click();

  // 批量添加标签
  await page.locator('#library-select').click();
  await page.locator('#library-batch:not([hidden])').waitFor();
  await page.locator('[data-batch-book="all"]').click();
  await page.waitForFunction(() => document.querySelector('#library-selected-count')?.textContent.includes('1 本'));
  await page.locator('[data-batch-book="tags"]').click();
  await page.locator('#library-tags-dialog[open]').waitFor();
  await page.locator('#library-tags-input').fill('重点');
  await page.locator('#library-tags-add').click();
  await page.locator('#library-tags-dialog').waitFor({ state: 'hidden' });
  await waitFor(async () => {
    const item = await page.evaluate(async id => (await (await fetch('/api/library?page=1')).json()).items.find(entry => entry.id === id), bookId);
    return item?.reading?.tags?.includes('重点');
  });
  await page.locator('#library-select').click();
  await page.locator('#library-batch').waitFor({ state: 'hidden' });

  // 2) 智能书架：保存当前筛选、应用、删除
  await page.locator('#library-filters-toggle').click();
  await page.locator('[data-library-filter="tag"]').selectOption('哲学');
  await submitLibrary();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  await page.locator('#library-shelf-save').click();
  await page.locator('#library-shelf-dialog[open]').waitFor();
  await page.locator('#library-shelf-name').fill('哲学书架');
  await page.locator('#library-shelf-confirm').click();
  await page.locator('#library-shelf-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => [...document.querySelectorAll('#library-shelf-select option')].some(option => option.textContent === '哲学书架'));
  const shelfId = await page.locator('#library-shelf-select').inputValue();
  assert.ok(shelfId, '保存后应选中新智能书架');
  const shelves = await (await fetch(new URL('/api/library/shelves', origin))).json();
  assert.equal(shelves.shelves.length, 1);
  assert.equal(shelves.shelves[0].criteria.tag, '哲学');
  // 手动清空筛选后，从智能书架恢复
  await page.locator('[data-library-filter="tag"]').selectOption('');
  await submitLibrary();
  await page.locator('#library-filters-toggle').click();
  await page.locator('#library-shelf-select').selectOption(shelfId);
  await page.waitForFunction(() => document.querySelector('[data-library-filter="tag"]')?.value === '哲学');
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  await page.screenshot({ path: path.join(resultsDir, 'p0-library-shelves.png') });
  await page.locator('#library-shelf-delete').click();
  await page.locator('#confirm-dialog[open] [data-confirm-ok]').click();
  await page.waitForFunction(() => document.querySelectorAll('#library-shelf-select option').length === 1);
  await resetFilters();

  // 3) 元数据编辑与作者/系列筛选
  await openDetails();
  await page.locator('#library-book-details [data-library-action="edit-metadata"]').click();
  await page.locator('#library-metadata-dialog[open]').waitFor();
  await page.locator('#library-metadata-title-input').fill(initialTitle);
  await page.locator('#library-metadata-author').fill('测试作者');
  await page.locator('#library-metadata-series').fill('测试系列');
  await page.locator('#library-metadata-series-index').fill('1');
  await page.locator('#library-metadata-publisher').fill('测试出版社');
  await page.locator('#library-metadata-year').fill('2024');
  await page.locator('#library-metadata-language').fill('chinese');
  await page.locator('#library-metadata-isbn').fill('9787532762812');
  await page.locator('#library-metadata-description').fill('这是一段测试简介。');
  await page.locator('#library-metadata-form button[type="submit"]').click();
  await page.locator('#library-metadata-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#library-book-details')?.textContent.includes('这是一段测试简介。'));
  assert.match(await page.locator('#library-book-details').innerText(), /系列：测试系列/);
  let item = await page.evaluate(async id => (await (await fetch('/api/library?page=1')).json()).items.find(entry => entry.id === id), bookId);
  assert.equal(item.author, '测试作者');
  assert.equal(item.series, '测试系列');
  assert.equal(item.seriesIndex, '1');
  assert.equal(item.publisher, '测试出版社');
  assert.equal(item.year, '2024');
  assert.equal(item.description, '这是一段测试简介。');
  await page.screenshot({ path: path.join(resultsDir, 'p0-library-metadata.png') });
  await closeDetails();

  await page.locator('#library-filters-toggle').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-library-filter="author"] option')].some(option => option.value === '测试作者'));
  await page.locator('[data-library-filter="author"]').selectOption('测试作者');
  await submitLibrary();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  await page.locator('[data-library-filter="author"]').selectOption('');
  await page.locator('[data-library-filter="series"]').selectOption('测试系列');
  await submitLibrary();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  await page.locator('[data-library-filter="series"]').selectOption('');
  await submitLibrary();
  await page.locator('#library-filters-toggle').click();

  // 4) 预置一条第二章的笔记；阅读器内导出 Markdown；全局笔记页筛选、搜索与跳回原文
  await post(origin, '/api/reader/state', {
    bookId,
    notes: [{
      id: 'nt-p0', chapter: 1, chapterTitle: '第二章 转折', start: 2, end: 14,
      text: '第二章 转折', note: 'P0 测试想法', color: 'green', ratio: 0.1, percent: 0.3,
      createdAt: '2026-12-22T06:00:00.000Z', updatedAt: '2026-12-22T06:00:00.000Z',
    }],
  });
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(500);
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('#reader-bookmarks:not([hidden])').waitFor();
  await page.locator('#reader-tab-notes').click();
  await page.locator('#reader-notes-tools:not([hidden])').waitFor();
  await page.locator('#reader-export-format').selectOption('md');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#reader-export-notes').click(),
  ]);
  const exported = await readFile(await download.path(), 'utf8');
  assert.match(exported, /P0 测试想法/);
  assert.match(exported, /第二章 转折/);
  assert.ok(exported.includes(initialTitle), '导出应包含书库中的书名');
  await page.locator('#reader-bookmarks [data-reader-panel-close]').click();
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });

  await page.locator('.nav[data-view="notes"]').click();
  await page.locator('#view-notes:not([hidden])').waitFor();
  await page.locator('.note-card').first().waitFor();
  assert.match(await page.locator('.note-card').first().innerText(), /P0 测试想法/);
  assert.match(await page.locator('.note-card').first().innerText(), /第二章 转折/);
  await page.locator('#notes-color-filter').selectOption('green');
  assert.equal(await page.locator('.note-card').count(), 1);
  await page.locator('#notes-color-filter').selectOption('');
  await page.locator('#notes-search').fill('P0 测试想法');
  assert.equal(await page.locator('.note-card').count(), 1);
  await page.locator('#notes-search').fill('没有这个内容');
  await page.locator('#notes-empty:not([hidden])').waitFor();
  assert.match(await page.locator('#notes-empty').innerText(), /没有符合条件的笔记/);
  await page.locator('#notes-search').fill('');
  await page.locator('#notes-export-format-all').selectOption('csv');
  assert.match(await page.locator('#notes-export-all').getAttribute('href'), /format=csv/);
  await page.screenshot({ path: path.join(resultsDir, 'p0-notes-view.png') });
  await page.locator('.note-card [data-note-open], .note-card .button.small').first().click();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第二章 转折'));
  await page.waitForFunction(() => document.querySelectorAll('#reader-content mark.reader-note-mark').length >= 1);
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });

  // 5) 阅读位置文本锚点：翻页后记录 offset/anchor；改变窗口宽度重开仍回到同一段内容
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第一章 起点'));
  await page.waitForTimeout(200);
  await page.locator('#reader-next').click();
  await page.waitForTimeout(220);
  await page.locator('#reader-next').click();
  await page.waitForTimeout(900);
  let progress = await page.evaluate(async id => (await (await fetch(`/api/reader/state?bookId=${encodeURIComponent(id)}`)).json()).book.progress, bookId);
  assert.ok(Number.isInteger(progress.offset) && progress.offset > 0, '进度应记录章节内字符偏移');
  assert.ok(progress.anchor && progress.anchor.length >= 4, '进度应记录引用片段');
  const anchor = progress.anchor;
  await page.locator('#reader-bookmark-toggle').click();
  await page.waitForFunction(() => document.querySelector('#reader-bookmark-count').textContent === '1');
  const bookmark = await waitFor(async () => page.evaluate(async id => {
    const saved = (await (await fetch(`/api/reader/state?bookId=${encodeURIComponent(id)}`)).json()).book.bookmarks?.[0];
    return saved && Number.isInteger(saved.offset) ? saved : null;
  }, bookId));
  assert.ok(Number.isInteger(bookmark.offset) && bookmark.offset > 0, '书签应记录章节内字符偏移');
  assert.ok(bookmark.anchor && bookmark.anchor.length >= 4, '书签应记录引用片段');
  const beforePage = parsePage(await page.locator('#reader-position-text').textContent()).page;
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 1080, height: 820 });
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(700);
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第一章 起点/);
  const afterPage = parsePage(await page.locator('#reader-position-text').textContent()).page;
  assert.ok(afterPage > 1, `改变窗口宽度后应回到原内容所在页而不是首页（实际第 ${afterPage} 页，之前第 ${beforePage} 页）`);
  const visibleText = await page.evaluate(() => {
    const view = document.querySelector('#reader-viewport').getBoundingClientRect();
    return [...document.querySelectorAll('#reader-content p, #reader-content h1, #reader-content h2')]
      .filter(el => { const r = el.getBoundingClientRect(); return r.right > view.left + 2 && r.left < view.right - 2 && r.bottom > view.top + 2 && r.top < view.bottom - 2; })
      .map(el => el.textContent).join(' ').replace(/\\s+/g, ' ').trim();
  });
  assert.ok(visibleText.includes(anchor.replace(/\\s+/g, ' ').trim().slice(0, 10)), `重开后当前页应包含原锚点文本（anchor=${anchor}，visible=${visibleText.slice(0, 120)}）`);
  await page.screenshot({ path: path.join(resultsDir, 'p0-reader-anchor.png') });
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });

  assert.deepEqual(pageErrors, []);
  console.log('check-p0 OK：标签/批量打标/标签筛选、智能书架保存/应用/删除、元数据编辑/作者系列筛选、笔记导出/全局笔记页筛选搜索跳回、阅读位置文本锚点');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  await rm(dataDir, { recursive: true, force: true });
}
