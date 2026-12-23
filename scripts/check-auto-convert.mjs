// 书库增强回归：MOBI/AZW3 自动转换后阅读（成功/失败提示）与「书库自动入库」设置卡片（真实服务手动添加/移除目录）。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const dataDir = await mkdtemp(path.join(await realpath(tmpdir()), 'booknest-auto-'));
let service, browser;
try {
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  const post = async (route, body) => { const r = await fetch(new URL(route, origin), { method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1', origin }, body: JSON.stringify(body) }); return r.json(); };
  const search = await post('/api/booklists/search', { query: '科学', order: 'popular', page: 1 });
  const listUrl = search.booklists[0].url;
  const opened = await post('/api/booklists/books', { url: listUrl });
  await post('/api/booklists/download', { url: listUrl, ids: [opened.books[0].id] });
  for (let i = 0; i < 80; i++) { const st = await (await fetch(new URL('/api/state', origin))).json(); const lib = await (await fetch(new URL('/api/library', origin))).json(); if (st.queue.jobs.some(j => j.status === 'completed') && lib.total >= 1) break; await new Promise(r => setTimeout(r, 150)); }

  browser = await launchBrowser({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 960 } })).newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('400')) pageErrors.push(m.text().slice(0, 160)); });
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch {} });
  let mode = 'success'; let pollCount = 0; const startBodies = [];
  const mockBook = id => ({ id, kind: 'chapters', format: 'EPUB', title: '旧格式之书', author: '作者', language: 'zh', chapters: [{ index: 0, title: '第一章', html: '<section class="chapter"><h1>第一章</h1><p>转换后的 EPUB 正文内容，用于验证自动转换后可以直接阅读。</p></section>' }], toc: [{ title: '第一章', depth: 1, chapter: 0, anchor: '' }] });
  await page.route('**/api/library?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.items?.length) {
      data.items[0].format = 'MOBI';
      data.items[0].title = '旧格式之书';
      data.items[0].filename = '旧格式之书.mobi';
      data.items[0].editions = [];
    }
    await route.fulfill({ json: data });
  });
  await page.route(/\/api\/conversions(?:\/start)?(?:\?.*)?$/, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      startBodies.push(body);
      if (mode === 'fail') return route.fulfill({ status: 400, json: { error: '缺少内置 MOBI／AZW3 转换组件，请检查 Windows 安装。' } });
      return route.fulfill({ json: { job: { id: '11111111-1111-4111-8111-111111111111', status: 'queued' } } });
    }
    if (url.searchParams.get('job')) {
      pollCount++;
      const done = pollCount >= 2;
      return route.fulfill({ json: { available: true, jobs: [{ id: '11111111-1111-4111-8111-111111111111', status: done ? 'completed' : 'running', format: 'EPUB', resultLibraryId: done ? '22222222-2222-4222-8222-222222222222' : undefined }] } });
    }
    return route.fulfill({ json: { available: true, jobs: [] } });
  });
  await page.route('**/api/reader/book/*', async route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: mockBook(id) });
  });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  // 详情中的按钮文字
  await page.locator('.library-cover-tile .library-cover-open').first().click();
  await page.locator('#library-book-dialog[open]').waitFor();
  const readLabel = (await page.locator('#library-book-details [data-library-action="read"]').textContent()).trim();
  assert.equal(readLabel, '转换后阅读');
  await page.locator('#library-book-details [data-library-action="read"]').click();
  await page.locator('#reader:not([hidden])').waitFor({ timeout: 10000 });
  await page.locator('#reader-content > *').first().waitFor();
  assert.equal(await page.locator('#reader-title').textContent(), '旧格式之书');
  assert.equal(startBodies.length, 1);
  assert.equal(startBodies[0].format, 'EPUB');
  assert.match(startBodies[0].libraryId, /^[0-9a-f-]{36}$/i);
  assert.match(startBodies[0].requestId, /^[0-9a-f-]{36}$/i);
  console.log('auto-convert success path OK; notice:', await page.locator('#local-library-notice').textContent());
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  // 失败路径
  mode = 'fail';
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.waitForFunction(() => (document.querySelector('#local-library-notice')?.textContent || '').includes('缺少内置'));
  assert.equal(await page.locator('#reader').isHidden(), true);
  console.log('auto-convert failure notice:', await page.locator('#local-library-notice').textContent());
  // 自动入库设置卡片（演示模式显示不可用说明，不报错）
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('[data-settings="diagnostics-title"]').click();
  await page.locator('#library-watch-card').waitFor();
  await page.waitForFunction(() => (document.querySelector('#library-watch-status')?.textContent || '').includes('演示模式'));
  assert.equal(await page.locator('#library-watch-choose').isDisabled(), true);
  assert.deepEqual(pageErrors, []);

  // 真实书库服务：在设置页手动添加监视目录，自动入库后列表与书库更新，再移除目录
  const watchRoot = path.join(dataDir, 'watch-live');
  const watchFolder = path.join(watchRoot, '待读');
  const watchData = path.join(dataDir, 'watch-data');
  const watchDownloads = path.join(dataDir, 'watch-downloads');
  await mkdir(watchFolder, { recursive: true });
  await writeFile(path.join(watchFolder, '自动入库之书.txt'), '第一章 自动入库\n把文件放进监视目录后，书库应自动出现这本书。', 'utf8');
  const watchService = await startLibrary({ dataDir: watchData, defaultDirectory: watchDownloads, allowExports: false });
  try {
    await page.goto(watchService.origin);
    await page.locator('.nav[data-view="settings"]').click();
    await page.locator('[data-settings="diagnostics-title"]').click();
    await page.locator('#library-watch-card').waitFor();
    await page.locator('#library-watch-manual-row:not([hidden])').waitFor();
    await page.locator('#library-watch-path').fill(watchFolder);
    await page.locator('#library-watch-add').click();
    await page.locator('#library-watch-list .library-watch-item').first().waitFor({ timeout: 10000 });
    assert.match(await page.locator('#library-watch-list .library-watch-item').first().innerText(), /待读/);
    await page.waitForFunction(() => /新增 1/.test(document.querySelector('#library-watch-list .library-watch-item')?.textContent || ''), null, { timeout: 12000 });
    const listed = await (await fetch(new URL('/api/library?page=1', watchService.origin))).json();
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].format, 'TXT');
    await page.locator('#library-watch-list [data-watch-remove]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#library-watch-list .library-watch-item').length === 0);
    await page.waitForFunction(() => (document.querySelector('#library-watch-status')?.textContent || '').includes('尚未添加监视目录'));
    console.log('check-auto-convert OK：MOBI 自动转换后阅读（成功打开 / 缺少组件提示）、自动入库设置卡片（演示说明 / 真实目录添加 / 自动入库 / 移除）');
  } finally { await watchService.close().catch(() => {}); }
} finally { await browser?.close().catch(() => {}); await service?.close().catch(() => {}); await rm(dataDir, { recursive: true, force: true }); }
