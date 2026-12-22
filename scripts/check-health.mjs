// 书库体检 UI 回归：重复/多格式归组、失效文件重定位、存储占用与缓存清理。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-health-ui-'));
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
const waitFor = async (check, timeout = 20000, message = '等待超时') => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 120));
  }
};

try {
  await mkdir(resultsDir, { recursive: true });
  const books = path.join(dataDir, 'books');
  const dirA = path.join(dataDir, 'dupA'), dirB = path.join(dataDir, 'dupB');
  const dirC = path.join(dataDir, 'will-missing'), dirD = path.join(dataDir, 'single');
  const relinkDir = path.join(dataDir, 'relinked');
  for (const dir of [books, dirA, dirB, dirC, dirD, relinkDir]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(dirA, '书库体检重复书.txt'), '第一份重复书籍内容，用于体检重复组与同格式重复标记。\n'.repeat(2));
  await writeFile(path.join(dirB, '书库体检重复书.txt'), '第二份重复书籍内容，文件大小略有不同，用于存储合计。\n'.repeat(3));
  await writeFile(path.join(dirC, '体检失效书.txt'), '这本模拟会被删除的文件，用来验证失效列表和批量重定位。\n');
  await writeFile(path.join(dirD, '另一本正常书.txt'), '另一本单独的书籍，不应出现在重复组里。\n');
  await writeFile(path.join(relinkDir, '体检失效书.txt'), '重新关联后的新版本文本，足以通过 TXT 格式校验并恢复可用。\n');

  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;
  await post(origin, '/api/library/import-paths', { roots: [dirA, dirB, dirC, dirD], mode: 'link' });
  await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return library.total >= 4 ? library : null;
  }, 20000, '书籍未全部入库');
  // 让其中一本失效：删除原文件
  await rm(path.join(dirC, '体检失效书.txt'));
  // 伪造应用缓存
  await mkdir(path.join(dataDir, 'cover-cache'), { recursive: true });
  await writeFile(path.join(dataDir, 'cover-cache', 'cached.json'), Buffer.alloc(4096, 1));
  await mkdir(path.join(dataDir, 'fulltext'), { recursive: true });
  await writeFile(path.join(dataDir, 'fulltext', 'index.json'), Buffer.alloc(2048, 2));

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (text.includes('ERR_ABORTED')) return;
    pageErrors.push(text.slice(0, 200));
  });
  await page.goto(origin);
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();

  assert.equal(await page.locator('#open-library-health').isVisible(), true, '书库工具栏应有书库体检入口');
  await page.locator('#open-library-health').click();
  const dialog = page.locator('#library-health-dialog');
  await dialog.waitFor({ state: 'visible' });
  await page.locator('#library-health-cards .library-health-card').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#library-health-status')?.hidden === true || !document.querySelector('#library-health-status')?.textContent.includes('正在体检'));

  // 概览卡片
  const cardTexts = await page.locator('#library-health-cards .library-health-card').allTextContents();
  assert.equal(cardTexts.length, 4);
  assert.match(cardTexts[0], /书籍总数4可用 3 本/, '总数与可用数应正确（一本失效）');
  assert.match(cardTexts[1], /重复与多格式1涉及 2 本 · 同格式重复 1 组/, '应识别出一组同格式重复');
  assert.match(cardTexts[2], /失效文件1可在下方重新关联/);
  assert.match(cardTexts[3], /存储占用.*缓存 6\.0 KB/);

  // 存储与格式
  assert.match(await page.locator('#library-health-formats').innerText(), /TXT\s*3 本/, '格式统计应汇总可用 TXT 文件（失效文件不计入占用）');
  assert.match(await page.locator('#library-health-caches').innerText(), /封面缓存 · 4\.0 KB/, '应显示封面缓存占用');
  assert.match(await page.locator('#library-health-caches').innerText(), /全文检索索引 · 2\.0 KB/);
  const cacheRows = page.locator('.library-health-cache');
  assert.equal(await cacheRows.count(), 3, '应列出三项可清理缓存');
  assert.equal(await page.locator('[data-health-cache="cover-cache"]').isDisabled(), false);
  assert.equal(await page.locator('[data-health-cache="import-uploads"]').isDisabled(), true, '空缓存应禁用勾选');

  // 重复组与失效列表
  assert.match(await page.locator('#library-health-duplicates').innerText(), /书库体检重复书/);
  assert.equal(await page.locator('.library-health-group').count(), 1);
  assert.match(await page.locator('.library-health-group').innerText(), /同格式重复/);
  assert.match(await page.locator('.library-health-group').innerText(), /2 个版本 · TXT/);
  assert.equal(await page.locator('.library-health-group .library-health-item').count(), 2);
  assert.deepEqual(await page.locator('.library-health-group .library-health-item .library-health-tag').allTextContents(), ['可用', '可用'], '两本都应显示可用');
  assert.match(await page.locator('#library-health-missing').innerText(), /体检失效书/);
  assert.match(await page.locator('#library-health-missing').innerText(), /文件不存在/);
  assert.match(await page.locator('#library-health-missing-meta').textContent(), /1 本文件不可用/);
  await page.screenshot({ path: path.join(resultsDir, 'library-health.png') });

  // 清理缓存：确认对话框 → 只删除所选缓存
  await page.locator('[data-health-cache="cover-cache"]').check();
  assert.equal(await page.locator('#library-health-clear').isDisabled(), false, '勾选缓存后清理按钮可用');
  await page.locator('#library-health-clear').click();
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.match(await page.locator('#confirm-dialog-title').textContent(), /清理所选缓存/);
  assert.match(await page.locator('#confirm-dialog-message').textContent(), /封面缓存.*4\.0 KB.*不会删除书籍文件/);
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await page.waitForFunction(() => document.querySelector('#library-health-status')?.textContent.includes('已清理 1 项缓存'));
  assert.match(await page.locator('#library-health-status').textContent(), /释放 4\.0 KB/);
  await page.waitForFunction(() => document.querySelector('#library-health-caches')?.textContent.includes('封面缓存 · 0 B'));
  assert.equal(await page.locator('[data-health-cache="cover-cache"]').isDisabled(), true, '清理后空缓存不可再选');
  assert.equal(await page.locator('#library-health-clear').isDisabled(), true);
  assert.match(await page.locator('#library-health-cards .library-health-card').nth(3).textContent(), /缓存 2\.0 KB/);
  assert.deepEqual(await readdir(path.join(dataDir, 'cover-cache')).catch(() => []), [], '封面缓存目录内容应被删除');
  assert.equal((await readdir(path.join(dataDir, 'fulltext'))).length, 1, '未选中的全文缓存应保留');

  // 失效文件批量重定位
  await page.locator('#library-health-relink-dir').fill(relinkDir);
  assert.equal(await page.locator('#library-health-relink').isDisabled(), false);
  await page.locator('#library-health-relink').click();
  await page.waitForFunction(() => document.querySelector('#library-health-status')?.textContent.includes('已重新关联 1 本'));
  await page.waitForFunction(() => document.querySelector('#library-health-cards .library-health-card')?.textContent.includes('可用 4 本'));
  const missingText = await page.locator('#library-health-missing').innerText();
  assert.match(missingText, /没有失效文件/, '重定位后失效列表应为空');
  assert.equal(await page.locator('#library-health-relink').isDisabled(), true, '没有失效文件时重关联按钮禁用');
  assert.equal(await page.locator('#library-health-missing-meta').textContent(), '所有文件可用');
  const afterCards = await page.locator('#library-health-cards .library-health-card').allTextContents();
  assert.match(afterCards[2], /失效文件0/);
  // 重新体检后状态保持正确
  await page.locator('#library-health-refresh').click();
  await page.waitForFunction(() => !document.querySelector('#library-health-refresh').disabled);
  assert.equal(await page.locator('.library-health-group').count(), 1, '重新体检后重复组仍为 1');
  await page.locator('#library-health-close').click();
  await dialog.waitFor({ state: 'hidden' });

  assert.deepEqual(pageErrors, []);
  console.log('check-health OK：书库体检入口与概览、重复/同格式归组、格式占用、缓存勾选与确认清理、失效文件文件夹重定位、重新体检与空态');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(await realpath(dataDir).then(dir => path.dirname(dir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
