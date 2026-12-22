// WebDAV 偏好同步 UI 回归：阅读数据同步状态展示智能书架数量、同步记录（合并/失败）与本地外观偏好。
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { launchBrowser } from './launch-browser.mjs';
import { webdavFixture } from '../test/fixtures/webdav.js';

const resultsDir = path.resolve('test-results');
await mkdir(resultsDir, { recursive: true });
const fixture = await webdavFixture();
let browser;
try {
  const device = await fixture.start('prefs-ui');
  await device.api('webdav/settings', fixture.config);
  await device.api('library/shelves', { action: 'save', name: '哲学书架', criteria: { query: '哲学' } });
  await device.api('appearance', { theme: 'dark' });
  await device.api('library/layout', { layout: 'grid' });

  browser = await launchBrowser({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    if (message.text().includes('ERR_ABORTED') || message.text().includes('Failed to load resource')) return;
    pageErrors.push(message.text().slice(0, 200));
  });
  await page.goto(device.service.origin);
  await page.waitForSelector('html[data-theme="dark"]', { state: 'attached' });
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings:not([hidden])').waitFor();
  await page.locator('#view-settings [data-settings="sync-title"]').click();
  await page.locator('#webdav-reading-row:not([hidden])').waitFor();
  assert.match(await page.locator('#webdav-reading-status').textContent(), /尚未同步阅读数据/);
  assert.equal(await page.locator('#webdav-reading-history').isVisible(), false, '没有同步记录时不显示记录区');

  // 首次手动同步：书架与外观写入远端，状态与历史更新
  const synced = page.waitForResponse(response => new URL(response.url()).pathname === '/api/webdav/reader-sync');
  await page.locator('#webdav-reading-sync').click();
  assert.equal((await synced).status(), 200);
  await page.waitForFunction(() => document.querySelector('#webdav-reading-status')?.textContent.includes('1 个智能书架'));
  assert.match(await page.locator('#webdav-reading-status').textContent(), /1 本书|0 本书/);
  assert.match(await page.locator('#webdav-reading-status').textContent(), /0 本书 · 0 个书签 · 0 条笔记 · 1 个智能书架/);
  const history = page.locator('#webdav-reading-history');
  assert.equal(await history.isVisible(), true, '同步后应显示同步记录');
  assert.equal(await page.locator('#webdav-reading-history-summary').textContent(), '同步记录（1）');
  await page.locator('#webdav-reading-history-summary').click();
  const firstHistory = page.locator('#webdav-reading-history-list li');
  await firstHistory.first().waitFor({ state: 'visible' });
  assert.match(await firstHistory.first().innerText(), /成功/);
  assert.match(await firstHistory.first().innerText(), /远端有更新/);
  assert.match(await firstHistory.first().innerText(), /1 个书架/);
  const remote = JSON.parse(fixture.files.get('.booknest-reading.json').toString('utf8'));
  assert.equal(remote.shelves.shelves[0].name, '哲学书架');
  assert.equal(remote.appearance.theme, 'dark');
  assert.equal(remote.appearance.libraryLayout, 'grid');
  await page.screenshot({ path: path.join(resultsDir, 'prefs-sync.png') });

  // 再次变更（新增书架）后同步：历史追加、状态刷新
  await device.api('library/shelves', { action: 'save', name: '待读', criteria: { reading: 'unread' } });
  const second = page.waitForResponse(response => new URL(response.url()).pathname === '/api/webdav/reader-sync');
  await page.locator('#webdav-reading-sync').click();
  assert.equal((await second).status(), 200);
  await page.waitForFunction(() => document.querySelector('#webdav-reading-status')?.textContent.includes('2 个智能书架'));
  await page.waitForFunction(() => document.querySelector('#webdav-reading-history-summary')?.textContent === '同步记录（2）');
  assert.equal(await page.locator('#webdav-reading-history-list li').count(), 2);
  assert.match(await page.locator('#webdav-reading-history-list li').first().innerText(), /成功.*2 个书架/);
  assert.equal(JSON.parse(fixture.files.get('.booknest-reading.json').toString('utf8')).shelves.shelves.length, 2);

  // 远端损坏：同步失败写入历史，状态显示上次失败原因
  fixture.files.set('.booknest-reading.json', Buffer.from('{broken'));
  const failed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/webdav/reader-sync');
  await page.locator('#webdav-reading-sync').click();
  assert.equal((await failed).status(), 400);
  await page.waitForFunction(() => document.querySelector('#webdav-reading-status')?.textContent.includes('上次同步失败'));
  assert.match(await page.locator('#webdav-reading-status').textContent(), /无法解析/);
  await page.waitForFunction(() => document.querySelector('#webdav-reading-history-summary')?.textContent === '同步记录（3）');
  assert.match(await page.locator('#webdav-reading-history-list li').first().innerText(), /失败/);
  assert.match(await page.locator('#webdav-reading-history-list li').first().innerText(), /无法解析/);

  assert.deepEqual(pageErrors, []);
  console.log('check-prefs-sync OK：外观偏好（暗色/布局）生效、同步状态显示智能书架数、同步记录展开显示成功/合并/失败、远端载荷包含书架与外观');
} finally {
  await browser?.close().catch(() => {});
  await fixture.close();
}
