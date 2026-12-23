// 无障碍走查：主要视图可访问名称/重复 ID/图片 alt、地标语义、键盘路径、对话框焦点与模态行为、阅读器键盘与焦点圈。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-a11y-'));
let service, browser;

const now = '2026-12-22T08:00:00.000Z';
const libraryItems = [
  {
    id: 'a11y-book-1', title: '无障碍测试书', filename: 'a11y.epub', format: 'EPUB', author: '测试作者',
    availability: 'available', addedAt: now, downloadedAt: now,
    reading: { status: 'reading', percent: 0.35, favorite: false, tags: [], hasProgress: true },
  },
];

const accessibleNameScan = () => {
  const visible = el => el.getClientRects().length > 0 && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden';
  const name = el => {
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const text = labelledby.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
      if (text) return text;
    }
    if (el.labels && el.labels.length) {
      const text = [...el.labels].map(label => label.textContent.trim()).join(' ').trim();
      if (text) return text;
    }
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text;
    const title = (el.getAttribute('title') || '').trim();
    if (title) return title;
    const placeholder = (el.getAttribute('placeholder') || '').trim();
    if (placeholder) return placeholder;
    return '';
  };
  const unnamed = [];
  for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role="button"], [role="tab"], [tabindex]:not([tabindex="-1"])')) {
    if (!visible(el)) continue;
    if (!name(el)) unnamed.push({ tag: el.tagName, id: el.id, cls: String(el.className).slice(0, 50), html: el.outerHTML.slice(0, 100) });
  }
  const images = [...document.querySelectorAll('img')].filter(img => visible(img) && !img.hasAttribute('alt'))
    .map(img => img.outerHTML.slice(0, 100));
  const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
  const seen = new Set();
  const duplicates = [];
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"]:not([hidden])')].filter(visible)
    .filter(dialog => !name(dialog)).map(dialog => dialog.id || dialog.className);
  return { unnamed, images, duplicates, dialogs };
};

