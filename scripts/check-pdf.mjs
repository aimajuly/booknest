// PDF 应用内阅读回归：离线渲染、翻页（按钮/点击区域/键盘）、页码跳转、目录、缩放、单双页、旋转、
// 夜间滤镜、书签、进度保存与恢复、书库阅读进度联动。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';
import { buildPdf } from '../test/fixtures/pdf.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-pdf-ui-'));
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
  await mkdir(books, { recursive: true });
  const pdfPath = path.join(dataDir, '测试文档.pdf');
  await writeFile(pdfPath, buildPdf({ pageCount: 5 }));
  // 受密码保护 / 损坏文件的错误提示由更小的坏文件验证
  const brokenPath = path.join(dataDir, '损坏文档.pdf');
  await writeFile(brokenPath, Buffer.from('%PDF-1.7\nthis is not a valid pdf body\n'));

  service = await startLibrary({ dataDir, version: '1.1.18', defaultDirectory: books, allowExports: false });
  const origin = service.origin;

  // 离线运行时的静态资源与 CSP
  const vendor = await fetch(new URL('/vendor/pdfjs/build/pdf.min.mjs', origin));
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get('content-type') || '', /javascript/);
  assert.equal((await fetch(new URL('/vendor/pdfjs/build/pdf.worker.min.mjs', origin))).status, 200);
  assert.equal((await fetch(new URL('/vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap', origin))).status, 200);
  assert.equal((await fetch(new URL('/vendor/pdfjs/../package.json', origin))).status, 404, '不应越权读取 vendor 之外的文件');
  const home = await fetch(origin);
  const csp = home.headers.get('content-security-policy') || '';
  assert.match(csp, /worker-src 'self'/, 'CSP 应允许同源 Worker');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/, 'CSP 应允许 PDF.js 的 wasm 编译');

  await post(origin, '/api/library/import-paths', { roots: [pdfPath], mode: 'link' });
  const item = await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return library.items?.find(entry => entry.format === 'PDF');
  }, 20000, 'PDF 未入库');
  const bookId = item.id;

  // 文件路由仍可内嵌读取
  const fileResponse = await fetch(new URL(`/api/library/files/${bookId}?inline=1`, origin));
  assert.equal(fileResponse.status, 200);
  assert.match(fileResponse.headers.get('content-type') || '', /application\/pdf/);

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

  // 打开 PDF：使用离线 pdfjs 渲染真实画布
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '1', null, { timeout: 20000 });
  await page.locator('#reader-pdf-status').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#reader-error').isVisible(), false, '正常 PDF 不应显示错误');
  assert.equal(await page.locator('#pdf-page-total').textContent(), '5');
  assert.equal(await page.locator('#pdf-page-input').inputValue(), '1');
  assert.match(await page.locator('#reader-chapter-label').textContent(), /PDF · 共 5 页/);
  assert.match(await page.locator('#reader-position-text').textContent(), /第 1 \/ 5 页/);
  assert.equal(await page.locator('#reader-progress-text').textContent(), '20%');
  assert.equal(await page.locator('[data-pdf-zoom="fit-page"]').getAttribute('aria-pressed'), 'true', '默认应为适页缩放');
  assert.equal(await page.locator('#pdf-prev').isDisabled(), true, '首页上一页应禁用');
  assert.equal(await page.locator('#reader-tts-toggle').isDisabled(), true, 'PDF 应禁用朗读');
  assert.equal(await page.locator('#reader-assistant-toggle').isDisabled(), true, 'PDF 应禁用读书助手');
  assert.equal(await page.locator('#reader-toc-toggle').isDisabled(), false, 'PDF 应可用目录');
  assert.equal(await page.locator('#reader-bookmark-toggle').isDisabled(), false, 'PDF 应可用书签');
  assert.equal(await page.locator('#reader-appearance-toggle').isDisabled(), false, 'PDF 应可用外观设置');

  // 画布真正有像素（非空白），适页时整页在视口内
  const initial = await page.evaluate(() => {
    const canvas = document.querySelector('.pdf-canvas');
    const viewport = document.querySelector('#reader-pdf-viewport');
    const rect = canvas.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    for (let index = 0; index < sample.length; index += 4 * 97) {
      const r = sample[index], g = sample[index + 1], b = sample[index + 2];
      if (Math.abs(r - g) > 20 || Math.abs(g - b) > 20 || r < 230) colored++;
    }
    return {
      rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height, right: rect.right, bottom: rect.bottom },
      view: { x: view.x, y: view.y, w: view.width, h: view.height, right: view.right, bottom: view.bottom },
      colored,
      zoomText: document.querySelector('#pdf-zoom-level').textContent,
      scroll: { top: viewport.scrollTop, left: viewport.scrollLeft, sw: viewport.scrollWidth, sh: viewport.scrollHeight, cw: viewport.clientWidth, ch: viewport.clientHeight, innerW: innerWidth, innerH: innerHeight },
    };
  });
  assert.ok(initial.colored > 200, `PDF 画布应有实际绘制内容（colorful=${initial.colored}）`);
  assert.ok(initial.rect.w > 300 && initial.rect.h > 400, '画布应有合理尺寸');
  assert.ok(initial.rect.x >= initial.view.x - 1 && initial.rect.right <= initial.view.right + 1, '适页时页面宽度应在视口内');
  assert.ok(initial.rect.y >= initial.view.y - 1 && initial.rect.bottom <= initial.view.bottom + 1, '适页时页面高度应在视口内');
  assert.ok(initial.scroll.sw <= initial.scroll.cw + 1 && initial.scroll.sh <= initial.scroll.ch + 1, '适页时不应出现滚动溢出');
  assert.match(initial.zoomText, /^\d+%$/);
  await page.screenshot({ path: path.join(resultsDir, 'pdf-reader.png') });

  // 下一页按钮、键盘、点击区域与底部翻页按钮
  await page.locator('#pdf-next').click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '2');
  assert.equal(await page.locator('#pdf-page-input').inputValue(), '2');
  assert.match(await page.locator('#reader-position-text').textContent(), /第 2 \/ 5 页/);
  assert.equal(await page.locator('#reader-progress-text').textContent(), '40%');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '3');
  const stageBox = await page.locator('#reader-stage').boundingBox();
  await page.mouse.click(stageBox.x + stageBox.width * 0.88, stageBox.y + stageBox.height * 0.5);
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '4');
  await page.mouse.click(stageBox.x + stageBox.width * 0.1, stageBox.y + stageBox.height * 0.5);
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '3');
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '5');
  assert.equal(await page.locator('#pdf-next').isDisabled(), true, '末页下一页应禁用');
  assert.equal(await page.locator('#reader-next').isDisabled(), true, '底部下一页在末页应禁用');
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '1');
  await page.locator('#reader-next').click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '2');
  await page.locator('#reader-prev').click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '1');

  // 页码输入：合法跳转、非法校验、Esc 复原
  await page.locator('#pdf-page-input').fill('4');
  await page.locator('#pdf-page-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '4');
  assert.match(await page.locator('#reader-position-text').textContent(), /第 4 \/ 5 页/);
  assert.equal(await page.locator('#reader-progress-text').textContent(), '80%');
  await page.locator('#pdf-page-input').fill('9');
  await page.locator('#pdf-page-input').press('Enter');
  assert.equal(await page.locator('#pdf-page-input').getAttribute('aria-invalid'), 'true', '越界页码应标记错误');
  assert.match(await page.locator('#reader-toast').textContent(), /请输入 1–5 之间的页码/);
  assert.equal(await page.locator('.pdf-canvas').getAttribute('data-page'), '4', '非法输入不应翻页');
  await page.locator('#pdf-page-input').fill('abc');
  await page.locator('#pdf-page-input').press('Enter');
  assert.equal(await page.locator('.pdf-canvas').getAttribute('data-page'), '4');
  await page.locator('#pdf-page-input').press('Escape');
  assert.equal(await page.locator('#pdf-page-input').inputValue(), '4', 'Esc 应恢复当前页码');

  // 目录：标题、页码与跳转、当前章节高亮
  await page.locator('#reader-toc-toggle').click();
  await page.locator('#reader-toc:not([hidden])').waitFor();
  assert.equal(await page.locator('#reader-toc-title').textContent(), '目录');
  assert.equal(await page.locator('#reader-toc .reader-panel-search').isVisible(), false, 'PDF 目录面板不显示文字搜索框');
  const tocItems = page.locator('#reader-toc-list .reader-toc-item');
  assert.equal(await tocItems.count(), 3);
  assert.deepEqual(await tocItems.allTextContents(), ['Chapter One1', 'Chapter Two2', '第二章 中文标题3']);
  await tocItems.nth(1).click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '2');
  assert.equal(await tocItems.nth(1).getAttribute('aria-current'), 'true', '当前页对应目录项应高亮');
  await page.screenshot({ path: path.join(resultsDir, 'pdf-toc.png') });
  await page.locator('#reader-toc [data-reader-panel-close]').click();
  await page.locator('#reader-toc').waitFor({ state: 'hidden' });

  // 外观设置：PDF 隐藏文字排版项、显示 PDF 页面设置；夜间滤镜
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-reader-text-setting]').first().isVisible(), false, 'PDF 应隐藏字体字号等文字排版设置');
  assert.equal(await page.locator('#reader-pdf-settings').isVisible(), true, 'PDF 应显示页面布局/缩放/旋转设置');
  assert.equal(await page.locator('#reader-theme-options').isVisible(), true, 'PDF 仍可切换背景主题');

  await page.locator('[data-reader-theme="dark"]').click();
  await page.waitForTimeout(300);
  const darkFilter = await page.locator('.pdf-canvas').evaluate(canvas => getComputedStyle(canvas).filter);
  assert.match(darkFilter, /invert\(1\)/, '夜间主题应以反色滤镜作用于 PDF 页面');
  await page.screenshot({ path: path.join(resultsDir, 'pdf-night.png') });
  await page.locator('[data-reader-theme="paper"]').click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.pdf-canvas').evaluate(canvas => getComputedStyle(canvas).filter), 'none', '纸白主题不应有滤镜');

  // 缩放：适宽、100%、工具条加减与恢复适宽
  await page.locator('[data-pdf-zoom="fit-width"]').click();
  await page.waitForFunction(() => document.querySelector('[data-pdf-zoom="fit-width"]').getAttribute('aria-pressed') === 'true');
  await page.waitForTimeout(350);
  const fitWidth = await page.evaluate(() => {
    const canvas = document.querySelector('.pdf-canvas').getBoundingClientRect();
    const viewport = document.querySelector('#reader-pdf-viewport');
    const view = viewport.getBoundingClientRect();
    const style = getComputedStyle(viewport);
    const innerWidth = view.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { canvasW: canvas.width, innerWidth, zoom: document.querySelector('#pdf-zoom-level').textContent, overflowX: viewport.scrollWidth > viewport.clientWidth + 1 };
  });
  assert.ok(Math.abs(fitWidth.canvasW - fitWidth.innerWidth) <= 2, `适宽时页面宽度应贴合视口（${fitWidth.canvasW} vs ${fitWidth.innerWidth}）`);
  assert.equal(fitWidth.overflowX, false, '适宽不应出现横向滚动条');
  await page.locator('[data-pdf-zoom="actual"]').click();
  await page.waitForFunction(() => document.querySelector('#pdf-zoom-level').textContent === '100%');
  const actualWidth = await page.evaluate(() => document.querySelector('.pdf-canvas').getBoundingClientRect().width);
  assert.ok(Math.abs(actualWidth - 400 * 96 / 72) <= 2, `100% 缩放时页面宽度应约为 533px（实际 ${actualWidth}）`);
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance').waitFor({ state: 'hidden' });
  await page.locator('#pdf-zoom-in').click();
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#pdf-zoom-level').textContent, 10) === 110);
  assert.equal(await page.locator('[data-pdf-zoom="actual"]').getAttribute('aria-pressed'), 'true', '工具条缩放后应进入百分比缩放');
  await page.locator('#pdf-zoom-out').click();
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#pdf-zoom-level').textContent, 10) === 100);
  await page.keyboard.press('+');
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#pdf-zoom-level').textContent, 10) === 110);
  await page.keyboard.press('-');
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#pdf-zoom-level').textContent, 10) === 100);
  await page.locator('#pdf-zoom-level').click();
  await page.waitForFunction(() => document.querySelector('[data-pdf-zoom="fit-width"]').getAttribute('aria-pressed') === 'true');

  // 双页布局：封面单页、其后 2-3 / 4-5 成对，进度按可见页计算
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance').waitFor({ state: 'visible' });
  await page.locator('[data-pdf-layout="double"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.pdf-canvas').length === 2 && document.querySelector('.pdf-spread')?.dataset.layout === 'double');
  // 当前在第 2 页：双页模式自动组成 2-3 跨页
  assert.deepEqual(await page.locator('.pdf-canvas').evaluateAll(nodes => nodes.map(node => node.dataset.page)), ['2', '3']);
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelectorAll('.pdf-canvas').length === 1 && document.querySelector('.pdf-canvas')?.dataset.page === '1');
  assert.equal(await page.locator('#pdf-page-input').inputValue(), '1', '双页模式下封面仍单独显示');
  await page.locator('#pdf-page-input').fill('2');
  await page.locator('#pdf-page-input').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.pdf-canvas').length === 2);
  assert.deepEqual(await page.locator('.pdf-canvas').evaluateAll(nodes => nodes.map(node => node.dataset.page)), ['2', '3']);
  assert.match(await page.locator('#reader-position-text').textContent(), /第 2–3 \/ 5 页/);
  assert.equal(await page.locator('#reader-progress-text').textContent(), '60%', '双页进度应按跨页末页计算');
  const spreadBoxes = await page.locator('.pdf-canvas').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
  }));
  assert.ok(spreadBoxes[1].x > spreadBoxes[0].x + spreadBoxes[0].w, '双页应左右并排显示');
  assert.ok(Math.abs(spreadBoxes[0].y - spreadBoxes[1].y) <= 1, '双页应顶端对齐');
  await page.screenshot({ path: path.join(resultsDir, 'pdf-spread.png') });
  await page.locator('#pdf-next').click();
  await page.waitForFunction(() => {
    const pages = [...document.querySelectorAll('.pdf-canvas')].map(node => node.dataset.page);
    return pages.length === 2 && pages[0] === '4' && pages[1] === '5';
  });
  assert.equal(await page.locator('#reader-progress-text').textContent(), '100%');
  assert.equal(await page.locator('#pdf-next').isDisabled(), true);
  await page.locator('#pdf-prev').click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '2');

  // 页面旋转 90° 后横竖比例交换（输入页码后设置面板自动收起，这里重新打开）
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance').waitFor({ state: 'visible' });
  const portrait = await page.evaluate(() => {
    const rect = document.querySelector('.pdf-canvas').getBoundingClientRect();
    return { w: rect.width, h: rect.height };
  });
  assert.ok(portrait.h > portrait.w, '未旋转时页面应为纵向');
  await page.locator('[data-pdf-rotate="90"]').click();
  await page.waitForFunction(() => {
    const rect = document.querySelector('.pdf-canvas').getBoundingClientRect();
    return rect.width > rect.height;
  });
  await page.locator('[data-pdf-rotate="0"]').click();
  await page.waitForFunction(() => {
    const rect = document.querySelector('.pdf-canvas').getBoundingClientRect();
    return rect.height > rect.width;
  });
  // 回到单页 + 适页
  await page.locator('[data-pdf-layout="single"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.pdf-canvas').length === 1 && document.querySelector('.pdf-spread')?.dataset.layout === 'single');
  await page.locator('[data-pdf-zoom="fit-page"]').click();
  await page.waitForFunction(() => document.querySelector('[data-pdf-zoom="fit-page"]').getAttribute('aria-pressed') === 'true');
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance').waitFor({ state: 'hidden' });

  // 书签：添加、列表、跳转、笔记页签隐藏
  await page.locator('#pdf-page-input').fill('3');
  await page.locator('#pdf-page-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '3');
  await page.locator('#reader-bookmark-toggle').click();
  await page.waitForFunction(() => document.querySelector('#reader-bookmark-toggle').getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('#reader-bookmark-count').textContent(), '1');
  await page.locator('#pdf-page-input').fill('5');
  await page.locator('#pdf-page-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '5');
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('#reader-bookmarks:not([hidden])').waitFor();
  assert.equal(await page.locator('#reader-tab-notes').isVisible(), false, 'PDF 不显示笔记页签');
  assert.equal(await page.locator('#reader-note-list').isVisible(), false);
  const bookmarkItem = page.locator('#reader-bookmark-list .reader-bookmark-item').first();
  assert.equal(await bookmarkItem.locator('strong').textContent(), '第二章 中文标题', '书签标题应取所在目录标题');
  assert.equal(await bookmarkItem.locator('span').textContent(), '第 3 页 · 共 5 页');
  await bookmarkItem.locator('.reader-bookmark-open').click();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '3');
  await page.locator('#reader-bookmarks [data-reader-panel-close]').click();
  await page.locator('#reader-bookmarks').waitFor({ state: 'hidden' });

  // 进度保存与恢复：到第 4 页后关闭，书库进度同步，重新打开恢复第 4 页（并保留书签）
  await page.locator('#pdf-page-input').fill('4');
  await page.locator('#pdf-page-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '4');
  await waitFor(async () => {
    const state = await (await fetch(new URL(`/api/reader/state?bookId=${bookId}`, origin))).json();
    return state.book?.progress?.percent === 0.8 && state.book?.progress?.chapter === 3;
  }, 8000, 'PDF 进度未保存到服务端');
  const libraryProgress = await waitFor(async () => {
    const library = await (await fetch(new URL('/api/library', origin))).json();
    const entry = library.items?.find(row => row.id === bookId);
    return entry?.reading?.percent === 0.8 && entry?.reading?.status === 'reading' ? entry : null;
  }, 8000, '书库未同步 PDF 阅读进度');
  assert.equal(libraryProgress.format, 'PDF');
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  // 刷新书库后重新打开
  await page.reload();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  assert.match(await page.locator('.library-cover-tile .reading-badge').first().textContent(), /^阅读中/, '书库卡片应显示 PDF 为阅读中');
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('.pdf-canvas')?.dataset.page === '4', null, { timeout: 20000 });
  assert.equal(await page.locator('#pdf-page-input').inputValue(), '4', '重开应恢复上次阅读页');
  assert.match(await page.locator('#reader-position-text').textContent(), /第 4 \/ 5 页/);
  assert.equal(await page.locator('#reader-toast').isVisible(), true);
  assert.match(await page.locator('#reader-toast').textContent(), /已恢复上次阅读位置 · 第 4 \/ 5 页/);
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('#reader-bookmarks:not([hidden])').waitFor();
  assert.equal(await page.locator('#reader-bookmark-list .reader-bookmark-item').count(), 1, '重开应保留书签');
  await page.locator('#reader-bookmarks [data-reader-panel-close]').click();
  assert.equal(await page.locator('#reader-bookmark-toggle').getAttribute('aria-pressed'), 'false', '第 4 页没有书签');

  // 关闭后打开损坏的 PDF：应显示错误而不是空白
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await post(origin, '/api/library/import-paths', { roots: [brokenPath], mode: 'link' });
  await page.reload();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.library-cover-tile').length >= 2, null, { timeout: 15000 });
  const brokenTile = page.locator('.library-cover-tile').filter({ hasText: '损坏文档' }).first();
  assert.equal(await brokenTile.count(), 1, '损坏的 PDF 也应出现在书库以便验证错误提示');
  await brokenTile.locator('.library-cover-open').dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-error:not([hidden])').waitFor({ timeout: 15000 });
  assert.match(await page.locator('#reader-error-text').textContent(), /无法读取这份 PDF：/);
  assert.equal(await page.locator('#reader-error-title').textContent(), '无法打开这份 PDF');
  await page.locator('#reader-error-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });

  assert.deepEqual(pageErrors, []);
  console.log('check-pdf OK：离线 pdfjs 渲染、CSP/Worker、翻页（按钮/键盘/点击区域/页码输入与校验）、目录跳转与高亮、适宽/适页/100%/缩放按钮与快捷键、双页跨页与进度、旋转、夜间滤镜、书签与跳转、进度保存与重开恢复、书库进度联动、损坏 PDF 错误提示');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
