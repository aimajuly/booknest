// OPDS 目录回归：设置中心启用 / 复制地址 / 重置口令 / 停用，以及 OPDS 导航源、书籍下载源与口令校验。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-opds-ui-'));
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

try {
  await mkdir(resultsDir, { recursive: true });
  const books = path.join(dataDir, 'books');
  await mkdir(books, { recursive: true });
  const txtPath = path.join(dataDir, 'OPDS测试书.txt');
  await writeFile(txtPath, 'OPDS 测试文本内容\n这是用于验证 OPDS 下载链接的正文。\n', 'utf8');

  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;
  await post(origin, '/api/library/import-paths', { roots: [txtPath], mode: 'copy' });
  const imported = await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return library.items?.find(item => item.format === 'TXT');
  });
  const bookId = imported.id;

  // 初始未启用
  const initial = await (await fetch(new URL('/api/opds', origin))).json();
  assert.deepEqual(initial, { available: true, enabled: false, token: '' });
  assert.equal((await fetch(new URL('/opds', origin))).status, 404);

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] });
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
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings [data-settings="diagnostics-title"]').click();
  await page.locator('#group-diagnostics-title').waitFor();
  await page.locator('#opds-card').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#opds-status').textContent.includes('未启用'));
  assert.equal(await page.locator('#opds-url-row').isVisible(), false);
  assert.equal(await page.locator('#opds-toggle').textContent(), '启用');

  // 启用
  await page.locator('#opds-toggle').click();
  await page.locator('#opds-url-row:not([hidden])').waitFor();
  assert.match(await page.locator('#opds-status').textContent(), /已启用/);
  assert.equal(await page.locator('#opds-toggle').textContent(), '停用');
  assert.equal(await page.locator('#opds-rotate').isVisible(), true);
  const feedUrl = await page.locator('#opds-url').inputValue();
  assert.match(feedUrl, new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/opds\\?token=[a-f0-9]{36}$`));
  const token = new URL(feedUrl).searchParams.get('token');
  assert.match(await page.locator('#opds-notice').textContent(), /已启用 OPDS 目录/);
  await page.screenshot({ path: path.join(resultsDir, 'settings-opds.png') });

  // 导航源、书籍源与下载链接
  const unauthorized = await fetch(new URL('/opds', origin));
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get('www-authenticate') || '', /Basic realm="BookNest OPDS"/);
  const root = await fetch(feedUrl);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type') || '', /profile=opds-catalog;kind=navigation/);
  const rootBody = await root.text();
  assert.match(rootBody, /BookNest 书库/);
  assert.match(rootBody, /全部书籍/);
  const all = await (await fetch(new URL(`/opds/all?token=${token}`, origin))).text();
  assert.match(all, new RegExp(`<title>${imported.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</title>`));
  const acquisition = /rel="http:\/\/opds-spec\.org\/acquisition\/open-access" href="([^"]+)"/.exec(all);
  assert.ok(acquisition, 'OPDS 应提供下载链接');
  const downloadUrl = acquisition[1].replace(/&amp;/g, '&');
  assert.match(downloadUrl, new RegExp(`/api/library/files/${bookId}\\?token=${token}$`));
  const download = await fetch(downloadUrl);
  assert.equal(download.status, 200);
  assert.match(await download.text(), /OPDS 测试文本内容/);
  // Basic 认证
  const basic = await fetch(new URL('/opds', origin), { headers: { authorization: `Basic ${Buffer.from(`reader:${token}`).toString('base64')}` } });
  assert.equal(basic.status, 200);

  // 复制地址
  await page.locator('#opds-copy').click();
  await page.waitForFunction(() => document.querySelector('#opds-notice').textContent.includes('已复制 OPDS 目录地址'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), feedUrl);

  // 重置口令
  await page.locator('#opds-rotate').click();
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.match(await page.locator('#confirm-dialog-title').textContent(), /重置 OPDS 口令/);
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await page.waitForFunction(previous => document.querySelector('#opds-url').value !== previous, feedUrl);
  const newUrl = await page.locator('#opds-url').inputValue();
  assert.notEqual(newUrl, feedUrl);
  assert.equal((await fetch(feedUrl)).status, 401, '旧口令应失效');
  assert.equal((await fetch(newUrl)).status, 200, '新口令应可用');

  // 停用
  await page.locator('#opds-toggle').click();
  await page.locator('#opds-url-row').waitFor({ state: 'hidden' });
  assert.match(await page.locator('#opds-status').textContent(), /未启用/);
  assert.equal(await page.locator('#opds-rotate').isVisible(), false);
  assert.equal((await fetch(newUrl)).status, 404, '停用后目录不可访问');

  assert.deepEqual(pageErrors, []);
  console.log('check-opds OK：设置中心 OPDS 卡片（启用/停用/地址显示/复制/重置口令）、未授权 401 与 Basic 认证、导航源与书籍源、下载链接可取回文件、重置后旧口令失效');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
