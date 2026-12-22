// CBR 漫画阅读回归：真实 RAR 导入书库、漫画页提取接口、阅读器按页显示、翻页、目录与禁用朗读/助手。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';
import { buildRar } from '../test/fixtures/rar.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-cbr-ui-'));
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
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');

try {
  await mkdir(resultsDir, { recursive: true });
  const books = path.join(dataDir, 'books');
  await mkdir(books, { recursive: true });
  const cbrPath = path.join(dataDir, '测试漫画.cbr');
  await writeFile(cbrPath, buildRar([
    { name: 'comic\\010.png', data: png },
    { name: 'comic\\002.gif', data: gif },
    { name: 'comic\\001.jpg', data: jpg },
    { name: 'comic\\readme.txt', data: Buffer.from('not a page') },
  ]));

  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;
  await post(origin, '/api/library/import-paths', { roots: [cbrPath], mode: 'link' });
  const imported = await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return library.items?.find(item => item.format === 'CBR');
  }, 20000, 'CBR 未入库');
  assert.equal(imported.availability, 'available', 'CBR 应被识别为可用格式');
  const bookId = imported.id;

  // 漫画页接口按自然顺序（1、2、10）输出，并过滤非图片条目
  const pageTypes = [];
  for (let index = 0; index < 3; index++) {
    const response = await fetch(new URL(`/api/library/comic/${bookId}/${index}`, origin));
    assert.equal(response.status, 200, `第 ${index + 1} 页应可读取`);
    pageTypes.push((response.headers.get('content-type') || '').split(';')[0]);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 20);
  }
  assert.deepEqual(pageTypes, ['image/jpeg', 'image/gif', 'image/png']);
  assert.equal((await fetch(new URL(`/api/library/comic/${bookId}/3`, origin))).status, 404, '超出页数应返回 404');

  // 阅读器数据接口
  const readerBook = await (await fetch(new URL(`/api/reader/book/${bookId}`, origin))).json();
  assert.equal(readerBook.format, 'CBR');
  assert.equal(readerBook.comic.pages, 3);
  assert.match(readerBook.chapters[0].html, /\/api\/library\/comic\//);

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
  assert.match(await page.locator('.library-cover-tile').first().innerText(), /测试漫画/, '书库应显示 CBR 标题');

  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content img').first().waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.complete && image.naturalWidth > 0;
  }, null, { timeout: 15000 });
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第 1 页/);
  assert.match(await page.locator('#reader-position-text').textContent(), /第 1 \/ 1 页/);
  assert.equal(await page.locator('#reader-tts-toggle').isDisabled(), true, 'CBR 漫画应禁用朗读');
  assert.match(await page.locator('#reader-tts-toggle').getAttribute('title'), /暂不支持语音朗读/);
  assert.equal(await page.locator('#reader-assistant-toggle').isDisabled(), true, 'CBR 漫画应禁用读书助手');
  assert.match(await page.locator('#reader-assistant-toggle').getAttribute('title'), /暂不支持读书助手/);
  await page.screenshot({ path: path.join(resultsDir, 'reader-cbr.png') });

  // 下一页与点击区域翻页
  await page.locator('#reader-next').click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第 2 页'));
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.getAttribute('src').endsWith('/1') && image.complete && image.naturalWidth > 0;
  });
  const stageBox = await page.locator('#reader-stage').boundingBox();
  await page.mouse.click(stageBox.x + stageBox.width * 0.86, stageBox.y + stageBox.height * 0.5);
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第 3 页'));
  await page.waitForFunction(() => {
    const image = document.querySelector('#reader-content img');
    return image && image.getAttribute('src').endsWith('/2') && image.complete && image.naturalWidth > 0;
  });
  assert.equal(await page.locator('#reader-next').isDisabled(), true, '最后一页下一页应禁用');

  // 目录三页跳转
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
  console.log('check-cbr OK：CBR 导入为可用格式、自然排序漫画页接口（JPG/GIF/PNG）、阅读器按页显示与翻页、目录三页跳转、禁用朗读与读书助手');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
