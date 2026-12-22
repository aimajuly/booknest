// 阅读器（横向翻页）/ 侧栏折叠 / 书库书名开关 / 浮窗模式 UI 回归：自建演示服务 + 无头浏览器。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-reader-ui-'));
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
const parsePage = text => {
  const match = /^第 (\d+) \/ (\d+) 页$/.exec(text.trim());
  assert.ok(match, `页码文本格式应为「第 x / y 页」，实际：${text}`);
  return { page: Number(match[1]), pages: Number(match[2]) };
};

const paragraphs = (prefix, count) => Array.from({ length: count }, (_, i) => `<p>${prefix}第 ${i + 1} 段：${'这是用于验证阅读器分页、翻页、书签与阅读位置恢复的正文内容。'.repeat(2)}</p>`).join('');
const mockBook = id => ({
  id, kind: 'chapters', format: 'TXT', title: '阅读器测试书', author: '测试作者', language: 'zh',
  chapters: [
    { index: 0, title: '第一章 起点', html: `<section class="chapter" id="ch1"><h1>第一章 起点</h1>${paragraphs('第一章', 40).replace('</p>', '。<a id="fn-ref-1" href="#fn-1"><sup>(1)</sup></a></p>')}<p><a id="fn-1" href="#fn-ref-1">(1)</a> 这是测试脚注：科克托《八十小时环游地球记》的人道主义示例，点击引用应在原地显示注释。</p></section>` },
    { index: 1, title: '第二章 转折', html: `<section class="chapter" id="ch2"><h1>第二章 转折</h1><h2 id="anchor-two">小节二</h2>${paragraphs('第二章', 34)}</section>` },
  ],
  toc: [
    { title: '第一章 起点', depth: 1, chapter: 0, anchor: '' },
    { title: '第二章 转折', depth: 1, chapter: 1, anchor: 'anchor-two' },
  ],
});

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;

  // 预置一本可阅读的演示书籍（走主题书单演示下载，生成 .demo.txt）
  const search = await post(origin, '/api/booklists/search', { query: '科学', order: 'popular', page: 1 });
  const listUrl = search.booklists[0].url;
  const opened = await post(origin, '/api/booklists/books', { url: listUrl });
  await post(origin, '/api/booklists/download', { url: listUrl, ids: [opened.books[0].id] });
  await waitFor(async () => {
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return state.queue.jobs.some(job => job.status === 'completed') && library.total >= 1;
  });

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('ERR_ABORTED')) pageErrors.push(message.text().slice(0, 200)); });
  await page.route('**/api/reader/book/*', async route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: mockBook(id) });
  });
  // 避免首次打开的翻页提示干扰后续 toast 断言
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();

  // 1) 左侧栏折叠与展开、刷新后保持状态
  assert.equal(await page.locator('#sidebar-toggle').isVisible(), true, '侧栏折叠按钮应可见');
  await page.locator('#sidebar-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.sidebar === 'collapsed');
  assert.equal(await page.evaluate(() => document.querySelector('#sidebar').hasAttribute('inert')), true);
  await page.waitForFunction(() => Math.round(document.querySelector('main').getBoundingClientRect().left) <= 1);
  assert.equal(await page.locator('#sidebar-toggle').getAttribute('aria-label'), '展开侧栏');
  assert.equal(await page.locator('#sidebar-toggle .sidebar-toggle-text').count(), 0, '折叠按钮内不应再显示文字，只保留箭头角标');
  assert.equal(await page.locator('#sidebar-toggle .icon-expand').isVisible(), true, '折叠后应显示展开箭头');
  const toggleCentering = await page.evaluate(() => {
    const button = document.querySelector('#sidebar-toggle').getBoundingClientRect();
    const icon = document.querySelector('#sidebar-toggle .icon-expand').getBoundingClientRect();
    return {
      dx: Math.abs((button.left + button.width / 2) - (icon.left + icon.width / 2)),
      dy: Math.abs((button.top + button.height / 2) - (icon.top + icon.height / 2)),
      compact: button.height <= 60 && button.width <= 40,
    };
  });
  assert.ok(toggleCentering.dx <= 1 && toggleCentering.dy <= 1, `折叠角标箭头应水平垂直居中（偏移 ${toggleCentering.dx.toFixed(1)}, ${toggleCentering.dy.toFixed(1)}）`);
  assert.equal(toggleCentering.compact, true, '去掉文字后折叠角标应收缩为紧凑胶囊');
  await page.reload();
  await page.locator('#demo-banner:not([hidden])').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.sidebar), 'collapsed', '折叠状态应在刷新后保留');
  await page.locator('#sidebar-toggle').click();
  await page.waitForFunction(() => !document.documentElement.dataset.sidebar);
  await page.waitForFunction(() => Math.round(document.querySelector('main').getBoundingClientRect().left) > 100);
  assert.equal(await page.locator('#sidebar-toggle').getAttribute('aria-label'), '收起侧栏');

  // 2) 书库「显示书籍名称」开关
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  assert.equal(await page.locator('#library-show-titles').isChecked(), false);
  assert.equal(await page.locator('.library-tile-title').first().isVisible(), false, '默认不在封面下显示书名');
  await page.locator('#library-show-titles').check();
  assert.equal(await page.locator('.library-tile-title').first().isVisible(), true, '开启后应在封面下显示书名');
  await page.locator('#library-show-titles').uncheck();
  assert.equal(await page.locator('.library-tile-title').first().isVisible(), false);

  // 3) 双击书籍打开阅读器（不应先弹出详情对话框），正文按页排布
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('#library-book-dialog[open]'))), false, '双击不应先打开详情对话框');
  assert.equal(await page.locator('#reader-title').textContent(), '阅读器测试书');
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第一章 起点/);
  assert.match(await page.locator('#reader-prev').textContent(), /上一页/);
  assert.match(await page.locator('#reader-next').textContent(), /下一页/);
  const firstPosition = parsePage(await page.locator('#reader-position-text').textContent());
  assert.equal(firstPosition.page, 1, '首次打开应从第 1 页开始');
  assert.ok(firstPosition.pages >= 2, `第一章应分为多页，实际 ${firstPosition.pages}`);
  const mainPagesCh1 = firstPosition.pages;
  // 横向分页：内容以多列排布，没有纵向滚动条
  const layout = await page.evaluate(() => {
    const content = document.querySelector('#reader-content');
    const viewport = document.querySelector('#reader-viewport');
    return {
      columns: getComputedStyle(content).columnWidth,
      scrollWidth: content.scrollWidth,
      clientWidth: content.clientWidth,
      viewportWidth: viewport.clientWidth,
      stageScroll: document.querySelector('#reader-stage').scrollHeight - document.querySelector('#reader-stage').clientHeight,
    };
  });
  assert.equal(layout.scrollWidth > layout.clientWidth, true, '章节内容应横向溢出为多列');
  assert.equal(Math.abs(layout.clientWidth - layout.viewportWidth) <= 1, true, '单页宽度应等于阅读视口宽度');
  assert.ok(layout.stageScroll <= 1, '翻页模式下不应出现纵向滚动');

  // 4) 目录跳转
  await page.locator('#reader-toc-toggle').click();
  await page.locator('#reader-toc:not([hidden])').waitFor();
  assert.deepEqual(await page.locator('#reader-toc-list .reader-toc-item').allTextContents(), ['第一章 起点', '第二章 转折']);
  await page.locator('#reader-toc-list .reader-toc-item').nth(1).click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第二章 转折'));
  assert.match(await page.locator('#reader-content').textContent(), /第二章第 1 段/);
  const secondChapterFirst = parsePage(await page.locator('#reader-position-text').textContent());
  assert.equal(secondChapterFirst.page, 1, '目录跳回应落在章节首页');
  await page.locator('#reader-toc [data-reader-panel-close]').click();
  await page.locator('#reader-toc').waitFor({ state: 'hidden' });

  // 5) 上一页 / 下一页按钮与章节边界衔接
  assert.equal(await page.locator('#reader-prev').isEnabled(), true, '章节首页仍可翻到上一章末页');
  await page.locator('#reader-prev').click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第一章 起点'));
  await page.waitForTimeout(120);
  const ch1Last = parsePage(await page.locator('#reader-position-text').textContent());
  assert.equal(ch1Last.page, mainPagesCh1, `回退应落在第一章末页，实际 ${ch1Last.page}/${ch1Last.pages}`);
  await page.locator('#reader-next').click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第二章 转折'));
  await page.waitForTimeout(120);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 1, '第二章首页继续下一页');
  // 第二章末页时下一页按钮禁用
  await page.evaluate(() => {
    const btn = document.querySelector('#reader-next');
    for (let i = 0; i < 60 && !btn.disabled; i++) btn.click();
  });
  await page.waitForFunction(() => document.querySelector('#reader-next').disabled === true);
  assert.equal(await page.locator('#reader-next').isDisabled(), true, '全书末页下一页应禁用');

  // 6) 点击区域翻页 + 滑动手势 + 键盘 + 中间区域隐藏/显示工具栏
  await page.keyboard.press('Home'); // 回到全书首页
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第一章 起点'));
  await page.waitForTimeout(180);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 1);
  assert.equal(await page.locator('#reader-prev').isDisabled(), true, '全书首页上一页应禁用');
  const stageBox = await page.locator('#reader-stage').boundingBox();
  const clickAt = async ratioX => {
    await page.mouse.click(stageBox.x + stageBox.width * ratioX, stageBox.y + stageBox.height * 0.5);
    await page.waitForTimeout(260);
  };
  await clickAt(0.86);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '点击右侧区域应翻到下一页');
  assert.equal(await page.locator('#reader-bookmark-toggle').getAttribute('aria-pressed'), 'false');
  await clickAt(0.12);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 1, '点击左侧区域应翻回上一页');
  await clickAt(0.5);
  assert.equal(await page.evaluate(() => document.querySelector('#reader').dataset.chrome), 'hidden', '点击中间区域应隐藏工具栏');
  assert.equal(await page.locator('#reader-prev').isVisible(), false, '隐藏工具栏后页脚按钮不可见');
  await page.screenshot({ path: path.join(resultsDir, 'reader-immersive.png') });
  await clickAt(0.5);
  assert.equal(await page.evaluate(() => document.querySelector('#reader').dataset.chrome), 'visible', '再次点击中间区域应恢复工具栏');
  assert.equal(await page.locator('#reader-prev').isVisible(), true);
  // 键盘翻页
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(220);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '方向键右键应翻到下一页');
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(220);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 3, 'PageDown 应翻到下一页');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(220);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '方向键左键应翻回上一页');
  // 鼠标滚轮翻页
  await page.mouse.move(stageBox.x + stageBox.width * 0.5, stageBox.y + stageBox.height * 0.5);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(420);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 3, '向下滚轮应翻到下一页');
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(420);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '向上滚轮应翻回上一页');
  // 鼠标拖动保留给选中文字：拖动后不应翻页
  await page.mouse.move(stageBox.x + stageBox.width * 0.72, stageBox.y + stageBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + stageBox.width * 0.3, stageBox.y + stageBox.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '鼠标拖动选中文字不应触发翻页');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.screenshot({ path: path.join(resultsDir, 'reader-page-turn.png') });

  // 7) 书签添加 / 跳转 / 删除（按页记录与恢复）
  const bookmarkPosition = await page.locator('#reader-position-text').textContent();
  await page.locator('#reader-bookmark-toggle').click();
  await page.waitForFunction(() => document.querySelector('#reader-bookmark-count').textContent === '1');
  assert.equal(await page.locator('#reader-bookmark-toggle').getAttribute('aria-pressed'), 'true');
  await page.locator('#reader-next').click();
  await page.waitForTimeout(300);
  assert.notEqual(await page.locator('#reader-position-text').textContent(), bookmarkPosition);
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('.reader-bookmark-open').first().waitFor();
  assert.match(await page.locator('.reader-bookmark-item').first().innerText(), /第一章 起点/);
  const excerpt = await page.locator('.reader-bookmark-open span').first().textContent();
  assert.ok(excerpt.trim().length >= 4, '书签应记录当前页摘要');
  await page.locator('.reader-bookmark-open').first().click();
  await page.waitForTimeout(320);
  assert.equal(await page.locator('#reader-position-text').textContent(), bookmarkPosition, '点击书签应回到书签所在页');
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('#reader-bookmarks').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#reader-bookmark-toggle').getAttribute('aria-pressed'), 'true', '回到书签页后书签按钮应为选中态');

  // 8) 字体 / 字号 / 行距 / 背景主题，自动保存与恢复（调整排版后停留在同一内容位置）
  await page.locator('#reader-appearance-toggle').click();
  await page.locator('#reader-appearance:not([hidden])').waitFor();
  await page.locator('#reader-font-increase').click();
  await page.locator('#reader-font-increase').click();
  await page.locator('[data-reader-theme="sepia"]').click();
  await page.locator('[data-reader-font="sans"]').click();
  await page.locator('[data-reader-line="2.1"]').click();
  assert.equal(await page.locator('#reader-font-size-value').textContent(), '20');
  assert.equal(await page.locator('#reader').getAttribute('data-theme'), 'sepia');
  assert.equal(await page.locator('#reader').getAttribute('data-font'), 'sans');
  const paragraphStyle = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('#reader-content p'));
    return { fontSize: style.fontSize, lineHeight: style.lineHeight, textIndent: style.textIndent };
  });
  assert.equal(paragraphStyle.fontSize, '20px');
  assert.equal(paragraphStyle.lineHeight, '42px', '行距设置应作用于正文段落（20px × 2.1），而不是被全局段落行距覆盖');
  assert.equal(paragraphStyle.textIndent, '0px', '默认不缩进首行');
  await page.locator('[data-reader-indent="2"]').click();
  assert.equal(await page.locator('[data-reader-indent="2"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#reader-content p')).textIndent), '40px', '首行缩进 2 字符应等于 2 × 字号');
  await page.locator('[data-reader-indent="4"]').click();
  assert.equal(await page.locator('[data-reader-indent="4"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#reader-content p')).textIndent), '80px', '首行缩进 4 字符应等于 4 × 字号');
  assert.equal(await page.locator('#reader-indent-options [aria-pressed="true"]').count(), 1, '首行缩进选项应互斥');
  const positionAfterTypography = await page.locator('#reader-position-text').textContent();
  const parsedAfterTypography = parsePage(positionAfterTypography);
  assert.ok(parsedAfterTypography.pages >= 2, '调整字号后仍应保持多页分页');
  assert.ok(parsedAfterTypography.page > 1, `调整排版后不应跳回章节首页，实际 ${positionAfterTypography}`);
  await page.screenshot({ path: path.join(resultsDir, 'reader-appearance.png') });
  await page.locator('#reader-appearance-toggle').click();
  await page.waitForTimeout(500);
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(700);
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(800);
  assert.equal(await page.locator('#reader').getAttribute('data-theme'), 'sepia', '重开应恢复背景主题');
  assert.equal(await page.locator('#reader').getAttribute('data-font'), 'sans', '重开应恢复字体');
  assert.equal(await page.locator('#reader-font-size-value').textContent(), '20', '重开应恢复字号');
  const restoredTypography = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('#reader-content p'));
    return { lineHeight: style.lineHeight, textIndent: style.textIndent };
  });
  assert.equal(restoredTypography.lineHeight, '42px', '重开应恢复行距到正文段落');
  assert.equal(restoredTypography.textIndent, '80px', '重开应恢复首行缩进');
  assert.equal(await page.locator('[data-reader-indent="4"]').getAttribute('aria-pressed'), 'true', '重开应恢复首行缩进选中态');
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第一章 起点/, '重开应恢复章节');
  const restoredPosition = await page.locator('#reader-position-text').textContent();
  assert.equal(restoredPosition, positionAfterTypography, '重开应恢复同一页阅读位置');
  assert.equal(await page.locator('#reader-bookmark-count').textContent(), '1', '重开应保留书签');
  assert.match(await page.locator('#reader-toast').textContent(), /已恢复上次阅读位置/);
  // 8a) 划线 / 想法批注：选中文字工具条、多色划线、写想法、编辑、删除、点击高亮打开笔记面板
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Home');
  await page.waitForTimeout(220);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 1, '批注前回到第一章首页');
  const selectText = async (paragraphIndex, from, to) => {
    await page.evaluate(({ paragraphIndex, from, to }) => {
      const paragraph = document.querySelectorAll('#reader-content p')[paragraphIndex];
      const text = paragraph?.firstChild;
      if (!text) throw new Error('找不到可选择的正文');
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, to);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }, { paragraphIndex, from, to });
    await page.locator('#reader-selection:not([hidden])').waitFor({ timeout: 5000 });
  };
  await selectText(0, 2, 14);
  const barBox = await page.locator('#reader-selection').boundingBox();
  assert.ok(barBox.x >= 0 && barBox.y >= 0 && barBox.x + barBox.width <= 1440, '划线工具条应完整显示在视口内');
  await page.locator('#reader-selection .reader-color-dot[data-note-color="green"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#reader-content mark.reader-note-mark').length === 1);
  assert.equal(await page.locator('#reader-note-tab-count').textContent(), '1');
  assert.equal(await page.locator('#reader-selection').isVisible(), false, '创建划线后工具条应收起');
  assert.equal(await page.locator('#reader-content mark.reader-note-mark').first().getAttribute('data-color'), 'green');
  // 写想法
  await selectText(1, 0, 8);
  await page.locator('#reader-selection-note').click();
  await page.locator('#reader-selection-editor:not([hidden])').waitFor();
  await page.locator('#reader-selection .reader-color-dot[data-note-color="pink"]').click();
  await page.locator('#reader-selection-text').fill('这一句值得记住');
  await page.locator('#reader-selection-save').click();
  await page.waitForFunction(() => document.querySelectorAll('#reader-content mark.reader-note-mark').length === 2);
  assert.equal(await page.locator('#reader-note-tab-count').textContent(), '2');
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('#reader-bookmarks:not([hidden])').waitFor();
  await page.locator('#reader-tab-notes').click();
  await page.locator('#reader-note-list:not([hidden])').waitFor();
  assert.equal(await page.locator('.reader-note-item').count(), 2, '笔记面板应列出两条笔记');
  assert.match(await page.locator('.reader-note-item').nth(1).innerText(), /这一句值得记住/, '写想法应显示为笔记内容');
  await page.screenshot({ path: path.join(resultsDir, 'reader-notes.png') });
  // 编辑想法
  await page.locator('.reader-note-item').nth(1).locator('[data-note-action="edit"]').click();
  await page.locator('.reader-note-item').nth(1).locator('.reader-note-editor textarea').fill('这一句值得记住（已补充）');
  await page.locator('.reader-note-item').nth(1).locator('.reader-note-editor .reader-note-action.primary').click();
  await page.waitForFunction(() => document.querySelectorAll('.reader-note-item')[1]?.querySelector('.reader-note-thought')?.textContent.includes('已补充'));
  // 删除第一条纯划线，留下带想法的笔记
  await page.locator('.reader-note-item').nth(0).locator('[data-note-action="delete"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.reader-note-item').length === 1);
  await page.waitForFunction(() => document.querySelectorAll('#reader-content mark.reader-note-mark').length === 1);
  assert.equal(await page.locator('#reader-note-tab-count').textContent(), '1');
  // 点击正文高亮打开笔记面板并定位到对应笔记
  await page.locator('#reader-bookmarks [data-reader-panel-close]').click();
  await page.locator('#reader-bookmarks').waitFor({ state: 'hidden' });
  await page.locator('#reader-content mark.reader-note-mark').first().click();
  await page.locator('#reader-bookmarks:not([hidden])').waitFor();
  await page.locator('#reader-note-list:not([hidden])').waitFor();
  assert.equal(await page.locator('.reader-note-item.is-active').count(), 1, '点击高亮应高亮对应笔记');
  await page.locator('#reader-bookmarks [data-reader-panel-close]').click();
  await page.locator('#reader-bookmarks').waitFor({ state: 'hidden' });

  // 8a-2) 本书搜索：跨章匹配、摘要高亮、点击跳转与页内命中高亮
  await page.locator('#reader-toc-toggle').click();
  await page.locator('#reader-toc:not([hidden])').waitFor();
  await page.locator('#reader-book-search').fill('第二章第 1 段');
  await page.waitForFunction(() => document.querySelectorAll('.reader-search-hit').length === 1);
  assert.match(await page.locator('.reader-search-summary').textContent(), /找到 1 处/);
  assert.equal(await page.locator('#reader-toc-list').isVisible(), false, '搜索时应隐藏目录列表');
  assert.equal(await page.locator('#reader-search-results').isVisible(), true);
  assert.match(await page.locator('.reader-search-hit mark').first().textContent(), /第二章第 1 段/);
  await page.screenshot({ path: path.join(resultsDir, 'reader-search.png') });
  await page.locator('.reader-search-hit').first().click();
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第二章 转折'));
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#reader-content mark.reader-search-hit').count(), 1, '跳转后应高亮搜索命中文本');
  assert.match(await page.locator('#reader-content mark.reader-search-hit').textContent(), /第二章第 1 段/);
  // 回车按顺序跳到下一处
  await page.locator('#reader-book-search').fill('第二章第');
  await page.waitForFunction(() => document.querySelectorAll('.reader-search-hit').length > 1);
  await page.locator('#reader-book-search').press('Enter');
  await page.waitForFunction(() => document.querySelector('.reader-search-hit.is-current') !== null);
  const firstCurrent = await page.locator('.reader-search-hit.is-current').getAttribute('data-search-index');
  await page.locator('#reader-book-search').press('Enter');
  await page.waitForFunction(previous => document.querySelector('.reader-search-hit.is-current')?.getAttribute('data-search-index') !== previous, firstCurrent);
  // 清除搜索后恢复目录，再关闭面板并回到全书开头
  await page.locator('#reader-book-search-clear').click();
  await page.locator('#reader-toc-list:not([hidden])').waitFor();
  assert.equal(await page.locator('#reader-search-results').isVisible(), false);
  await page.locator('#reader-toc [data-reader-panel-close]').click();
  await page.locator('#reader-toc').waitFor({ state: 'hidden' });
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第一章 起点'));
  await page.waitForTimeout(200);
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 1);
  await page.screenshot({ path: path.join(resultsDir, 'reader-note-marks.png') });

  // 删除书签
  await page.locator('#reader-bookmarks-toggle').click();
  await page.locator('.reader-bookmark-delete').click();
  await page.waitForFunction(() => document.querySelector('#reader-bookmark-count').hidden === true);
  assert.equal(await page.locator('.reader-bookmark-empty').isVisible(), true);
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(700);

  // 8b) 重新打开：划线、想法与阅读状态持久化
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('#reader-note-tab-count').textContent(), '1', '重开应保留笔记数量');
  assert.equal(await page.locator('#reader-content mark.reader-note-mark').count(), 1, '重开应恢复第一页的划线高亮');

  // 8b-2) 脚注引用：原地浮框显示注释内容，不跳到章末，阅读位置保持不变
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Home');
  await page.waitForTimeout(240);
  const footnotePosition = await page.locator('#reader-position-text').textContent();
  const footnoteLink = page.locator('#reader-content a[href="#fn-1"]').first();
  assert.equal(await footnoteLink.textContent(), '(1)');
  await footnoteLink.click();
  await page.locator('#reader-footnote:not([hidden])').waitFor();
  assert.equal(await page.locator('#reader-footnote-title').textContent(), '注释 (1)');
  const footnoteText = await page.locator('#reader-footnote-body').innerText();
  assert.match(footnoteText, /科克托《八十小时环游地球记》的人道主义示例/, '浮框应显示目标注释正文');
  assert.doesNotMatch(footnoteText, /^\(1\)/, '注释标签应由浮框标题展示，正文不重复编号');
  assert.equal(await page.locator('#reader-position-text').textContent(), footnotePosition, '点击脚注不应离开当前阅读位置');
  const footnoteGeometry = await page.evaluate(() => {
    const pop = document.querySelector('#reader-footnote').getBoundingClientRect();
    const ref = document.querySelector('#reader-content a[href="#fn-1"]').getBoundingClientRect();
    return {
      pop: { left: pop.left, right: pop.right, top: pop.top, bottom: pop.bottom },
      ref: { left: ref.left, right: ref.right, top: ref.top, bottom: ref.bottom },
      placement: document.querySelector('#reader-footnote').dataset.placement,
      vw: window.innerWidth, vh: window.innerHeight,
    };
  });
  assert.ok(footnoteGeometry.pop.left >= 0 && footnoteGeometry.pop.right <= footnoteGeometry.vw + 1
    && footnoteGeometry.pop.top >= 0 && footnoteGeometry.pop.bottom <= footnoteGeometry.vh + 1, '脚注浮框应完整位于视口内');
  const footnoteGap = footnoteGeometry.placement === 'above'
    ? footnoteGeometry.ref.top - footnoteGeometry.pop.bottom
    : footnoteGeometry.pop.top - footnoteGeometry.ref.bottom;
  assert.ok(footnoteGap >= 4 && footnoteGap <= 30, `脚注浮框应贴近引用位置（间距 ${footnoteGap.toFixed(1)}px）`);
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(resultsDir, 'reader-footnote.png') });
  await page.keyboard.press('Escape');
  await page.locator('#reader-footnote').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#reader').isVisible(), true, 'Esc 只关闭脚注浮框，不退出阅读器');
  assert.equal(await page.locator('#reader-position-text').textContent(), footnotePosition, '关闭脚注浮框后阅读位置不变');
  // 再次打开后点击正文空白处：只收起浮框，不翻页/不切换沉浸模式
  await footnoteLink.click();
  await page.locator('#reader-footnote:not([hidden])').waitFor();
  await page.locator('#reader-content h1').click();
  await page.locator('#reader-footnote').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#reader-position-text').textContent(), footnotePosition, '点击别处关闭浮框不应翻页');
  assert.equal(await page.evaluate(() => document.querySelector('#reader').dataset.chrome), 'visible');
  // 关闭按钮收起并归还焦点；翻页时浮框自动收起
  await footnoteLink.click();
  await page.locator('#reader-footnote:not([hidden])').waitFor();
  await page.locator('#reader-footnote-close').click();
  await page.locator('#reader-footnote').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#reader-content a[href="#fn-1"]')), true, '关闭脚注浮框后焦点应回到引用处');
  await footnoteLink.click();
  await page.locator('#reader-footnote:not([hidden])').waitFor();
  await page.locator('#reader-next').click();
  await page.locator('#reader-footnote').waitFor({ state: 'hidden' });
  assert.equal(parsePage(await page.locator('#reader-position-text').textContent()).page, 2, '翻页后应自动收起脚注浮框');
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(700);

  // 8c) 书库阅读分类（未读 / 阅读中 / 已读）、手动打标签、收藏与「继续阅读」卡片
  await page.locator('.nav[data-view="library"]').click();
  await page.waitForFunction(() => document.querySelector('.reading-badge')?.textContent.includes('阅读中'), null, { timeout: 8000 });
  // 默认显示全部（全部按钮处于选中态）
  assert.equal(await page.locator('[data-library-quick=""]').getAttribute('aria-pressed'), 'true', '书库默认应显示全部书籍');
  for (const value of ['unread', 'reading', 'done', 'favorite']) {
    assert.equal(await page.locator(`[data-library-quick="${value}"]`).count(), 1, `缺少分类筛选按钮 ${value}`);
  }
  // 详情中手动打标签为未读并收藏
  await page.locator('.library-cover-tile .library-cover-open').first().click();
  await page.locator('#library-book-dialog[open]').waitFor();
  assert.equal(await page.locator('#library-book-details [data-reading-status="reading"]').getAttribute('aria-pressed'), 'true', '打开过的书应自动归为阅读中');
  await page.locator('#library-book-details [data-reading-status="unread"]').click();
  await page.waitForFunction(() => document.querySelector('#library-book-details [data-reading-status="unread"]')?.getAttribute('aria-pressed') === 'true');
  assert.match(await page.locator('#library-reading-summary').textContent(), /未读/);
  const detailFavorite = page.locator('#library-book-details .library-favorite-toggle');
  await detailFavorite.click();
  await page.waitForFunction(() => document.querySelector('#library-book-details .library-favorite-toggle')?.getAttribute('aria-pressed') === 'true');
  assert.match(await detailFavorite.textContent(), /已收藏/);
  await page.locator('#library-book-dialog form button[type="submit"]').click();
  await page.locator('#library-book-dialog').waitFor({ state: 'hidden' });
  const savedMeta = async () => page.evaluate(async () => {
    const data = await (await fetch('/api/library?page=1')).json();
    return data.items?.[0]?.reading || null;
  });
  await page.waitForFunction(() => document.querySelector('.reading-badge')?.textContent.includes('未读'));
  await page.waitForFunction(() => document.querySelector('.library-cover-tile .library-favorite-button')?.getAttribute('aria-pressed') === 'true');
  let meta = await savedMeta();
  assert.equal(meta.status, 'unread', '手动打标签后书库接口应返回未读');
  assert.equal(meta.favorite, true, '收藏状态应保存到书库阅读摘要');

  // 三个分类与收藏检索：默认全部；未读 1 本、已读 0 本、收藏 1 本
  await page.locator('[data-library-quick="done"]').click();
  await page.waitForFunction(() => document.querySelector('#local-library-results .empty-inline')?.textContent.includes('没有符合条件'));
  assert.equal(await page.locator('[data-library-quick="done"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.library-cover-tile').count(), 0, '已读分类下应没有书籍');
  await page.locator('[data-library-quick="unread"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  assert.equal(await page.locator('.library-cover-tile').count(), 1, '未读分类应匹配手动标记的书');
  await page.locator('[data-library-quick="favorite"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  assert.equal(await page.locator('.library-cover-tile .library-favorite-button').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-library-quick=""]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  assert.equal(await page.locator('[data-library-quick=""]').getAttribute('aria-pressed'), 'true');

  // 右键/更多菜单同样可以手动打标签与收藏（等待前序进度事件触发的书库刷新结束，避免菜单随卡片重绘关闭）
  await page.waitForTimeout(360);
  await page.locator('.library-cover-tile .book-menu-trigger').first().click();
  await page.locator('.command-menu').waitFor();
  const menuText = await page.locator('.command-menu').innerText();
  assert.match(menuText, /取消收藏/);
  assert.match(menuText, /标为未读/);
  assert.match(menuText, /标为阅读中/);
  assert.match(menuText, /标为已读/);
  await page.getByRole('menuitem', { name: '标为已读' }).click();
  await page.waitForFunction(() => document.querySelector('.reading-badge')?.textContent.includes('已读'));
  meta = await savedMeta();
  assert.equal(meta.status, 'done', '菜单应能把书手动标为已读');
  await page.waitForTimeout(360);
  await page.locator('.library-cover-tile .book-menu-trigger').first().click();
  await page.locator('.command-menu').waitFor();
  await page.getByRole('menuitem', { name: '标为阅读中' }).click();
  await page.waitForFunction(() => document.querySelector('.reading-badge')?.textContent.includes('阅读中'));
  meta = await savedMeta();
  assert.equal(meta.status, 'reading', '菜单应能把书手动标为阅读中');
  // 已读分类检索
  await page.locator('[data-library-quick="done"]').click();
  await page.waitForFunction(() => document.querySelector('#local-library-results .empty-inline')?.textContent.includes('没有符合条件'));
  await page.locator('[data-library-quick="reading"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#local-library-count')?.textContent.includes('1 本'));
  await page.locator('[data-library-quick=""]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.screenshot({ path: path.join(resultsDir, 'library-reading-status.png') });

  // 「继续阅读」卡片：展示最近阅读的书，点击直接续读
  const libraryTitle = await page.evaluate(async () => (await (await fetch('/api/library?page=1')).json()).items[0]?.title || '');
  assert.ok(libraryTitle.length > 0, '书库中应有一本书');
  await page.locator('.nav[data-view="search"]').click();
  await page.waitForFunction(title => document.querySelector('#desk-continue-value')?.textContent === title
    && (document.querySelector('#desk-continue-sub')?.textContent || '').includes('阅读中'), libraryTitle, { timeout: 8000 });
  assert.match(await page.locator('#desk-continue-sub').textContent(), /阅读中/);
  await page.screenshot({ path: path.join(resultsDir, 'continue-reading.png') });
  await page.locator('#desk-summary [data-desk-action="continue"]').click();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#reader-title').textContent(), '阅读器测试书');
  assert.match(await page.locator('#reader-position-text').textContent(), /^第 \d+ \/ \d+ 页$/);
  assert.equal(await page.locator('#reader-content mark.reader-note-mark').count(), 1, '续读应恢复划线高亮');
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(400);
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();

  // 9) 浮窗阅读（浏览器预览 fallback）：手机大小的独立浮窗，只有阅读页；可置顶、拖动、拖角缩放、调底色与不透明度
  await page.locator('#float-mode-toggle').click();
  await page.waitForFunction(() => document.body.classList.contains('floating-mode'));
  const frame = page.frameLocator('#floatApp');
  await frame.locator('body.float-window-page').waitFor({ timeout: 10000 });
  await frame.locator('#reader:not([hidden])').waitFor({ timeout: 10000 });
  await frame.locator('#reader-content > *').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(350);
  const floatChrome = await page.evaluate(() => {
    const el = document.querySelector('#floatFrame');
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      width: Math.round(rect.width), height: Math.round(rect.height), radius: style.borderRadius, opacity: style.opacity,
      hasNav: Boolean(document.querySelector('#floatNav')), hasSettingsPanel: Boolean(document.querySelector('#floatSettings')),
    };
  });
  assert.ok(floatChrome.width >= 320 && floatChrome.width <= 420, `浮窗初始宽度应接近手机大小，实际 ${floatChrome.width}`);
  assert.ok(floatChrome.height >= 640 && floatChrome.height <= 860, `浮窗初始高度应接近手机大小，实际 ${floatChrome.height}`);
  assert.equal(floatChrome.radius, '12px', '浮窗应为普通窗口形态，而不是圆角手机外壳');
  assert.equal(floatChrome.hasNav, false, '不应再出现手机式底部导航');
  assert.equal(floatChrome.hasSettingsPanel, false, '不应再有独立的手机外壳设置面板');
  const floatPage = await frame.locator('html').evaluate(() => {
    const reader = document.querySelector('#reader').getBoundingClientRect();
    return {
      floatWindow: document.documentElement.dataset.floatWindow,
      mainDisplay: getComputedStyle(document.querySelector('main')).display,
      topbarDisplay: getComputedStyle(document.querySelector('.topbar')).display,
      readerW: Math.round(reader.width), readerH: Math.round(reader.height), innerW: innerWidth, innerH: innerHeight,
      readerBg: getComputedStyle(document.querySelector('#reader')).backgroundColor,
      title: document.querySelector('#reader-title').textContent,
      pinVisible: getComputedStyle(document.querySelector('#reader-pin-toggle')).display !== 'none',
      pinPressed: document.querySelector('#reader-pin-toggle').getAttribute('aria-pressed'),
    };
  });
  assert.equal(floatPage.floatWindow, '1');
  assert.equal(floatPage.mainDisplay, 'none', '浮窗页不显示整套应用外壳，只显示阅读页');
  assert.equal(floatPage.topbarDisplay, 'none', '浮窗页不显示应用顶栏');
  assert.equal(floatPage.readerW, floatPage.innerW, '阅读页应铺满整个浮窗');
  assert.equal(floatPage.readerH, floatPage.innerH, '阅读页应铺满整个浮窗');
  assert.equal(/rgba\(|\//.test(floatPage.readerBg), false, `浮窗阅读背景应为不透明主题底色，避免透出残影文字（${floatPage.readerBg}）`);
  assert.equal(floatPage.title, '阅读器测试书');
  assert.equal(floatPage.pinVisible, true, '浮窗内应提供置顶按钮');
  assert.equal(floatPage.pinPressed, 'true', '浮窗默认置顶');
  // 浮窗内目录回第一章首页，并验证点击区域翻页
  await frame.locator('#reader-toc-toggle').click();
  await frame.locator('#reader-toc-list .reader-toc-item').first().click();
  await waitFor(async () => (await frame.locator('#reader-position-text').textContent()).startsWith('第 1 / '));
  // 窄窗口中选完目录会自动收起目录面板
  await frame.locator('#reader-toc').waitFor({ state: 'hidden' });
  const floatPosition = parsePage(await frame.locator('#reader-position-text').textContent());
  assert.ok(floatPosition.pages >= 2, `浮窗内应按页分页，实际 ${floatPosition.pages} 页`);
  assert.equal(floatPosition.page, 1);
  const floatStage = await frame.locator('#reader-stage').boundingBox();
  await page.mouse.click(floatStage.x + floatStage.width * 0.85, floatStage.y + floatStage.height * 0.5);
  await page.waitForTimeout(320);
  assert.equal(parsePage(await frame.locator('#reader-position-text').textContent()).page, 2, '浮窗内点击右侧应翻到下一页');
  await page.screenshot({ path: path.join(resultsDir, 'float-reader.png') });

  // 浮窗外观：阅读器外观面板内的浮窗底色与窗口不透明度（实时作用于浮窗本身）
  await frame.locator('#reader-appearance-toggle').click();
  await frame.locator('#reader-appearance:not([hidden])').waitFor();
  assert.equal(await frame.locator('#reader-float-appearance-group').isVisible(), true, '浮窗内阅读设置应包含浮窗底色与不透明度');
  await frame.locator('.reader-float-color[data-float-color="#dff1e3"]').click();
  await frame.locator('#reader-float-opacity').fill('75');
  await frame.locator('#reader-float-opacity').dispatchEvent('input');
  await page.waitForTimeout(250);
  assert.equal(await frame.locator('#reader-float-opacity-value').textContent(), '75%');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--float-bg-rgb').trim()), '223 241 227');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--float-opacity').trim()), '0.75');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#floatFrame')).opacity), '0.75', '窗口不透明度应作用于整个浮窗');
  const savedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('booknest.float') || 'null'));
  assert.equal(savedPrefs.bg, '#dff1e3');
  assert.equal(savedPrefs.opacity, 0.75);
  // 置顶开关
  await frame.locator('#reader-pin-toggle').click();
  await page.waitForTimeout(150);
  assert.equal(await frame.locator('#reader-pin-toggle').getAttribute('aria-pressed'), 'false', '点击置顶按钮应取消置顶');
  await frame.locator('#reader-pin-toggle').click();
  assert.equal(await frame.locator('#reader-pin-toggle').getAttribute('aria-pressed'), 'true');
  await frame.locator('#reader-appearance-toggle').click();
  await frame.locator('#reader-appearance').waitFor({ state: 'hidden' });

  // 拖动浮窗与拖动四角缩放
  const beforeDrag = await page.locator('#floatFrame').boundingBox();
  const dragBox = await page.locator('#float-window-drag').boundingBox();
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + dragBox.width / 2 - 90, dragBox.y + dragBox.height / 2 + 34, { steps: 6 });
  await page.mouse.up();
  const afterDrag = await page.locator('#floatFrame').boundingBox();
  assert.ok(Math.abs((afterDrag.x - beforeDrag.x) + 90) <= 3 && Math.abs((afterDrag.y - beforeDrag.y) - 34) <= 3, `拖动浮窗应跟随指针移动（${beforeDrag.x},${beforeDrag.y} → ${afterDrag.x},${afterDrag.y}）`);
  const resizeBox = await page.locator('#floatFrame [data-float-resize="se"]').boundingBox();
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x + resizeBox.width / 2 + 70, resizeBox.y + resizeBox.height / 2 + 50, { steps: 6 });
  await page.mouse.up();
  const afterResize = await page.locator('#floatFrame').boundingBox();
  assert.ok(Math.abs((afterResize.width - afterDrag.width) - 70) <= 4, `拖动右下角应放大浮窗宽度（${afterDrag.width} → ${afterResize.width}）`);
  assert.ok(Math.abs((afterResize.height - afterDrag.height) - 50) <= 4, `拖动右下角应放大浮窗高度（${afterDrag.height} → ${afterResize.height}）`);
  assert.ok(afterResize.width > 392, '缩放后浮窗应比初始手机尺寸更大');
  // 内容随浮窗尺寸重新分页
  await page.waitForTimeout(320);
  const resizedPages = parsePage(await frame.locator('#reader-position-text').textContent());
  assert.ok(resizedPages.page >= 1 && resizedPages.page <= resizedPages.pages, '缩放后页码应保持在该章范围内');
  await page.screenshot({ path: path.join(resultsDir, 'float-window-resized.png') });

  // 关闭浮窗：右上角关闭按钮退出阅读并关闭浮窗，应用恢复可用
  const positionBeforeClose = parsePage(await frame.locator('#reader-position-text').textContent());
  await frame.locator('#reader-close').click();
  await page.waitForFunction(() => document.querySelector('#floatFrame').hidden === true);
  await page.waitForFunction(() => !document.body.classList.contains('floating-mode'));
  assert.equal(await page.locator('#float-mode-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#library-show-titles').isVisible(), true, '关闭浮窗后应用界面恢复可见');
  // 浮窗尺寸与位置已记住：再次打开时沿用
  await page.waitForTimeout(400);
  await page.locator('#float-mode-toggle').click();
  await page.waitForFunction(() => document.body.classList.contains('floating-mode'));
  await frame.locator('#reader:not([hidden])').waitFor({ timeout: 10000 });
  await frame.locator('#reader-content > *').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(350);
  const reopened = await page.locator('#floatFrame').boundingBox();
  assert.ok(Math.abs(reopened.width - afterResize.width) <= 3 && Math.abs(reopened.height - afterResize.height) <= 3, `重开浮窗应沿用上次缩放后的尺寸（${reopened.width}×${reopened.height}）`);
  const reopenedPosition = parsePage(await frame.locator('#reader-position-text').textContent());
  assert.match(await frame.locator('#reader-chapter-label').textContent(), /第一章 起点/, '重开浮窗应回到上次阅读的章节');
  assert.ok(reopenedPosition.pages >= 1 && reopenedPosition.page >= 1, '重开浮窗应恢复阅读位置');
  assert.equal(await frame.locator('#reader-appearance').isVisible(), false, '重开浮窗后外观面板默认收起');
  await frame.locator('#reader-close').click();
  await page.waitForFunction(() => document.querySelector('#floatFrame').hidden === true);
  void positionBeforeClose;

  // 10) 阅读中直接进入浮窗：保持同一本书、同一章并延续阅读进度
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(700);
  assert.match(await page.locator('#reader-chapter-label').textContent(), /第一章 起点/);
  if (parsePage(await page.locator('#reader-position-text').textContent()).page === 1) {
    await page.locator('#reader-next').click();
    await page.waitForTimeout(300);
  }
  const beforeFloat = parsePage(await page.locator('#reader-position-text').textContent());
  assert.ok(beforeFloat.page > 1, '进入浮窗前应停在第 2 页或之后');
  await page.locator('#reader-float-toggle').click();
  await page.waitForFunction(() => document.body.classList.contains('floating-mode'));
  await frame.locator('#reader:not([hidden])').waitFor({ timeout: 10000 });
  await frame.locator('#reader-content > *').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.querySelector('#reader').hidden), true, '主窗口阅读器应已关闭，改由浮窗继续阅读');
  assert.equal(await frame.locator('#reader-title').textContent(), '阅读器测试书', '浮窗内应继续阅读同一本书');
  assert.match(await frame.locator('#reader-chapter-label').textContent(), /第一章 起点/, '浮窗内应保持同一章');
  const floatAfterSwitch = parsePage(await frame.locator('#reader-position-text').textContent());
  assert.ok(floatAfterSwitch.page > 1, `浮窗内应延续阅读进度（${floatAfterSwitch.page}/${floatAfterSwitch.pages}）`);
  await frame.locator('#reader-float-toggle').click();
  await page.waitForFunction(() => document.querySelector('#floatFrame').hidden === true);
  await page.waitForFunction(() => !document.body.classList.contains('floating-mode'));

  assert.deepEqual(pageErrors, []);
  console.log('check-reader OK：侧栏折叠/持久化、书库显示书名、双击阅读、横向分页、目录、上一页/下一页与章节衔接、点击区域/滚轮/键盘翻页、沉浸工具栏、书签按页增删跳转、字体字号行距主题与位置恢复、行距作用于正文段落与首行缩进 2/4 字符开关及持久化、脚注引用原地浮框（不离开当前阅读位置/视口内定位/点击别处与 Esc 关闭/关闭按钮归还焦点/翻页自动收起）、划线/想法批注增删改与点击高亮、书中搜索跨章跳转与回车逐条、阅读分类徽标/手动打标签/分类与收藏检索/收藏开关/继续阅读卡片、浮窗阅读（独立阅读窗/置顶/拖动/拖角缩放/底色与不透明度/尺寸记忆/阅读中切换浮窗）');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