try {
  await mkdir(path.resolve('test-results'), { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  browser = await launchBrowser({ headless: true, systemBrowser: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.route('**/api/library?*', route => route.fulfill({ json: { items: libraryItems, page: 1, pages: 1, total: libraryItems.length } }));
  await page.route('**/api/reader/book/*', route => route.fulfill({
    json: {
      id: 'a11y-book-1', kind: 'chapters', format: 'EPUB', title: '无障碍测试书', author: '测试作者', language: 'zh',
      chapters: [{
        index: 0, title: '第一章',
        html: `<section class="chapter"><h1>第一章</h1>${Array.from({ length: 24 }, (_, i) => `<p>第 ${i + 1} 段：用于验证阅读器键盘翻页与焦点圈的无障碍测试正文内容，长度足够分页。</p>`).join('')}</section>`,
      }],
      toc: [{ title: '第一章', depth: 1, chapter: 0, anchor: '' }],
    },
  }));
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.waitForTimeout(500);

  // 1) 地标语义
  const landmarks = await page.evaluate(() => ({
    main: document.querySelectorAll('main').length,
    navLabelled: [...document.querySelectorAll('nav')].every(nav => Boolean(nav.getAttribute('aria-label') || nav.getAttribute('aria-labelledby'))),
    sidebar: Boolean(document.querySelector('aside#taskRail')),
  }));
  assert.equal(landmarks.main, 1, '页面应只有一个 main 地标');
  assert.equal(landmarks.navLabelled, true, '每个 nav 地标应有可访问名称');
  assert.equal(landmarks.sidebar, true, '右栏应为 aside 地标');

  // 2) 八个主要视图：可访问名称、图片 alt、重复 ID、可见对话框名称
  for (const view of ['search', 'library', 'queue', 'booklists', 'booklist', 'notes', 'transfer', 'settings']) {
    await page.locator(`.nav[data-view="${view}"]`).first().click();
    await page.waitForTimeout(320);
    const result = await page.evaluate(accessibleNameScan);
    assert.deepEqual(result.unnamed, [], `${view} 视图存在缺少可访问名称的交互控件：${JSON.stringify(result.unnamed)}`);
    assert.deepEqual(result.images, [], `${view} 视图存在缺少 alt 的图片：${JSON.stringify(result.images)}`);
    assert.deepEqual(result.duplicates, [], `${view} 视图存在重复 ID：${JSON.stringify(result.duplicates)}`);
    assert.deepEqual(result.dialogs, [], `${view} 视图存在无名称对话框：${JSON.stringify(result.dialogs)}`);
  }

  // 3) 书库详情：键盘打开、模态焦点圈、Esc 关闭并归还焦点
  await page.locator('.nav[data-view="library"]').click();
  const trigger = page.locator('#local-library-results .library-cover-open').first();
  await trigger.waitFor();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.locator('#library-book-dialog[open]').waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelector('#library-book-dialog').matches(':modal')), true);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('#library-book-dialog'))), true, '打开后焦点应进入对话框');
  assert.equal(await page.locator('#library-book-dialog').getAttribute('aria-labelledby'), 'library-book-title');
  for (let index = 0; index < 10; index += 1) {
    await page.keyboard.press('Tab');
    const inBackground = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) return false;
      return !active.closest('#library-book-dialog');
    });
    assert.equal(inBackground, false, 'Tab 不应聚焦到对话框外的背景控件');
  }
  await page.keyboard.press('Escape');
  await page.locator('#library-book-dialog:not([open])').waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('#local-library-results .library-cover-open')?.getAttribute('aria-expanded') === 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('#local-library-results') !== null), true, '关闭后焦点应回到触发卡片');

  // 4) 确认对话框：焦点进入、Esc 关闭并归还焦点
  await page.locator('.nav[data-view="settings"]').click();
  const clearButton = page.locator('#account-clear');
  await clearButton.waitFor();
  await clearButton.click();
  await page.locator('#confirm-dialog[open]').waitFor();
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('#confirm-dialog'))), true, '确认对话框打开后焦点应进入');
  assert.ok(await page.locator('#confirm-dialog').getAttribute('aria-labelledby'), '确认对话框应有 aria-labelledby');
  await page.keyboard.press('Escape');
  await page.locator('#confirm-dialog:not([open])').waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.activeElement === document.querySelector('#account-clear'));

  // 5) 阅读器：键盘打开、对话框语义、Tab 焦点圈、方向键翻页、Esc 关闭回焦
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('#local-library-results .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content p').first().waitFor();
  await page.waitForTimeout(450);
  assert.equal(await page.locator('#reader').getAttribute('role'), 'dialog');
  assert.equal(await page.locator('#reader').getAttribute('aria-modal'), 'true');
  assert.ok(await page.locator('#reader').getAttribute('aria-labelledby'), '阅读器应有可访问名称');
  for (let index = 0; index < 16; index += 1) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('#reader'))), true, 'Tab 应被限制在阅读器内');
  }
  const pageBefore = await page.locator('#reader-position-text').textContent();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  assert.notEqual(await page.locator('#reader-position-text').textContent(), pageBefore, '方向键应可翻页');
  await page.locator('#reader-close').focus();
  await page.keyboard.press('Escape');
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('#local-library-results') !== null), true, '关闭阅读器后焦点应回到书库');
  await page.close();

  // 6) 读屏错误关联：搜索空提交的 aria-invalid + aria-describedby
  {
    const p = await context.newPage();
    await p.goto(origin);
    await p.waitForTimeout(400);
    await p.locator('#search-submit').click();
    await p.locator('#search-query-error:not([hidden])').waitFor();
    const linked = await p.evaluate(() => {
      const input = document.querySelector('#query');
      const error = document.querySelector('#search-query-error');
      return { invalid: input.getAttribute('aria-invalid'), describedby: input.getAttribute('aria-describedby'), role: error.getAttribute('role'), id: error.id };
    });
    assert.equal(linked.invalid, 'true');
    assert.match(linked.describedby, new RegExp(linked.id));
    assert.equal(linked.role, 'alert');
    await p.close();
  }

  assert.deepEqual(pageErrors, [], `页面不应出现脚本错误：${pageErrors.join('；')}`);
  console.log('check-a11y OK：地标语义、8 视图可访问名称/alt/重复 ID/对话框命名、书库详情与确认对话框焦点进入/Esc 归还、阅读器键盘打开/Tab 焦点圈/方向键翻页/关闭回焦、搜索错误 aria 关联');
} finally {
  await browser?.close();
  await service?.close();
  await rm(dataDir, { recursive: true, force: true });
}
