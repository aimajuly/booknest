// 备份恢复与诊断包回归：设置中心导出备份、合并恢复、覆盖恢复、非法备份提示、诊断包内容。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-backup-ui-'));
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
async function zipEntries(buffer) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, autoClose: false });
  const names = [];
  for await (const entry of zip.eachEntry()) names.push(entry.fileName);
  try { zip.close(); } catch { /* ignore */ }
  return names.sort();
}
async function zipJson(buffer, name) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, autoClose: false });
  let result = null;
  for await (const entry of zip.eachEntry()) {
    if (entry.fileName !== name) continue;
    const stream = await zip.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    break;
  }
  try { zip.close(); } catch { /* ignore */ }
  return result;
}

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

  // 预置阅读数据、统计与智能书架
  await post(origin, '/api/reader/state', {
    bookId, status: 'reading', favorite: true, tags: ['备份', '哲学'],
    progress: { chapter: 0, ratio: 0.4, percent: 0.4 },
    bookmarks: [{ id: 'bm-1', chapter: 0, ratio: 0.4, percent: 0.4, label: '第一章', excerpt: '摘录' }],
    notes: [{ id: 'nt-1', chapter: 0, chapterTitle: '第一章', start: 1, end: 5, text: '备份划线', note: '备份想法', color: 'yellow' }],
  });
  await post(origin, '/api/reader/stats', { bookId, seconds: 180, pages: 4 });
  await post(origin, '/api/library/shelves', { action: 'save', name: '备份书架', criteria: { tag: '备份' } });

  // 服务端导出备份与诊断包
  const backupResponse = await fetch(new URL('/api/backup/export', origin));
  assert.equal(backupResponse.status, 200);
  assert.match(backupResponse.headers.get('content-type') || '', /application\/zip/);
  assert.match(backupResponse.headers.get('content-disposition') || '', /booknest-backup-\d{4}-\d{2}-\d{2}\.zip/);
  const backupBuffer = Buffer.from(await backupResponse.arrayBuffer());
  const backupNames = await zipEntries(backupBuffer);
  assert.deepEqual(backupNames, [
    'data/library-shelves.json', 'data/library-watch.json', 'data/local-library.json',
    'data/reader-state.json', 'data/reading-stats.json', 'manifest.json',
  ]);
  const manifest = await zipJson(backupBuffer, 'manifest.json');
  assert.equal(manifest.format, 'booknest-backup');
  assert.equal(manifest.summary.books, 1);
  assert.equal(manifest.summary.notes, 1);
  assert.equal(manifest.summary.shelves, 1);
  const exportedReader = await zipJson(backupBuffer, 'data/reader-state.json');
  assert.equal(exportedReader.books[bookId].notes[0].note, '备份想法');
  assert.deepEqual(exportedReader.books[bookId].tags, ['备份', '哲学']);

  const diagnosticsResponse = await fetch(new URL('/api/diagnostics/export', origin));
  assert.equal(diagnosticsResponse.status, 200);
  assert.match(diagnosticsResponse.headers.get('content-type') || '', /application\/zip/);
  const diagnosticsBuffer = Buffer.from(await diagnosticsResponse.arrayBuffer());
  const diagnosticsNames = await zipEntries(diagnosticsBuffer);
  assert.deepEqual(diagnosticsNames, ['diagnostics-report.txt', 'environment.json', 'logs/runtime.jsonl', 'status.json']);
  const environment = await zipJson(diagnosticsBuffer, 'environment.json');
  assert.equal(environment.app, 'booknest-local-library');
  assert.equal(environment.appVersion, '1.1.18');
  const status = await zipJson(diagnosticsBuffer, 'status.json');
  assert.equal(status.demo, true);
  assert.equal(status.library.total, 1);
  assert.equal(status.reading.books, 1);
  const diagnosticsText = diagnosticsBuffer.toString('utf8');
  assert.equal(/reader2026|secret|password/i.test(diagnosticsText), false, '诊断包不应包含账号或凭据');

  const backupPath = path.join(dataDir, 'test-backup.zip');
  await writeFile(backupPath, backupBuffer);
  const invalidPath = path.join(dataDir, 'not-a-backup.zip');
  await writeFile(invalidPath, 'this is not a zip file');

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // 非法备份恢复用例会返回 400，浏览器记录一条资源加载失败日志
    if (text.includes('ERR_ABORTED') || text.includes('status of 400')) return;
    pageErrors.push(text.slice(0, 200));
  });
  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings [data-settings="diagnostics-title"]').click();
  await page.locator('#group-diagnostics-title').waitFor();
  await page.locator('#backup-card').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#backup-export').getAttribute('href'), '/api/backup/export');
  assert.equal(await page.locator('#diagnostics-export').getAttribute('href'), '/api/diagnostics/export');
  assert.equal(await page.locator('#backup-restore-merge').isVisible(), true);
  assert.equal(await page.locator('#backup-restore-replace').isVisible(), true);

  // 修改本地数据：追加一条本地笔记与标签，用于验证合并 / 覆盖差异
  await post(origin, '/api/reader/state', {
    bookId,
    notes: [
      { id: 'nt-1', chapter: 0, chapterTitle: '第一章', start: 1, end: 5, text: '备份划线', note: '备份想法', color: 'yellow' },
      { id: 'nt-2', chapter: 0, chapterTitle: '第一章', start: 6, end: 9, text: '本地划线', note: '本地想法', color: 'blue' },
    ],
  });

  // 1) 合并恢复：本地新增的笔记保留，备份里的数据回来
  const mergeChooser = page.waitForEvent('filechooser');
  await page.locator('#backup-restore-merge').click();
  await (await mergeChooser).setFiles(backupPath);
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.match(await page.locator('#confirm-dialog-title').textContent(), /合并恢复备份/);
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await page.locator('#backup-notice:not([hidden])').waitFor();
  assert.match(await page.locator('#backup-notice').textContent(), /已从「test-backup\.zip」恢复/);
  assert.match(await page.locator('#backup-status').textContent(), /已完成合并恢复/);
  assert.match(await page.locator('#backup-status').textContent(), /阅读数据 1 本/);
  let state = await (await fetch(new URL(`/api/reader/state?bookId=${bookId}`, origin))).json();
  assert.equal(state.book.notes.length, 2, '合并恢复应保留本地与备份的笔记并集');
  assert.equal(state.book.favorite, true);
  assert.deepEqual(state.book.tags, ['备份', '哲学']);
  assert.equal(state.book.progress.ratio, 0.4);

  // 2) 覆盖恢复：整体替换为备份内容（只剩备份中的一条笔记）
  const replaceChooser = page.waitForEvent('filechooser');
  await page.locator('#backup-restore-replace').click();
  await (await replaceChooser).setFiles(backupPath);
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.match(await page.locator('#confirm-dialog-title').textContent(), /覆盖恢复备份/);
  assert.equal(await page.locator('#confirm-dialog [data-confirm-ok]').getAttribute('class').then(value => value.includes('danger')), true);
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await page.waitForFunction(() => /已完成覆盖恢复/.test(document.querySelector('#backup-status').textContent));
  state = await (await fetch(new URL(`/api/reader/state?bookId=${bookId}`, origin))).json();
  assert.equal(state.book.notes.length, 1, '覆盖恢复应只保留备份中的笔记');
  assert.equal(state.book.notes[0].note, '备份想法');

  // 3) 非法备份：给出明确错误提示，不破坏现有数据
  const invalidChooser = page.waitForEvent('filechooser');
  await page.locator('#backup-restore-merge').click();
  await (await invalidChooser).setFiles(invalidPath);
  await page.locator('#confirm-dialog[open]').waitFor();
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await page.waitForFunction(() => /不是有效的 BookNest 备份文件|无法读取/.test(document.querySelector('#backup-notice').textContent));
  assert.equal(await page.locator('#backup-status').textContent(), '恢复失败');
  state = await (await fetch(new URL(`/api/reader/state?bookId=${bookId}`, origin))).json();
  assert.equal(state.book.notes.length, 1, '非法备份不应修改现有数据');

  await page.screenshot({ path: path.join(resultsDir, 'settings-backup.png') });

  // 4) 取消确认不发请求
  const cancelChooser = page.waitForEvent('filechooser');
  await page.locator('#backup-restore-merge').click();
  await (await cancelChooser).setFiles(backupPath);
  await page.locator('#confirm-dialog[open]').waitFor();
  await page.locator('#confirm-dialog [data-confirm-cancel]').click();
  await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#backup-status').textContent(), '恢复失败', '取消后状态不应变化');

  assert.deepEqual(pageErrors, []);
  console.log('check-backup OK：设置中心备份卡片、导出备份（内容与清单/不含敏感文件）、诊断包（环境/状态/报告/日志）、合并恢复、覆盖恢复、非法备份提示与取消确认');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
