// 书库网页版导入回归：按本机路径导入文件夹并标记监视目录，再通过文件选择上传书籍。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const root = await mkdtemp(path.join(await realpath(tmpdir()), 'booknest-import-ui-'));
const dataDir = path.join(root, 'data');
const books = path.join(root, 'books');
const folder = path.join(root, '待导入');
const uploadFile = path.join(root, '上传之书.txt');
let service, browser;
try {
  await mkdir(path.join(folder, '子目录'), { recursive: true });
  await writeFile(path.join(folder, '甲书.txt'), '书名：甲书\n作者：甲\n第一章 开始\n内容');
  await writeFile(path.join(folder, '子目录', '乙书.txt'), '书名：乙书\n作者：乙\n第一章 开始\n内容');
  await writeFile(uploadFile, '书名：上传之书\n作者：乙\n第一章 开始\n上传正文');
  service = await startLibrary({ dataDir, defaultDirectory: books, allowExports: false });
  browser = await launchBrowser({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 960 } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); });
  await page.goto(service.origin);
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('#view-library:not([hidden])').waitFor();
  await page.locator('#library-import:not([hidden])').waitFor();
  assert.equal(await page.locator('#library-import').isVisible(), true, '网页版书库应显示导入按钮');

  // 1) 按本机文件夹路径导入，并标记为监视目录
  await page.locator('#library-import').click();
  await page.locator('#library-import-dialog[open]').waitFor();
  assert.equal(await page.locator('#library-import-path-input').isVisible(), true, '应提供本机路径导入');
  assert.equal(await page.locator('#library-import-files').getAttribute('multiple'), '');
  assert.notEqual(await page.locator('#library-import-folder').getAttribute('webkitdirectory'), null);
  await page.locator('#library-import-path-input').fill(folder);
  await page.locator('#library-import-path-watch').check();
  await page.locator('#library-import-path-go').click();
  await page.waitForFunction(() => document.querySelector('#library-report-text')?.textContent.includes('新增 2 本'));
  assert.match(await page.locator('#library-report-text').textContent(), /已标记为监视目录/);
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('2 本'));
  let watch;
  for (let i = 0; i < 50; i++) {
    watch = await (await fetch(service.origin + '/api/library/watch')).json();
    if (watch.folders[0]?.lastResult) break;
    await page.waitForTimeout(150);
  }
  assert.ok(watch.folders.some(entry => entry.path === folder), '监视目录应已保存');
  assert.ok(watch.folders[0].lastResult, '监视目录应完成首轮扫描');
  await page.screenshot({ path: 'test-results/library-import-path.png' });

  // 2) 通过文件选择上传书籍（浏览器回退）
  await page.locator('#library-import').click();
  await page.locator('#library-import-dialog[open]').waitFor();
  await page.locator('#library-import-files').setInputFiles(uploadFile);
  await page.waitForFunction(() => document.querySelector('#library-report-text')?.textContent.includes('新增 1 本'), null, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('3 本'), null, { timeout: 10000 });
  const library = await (await fetch(service.origin + '/api/library?page=1')).json();
  assert.equal(library.total, 3);
  assert.ok(library.items.some(item => item.title === '上传之书' && item.source === 'local'));
  assert.match(await readFile(path.join(books, '本地导入', '上传之书.txt'), 'utf8'), /上传正文/);
  await page.locator('#library-import-dialog').waitFor({ state: 'hidden' });
  await page.screenshot({ path: 'test-results/library-import-web.png' });
  assert.deepEqual(errors, []);
  console.log('check-library-import-web OK：书库导入按钮、本机路径导入（含监视目录标记）、浏览器文件上传导入');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
