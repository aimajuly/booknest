// CBZ 漫画阅读回归：真实书库导入 CBZ、漫画页图片接口、阅读器按页翻页、目录与禁用朗读/助手。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-cbz-ui-'));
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
const waitFor = async (check, timeout = 20000) => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('等待超时');
    await new Promise(resolve => setTimeout(resolve, 120));
  }
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
async function makeCbz(file) {
  const zip = new yazl.ZipFile();
  zip.addBuffer(png, 'comic/001.png');
  zip.addBuffer(png, 'comic/002.png');
  zip.addBuffer(png, 'comic/010.png');
  zip.addBuffer(Buffer.from('readme'), 'readme.txt');
  zip.end();
  await new Promise((resolve, reject) => {
    const chunks = [];
    zip.outputStream.on('data', chunk => chunks.push(chunk));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', async () => {
      try { await writeFile(file, Buffer.concat(chunks)); resolve(); } catch (error) { reject(error); }
    });
  });
}

try {
  await mkdir(resultsDir, { recursive: true });
  const books = path.join(dataDir, 'books');
  await mkdir(books, { recursive: true });
  const cbzPath = path.join(dataDir, '测试漫画.cbz');
  await makeCbz(cbzPath);

  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;
  await post(origin, '/api/library/import-paths', { roots: [cbzPath], mode: 'link' });
  const imported = await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return library.items?.find(item => item.format === 'CBZ');
  });
  assert.equal(imported.availability, 'available');
  assert.equal(imported.format, 'CBZ');
  const bookId = imported.id;

  // 漫画页图片接口
  const pageResponse = await fetch(new URL(`/api/library/comic/${bookId}/0`, origin));
  assert.equal(pageResponse.status, 200);
  assert.match(pageResponse.headers.get('content-type') || '', /image\/png/);
  const pageBytes = Buffer.from(await pageResponse.arrayBuffer());
  assert.equal(pageBytes.equals(png), true);
  const missingPage = await fetch(new URL(`/api/library/comic/${bookId}/9`, origin));
  assert.equal(missingPage.status, 404);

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
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });
  await page.goto(origin);
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  assert.equal(await page.locator('.library-cover-tile').count(), 1);

  // 打开漫画
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content img').first().waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.complete && image.naturalWidth > 0;
  });
  assert.equal(await page.locator('#reader-title').textContent(), '测试漫画');
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第 1 页/);
  assert.match(await page.locator('#reader-position-text').textContent(), /第 1 \/ 1 页/);
  const firstSrc = await page.locator('#reader-content img').getAttribute('src');
  assert.equal(firstSrc, `/api/library/comic/${bookId}/0`);
  // 漫画不支持朗读与读书助手
  assert.equal(await page.locator('#reader-tts-toggle').isDisabled(), true, '漫画应禁用朗读');
  assert.match(await page.locator('#reader-tts-toggle').getAttribute('title'), /暂不支持语音朗读/);
  assert.equal(await page.locator('#reader-assistant-toggle').isDisabled(), true, '漫画应禁用读书助手');
  assert.match(await page.locator('#reader-assistant-toggle').getAttribute('title'), /暂不支持读书助手/);
  await page.screenshot({ path: path.join(resultsDir, 'reader-comic.png') });

  // 下一页翻到第 2 页
  await page.locator('#reader-next').click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第 2 页'));
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.getAttribute('src').endsWith('/1') && image.complete && image.naturalWidth > 0;
  });
  // 点击右侧区域翻到第 3 页
  const stageBox = await page.locator('#reader-stage').boundingBox();
  await page.mouse.click(stageBox.x + stageBox.width * 0.86, stageBox.y + stageBox.height * 0.5);
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第 3 页'));
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.getAttribute('src').endsWith('/2') && image.complete && image.naturalWidth > 0;
  });
  assert.equal(await page.locator('#reader-next').isDisabled(), true, '最后一页下一页应禁用');

  // 目录：三页并按页跳转
  await page.locator('#reader-toc-toggle').click();
  await page.locator('#reader-toc:not([hidden])').waitFor();
  assert.deepEqual(await page.locator('#reader-toc-list .reader-toc-item').allTextContents(), ['第 1 页', '第 2 页', '第 3 页']);
  await page.locator('#reader-toc-list .reader-toc-item').nth(0).click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第 1 页'));
  await page.locator('#reader-toc [data-reader-panel-close]').click();
  await page.locator('#reader-toc').waitFor({ state: 'hidden' });
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });

  assert.deepEqual(pageErrors, []);
  console.log('check-cbz OK：CBZ 导入书库、漫画页图片接口、阅读器按页显示图片、下一页/点击区域翻页、目录三页跳转、漫画禁用朗读与读书助手');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
