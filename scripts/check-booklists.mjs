// 主题书单 UI 回归：自建演示服务 + 无头浏览器，覆盖搜索、打开书单、已入库置灰禁用、一键下载剔除与完成回写。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-booklists-ui-'));
const resultsDir = path.resolve('test-results');
let service, browser;
const pageErrors = [];

const postJson = async (origin, route, body) => {
  const response = await fetch(new URL(route, origin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1', origin }, body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
};
const waitFor = async (check, message, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`等待超时：${message}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;

  // 通过接口预置：2 本书已真实入库，用来验证「书库已有」标注与剔除。
  const search = await postJson(origin, '/api/booklists/search', { query: '' });
  assert.equal(search.status, 200);
  assert.equal(search.data.booklists.length, 2);
  const listUrl = search.data.booklists[0].url;
  const seeded = await postJson(origin, '/api/booklists/download', { url: listUrl, ids: ['/book/1/demo', '/book/2/demo'] });
  assert.equal(seeded.data.added, 2);
  await postJson(origin, '/api/queue/action', { action: 'resume' });
  await waitFor(async () => {
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return state.queue.jobs.filter(job => job.status === 'completed').length === 2 && library.total === 2;
  }, '预置下载完成并入库');

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text().slice(0, 200)); });
  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();

  // 入口与列表
  await page.locator('.nav[data-view="booklists"]').click();
  await page.locator('#view-booklists:not([hidden])').waitFor();
  await page.locator('#booklists-grid .booklist-card').first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#booklists-title').textContent(), '最受欢迎的书单');
  assert.match(await page.locator('#booklists-meta').textContent(), /第 1 页 · 2 个书单/);

  // 搜索主题书单
  await page.locator('#booklists-query').fill('科学');
  await page.locator('#booklists-submit').click();
  await page.waitForFunction(() => document.querySelector('#booklists-title')?.textContent === '“科学”的书单');
  await page.waitForFunction(() => document.querySelectorAll('#booklists-grid .booklist-card').length === 1);
  assert.match(await page.locator('#booklists-grid .bl-title').first().textContent(), /科学、自然与思考/);
  // 空结果提示
  await page.locator('#booklists-query').fill('不存在的主题zzz');
  await page.locator('#booklists-submit').click();
  await page.locator('#booklists-empty:not([hidden])').waitFor({ timeout: 10000 });
  assert.match(await page.locator('#booklists-empty-title').textContent(), /不存在的主题zzz/);
  // 回到全部书单
  await page.locator('#booklists-query').fill('');
  await page.locator('#booklists-submit').click();
  await page.waitForFunction(() => document.querySelector('#booklists-title')?.textContent === '最受欢迎的书单');
  await page.waitForFunction(() => document.querySelectorAll('#booklists-grid .booklist-card').length === 2);
  await page.screenshot({ path: path.join(resultsDir, 'booklists-demo-list.png') });

  // 打开书单详情
  await page.locator('#booklists-grid .booklist-card').first().click();
  await page.locator('#booklist-detail-body:not([hidden])').waitFor({ timeout: 20000 });
  const stats = await page.locator('#booklist-detail-stats .detail-chip').allTextContents();
  assert.deepEqual(stats, ['共 9 本', '书库已有 2 本', '可下载 7 本']);
  assert.equal(await page.locator('#booklist-download-all-label').textContent(), '一键下载未入库（7）');
  assert.equal(await page.locator('#booklist-download-all').isDisabled(), false);
  assert.equal(await page.locator('#booklist-download-selected').isDisabled(), true);

  // 仅同格式算已有：切换会带参数重新标注并把偏好存到本地；刷新书单会带 refresh 重新读取
  const sameFormat = page.locator('#booklist-same-format');
  assert.equal(await sameFormat.isVisible(), true);
  assert.equal(await sameFormat.isChecked(), false);
  const sameFormatRequest = page.waitForRequest(request => request.url().endsWith('/api/booklists/books') && request.method() === 'POST'
    && request.postDataJSON()?.statusOnly === true && request.postDataJSON()?.sameFormatOnly === true);
  await sameFormat.check();
  await sameFormatRequest;
  assert.equal(await page.evaluate(() => localStorage.getItem('booknest.booklists.sameFormat')), '1');
  await page.waitForFunction(() => document.querySelector('#booklist-detail-stats .detail-chip')?.textContent === '共 9 本');
  const resetFormatRequest = page.waitForRequest(request => request.url().endsWith('/api/booklists/books') && request.method() === 'POST'
    && request.postDataJSON()?.statusOnly === true && request.postDataJSON()?.sameFormatOnly === false);
  await sameFormat.uncheck();
  await resetFormatRequest;
  const refreshRequest = page.waitForRequest(request => request.url().endsWith('/api/booklists/books') && request.method() === 'POST'
    && request.postDataJSON()?.refresh === true);
  await page.locator('#booklist-refresh-detail').click();
  await refreshRequest;
  await page.locator('#booklist-detail-body:not([hidden])').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#booklist-download-all-label')?.textContent === '一键下载未入库（7）');

  const rowState = () => page.locator('#booklist-books .booklist-book').evaluateAll(rows => rows.map(row => ({
    owned: row.classList.contains('is-owned'),
    status: row.querySelector('.bb-status')?.textContent,
    checked: row.querySelector('input')?.checked,
    disabled: row.querySelector('input')?.disabled,
  })));
  const before = await rowState();
  assert.equal(before.length, 9);
  assert.deepEqual(before.slice(0, 2).map(row => [row.owned, row.status, row.disabled, row.checked]), [
    [true, '书库已有', true, false], [true, '书库已有', true, false],
  ]);
  assert.deepEqual(before.slice(2).map(row => [row.owned, row.status, row.disabled, row.checked]), Array.from({ length: 7 }, () => [false, '可下载', false, false]));

  // 全选只选可下载的 7 本；取消全选
  await page.locator('#booklist-select-all').check();
  assert.equal(await page.locator('#booklist-download-selected').textContent(), '下载所选（7）');
  assert.equal(await page.locator('#booklist-download-selected').isDisabled(), false);
  await page.locator('#booklist-select-all').uncheck();
  assert.equal(await page.locator('#booklist-download-selected').textContent(), '下载所选（0）');
  assert.equal(await page.locator('#booklist-download-selected').isDisabled(), true);

  // 一键下载未入库：服务端剔除 2 本已入库，只入队 7 本，且按书单顺序
  const seededIds = new Set((await (await fetch(new URL('/api/state', origin))).json()).queue.jobs.map(job => job.id));
  await page.locator('#booklist-download-all').click();
  await page.locator('#booklist-ready:not([hidden])').waitFor({ timeout: 15000 });
  const readyText = await page.locator('#booklist-ready-text').textContent();
  assert.match(readyText, /已按书单顺序加入下载队列 7 本/);
  assert.match(readyText, /书库已有 2 本，已自动剔除/);
  const queue = (await (await fetch(new URL('/api/state', origin))).json()).queue;
  const jobs = queue.jobs;
  assert.equal(jobs.length, 9);
  const addedJobs = jobs.filter(job => !seededIds.has(job.id));
  assert.equal(addedJobs.length, 7);
  assert.deepEqual(addedJobs.map(job => job.book.id), ['/book/3/demo', '/book/4/demo', '/book/5/demo', '/book/6/demo', '/book/7/demo', '/book/8/demo', '/book/9/demo']);

  // 等下载完成并回写书库归属：全部 9 行变「书库已有」，按钮变「书库已全部收录」
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('#booklist-books .booklist-book')];
    return rows.length === 9 && rows.every(row => row.classList.contains('is-owned'));
  }, undefined, { timeout: 30000 });
  const after = await rowState();
  assert.equal(after.every(row => row.owned && row.status === '书库已有' && row.disabled && !row.checked), true);
  assert.deepEqual(await page.locator('#booklist-detail-stats .detail-chip').allTextContents(), ['共 9 本', '书库已有 9 本', '可下载 0 本']);
  assert.equal(await page.locator('#booklist-download-all-label').textContent(), '书库已全部收录');
  assert.equal(await page.locator('#booklist-download-all').isDisabled(), true);
  assert.equal(await page.locator('#booklist-select-all').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  await page.screenshot({ path: path.join(resultsDir, 'booklists-demo-detail.png'), fullPage: false });

  // 已入库书籍仍可主动「仍要下载」：先确认，再带 force 重新入队（默认不会继续下载）
  const redownloadButtons = page.locator('#booklist-books [data-book-redownload]');
  assert.equal(await redownloadButtons.count(), 9);
  const jobsBefore = (await (await fetch(new URL('/api/state', origin))).json()).queue.jobs.length;
  await redownloadButtons.first().click();
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.match(await page.locator('#confirm-dialog-message').textContent(), /默认不会再次下载/);
  const forceRequest = page.waitForRequest(request => request.url().endsWith('/api/booklists/download') && request.method() === 'POST'
    && request.postDataJSON()?.force === true);
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  const forcedPayload = (await forceRequest).postDataJSON();
  assert.deepEqual(forcedPayload.ids, ['/book/1/demo']);
  await page.waitForFunction(() => document.querySelector('#booklist-ready-text')?.textContent.includes('重新加入下载队列'));
  await page.waitForFunction(async ({ origin, expected }) => (await (await fetch(new URL('/api/state', origin))).json()).queue.jobs.length === expected,
    { origin, expected: jobsBefore + 1 }, { timeout: 15000 });

  // 返回列表
  await page.locator('#booklist-back').click();
  await page.locator('#booklists-browse:not([hidden])').waitFor();
  assert.equal(await page.locator('#booklists-grid .booklist-card').count(), 2);

  assert.deepEqual(pageErrors, []);
  console.log('check-booklists OK：入口/搜索/空结果/打开书单/已入库置灰禁用/全选/一键下载剔除/完成回写/返回列表');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
