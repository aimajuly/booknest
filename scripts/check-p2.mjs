// P2 打磨回归：移动端书桌摘要折叠、toast 避让右栏、设置表单 dirty/已保存/忙态、搜索空输入内联提示、空态行动按钮、书库详情模态一致、token 与组件对照页。
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-p2-ui-'));
const resultsDir = path.resolve('test-results');
let service, browser;

const now = '2026-12-22T08:00:00.000Z';
const libraryItems = [
  {
    id: 'p2-book-1', title: 'P2 对齐测试书', filename: 'p2-book-1.epub', format: 'EPUB', author: '测试作者',
    availability: 'available', addedAt: now, downloadedAt: now,
    reading: { status: 'reading', percent: 0.4, favorite: false, tags: [], hasProgress: true },
  },
];
const rounded = value => Math.round(value * 10) / 10;

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.waitForTimeout(400);

  // 1) 搜索空输入：内联提示 + aria-invalid/describedby + 焦点归还；输入后立即消失
  await page.locator('.nav[data-view="search"]').click();
  await page.locator('#query').fill('');
  await page.locator('#search-submit').click();
  await page.locator('#search-query-error:not([hidden])').waitFor();
  assert.equal(await page.locator('#query').getAttribute('aria-invalid'), 'true');
  assert.match(await page.locator('#query').getAttribute('aria-describedby') || '', /search-query-error/);
  assert.match(await page.locator('#search-query-error').textContent(), /请输入书名、作者或 ISBN/);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'query');
  assert.equal(await page.locator('#toast .toast-item.error').count(), 0, '搜索空输入不再只靠底部 toast');
  await page.locator('#query').fill('x');
  await page.locator('#search-query-error').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#query').getAttribute('aria-invalid'), null);

  // 2) 搜索空结果：显示生效筛选数量，提供「清除全部筛选」「修改搜索」
  await page.route('**/api/search', async route => {
    let body = {};
    try { body = route.request().postDataJSON() || {}; } catch { /* ignore */ }
    if (String(body.query || '').startsWith('zzzz-no-result')) {
      return route.fulfill({ json: { books: [], page: 1, hasNext: false } });
    }
    return route.continue();
  });
  await page.locator('#query').fill('zzzz-no-result');
  await page.locator('#search-submit').click();
  await page.locator('#search-empty:not([hidden])').waitFor();
  assert.equal(await page.locator('#search-empty-clear').isVisible(), false, '无筛选时不需要清除筛选按钮');
  await page.locator('#search-empty-edit').click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'query', '修改搜索应聚焦输入框');
  await page.locator('#toggle-filters').click();
  await page.locator('#search-filters [name="format"]').selectOption('EPUB');
  await page.locator('#search-submit').click();
  await page.waitForFunction(() => /1 个筛选条件/.test(document.querySelector('#search-empty-copy')?.textContent || ''));
  await page.locator('#search-empty-clear').waitFor();
  await page.locator('#search-empty-clear').click();
  await page.waitForFunction(() => document.querySelector('#search-filters [name="format"]').value === '');
  assert.equal(await page.locator('#search-empty-clear').isVisible(), false, '清除筛选后按钮应隐藏');
  await page.unroute('**/api/search');

  // 3) 设置表单 dirty/已保存/忙态 + toast 避让右栏
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings:not([hidden])').waitFor();
  await page.waitForFunction(() => Boolean(document.querySelector('#site-url')?.value));
  const settingsSubmit = page.locator('#settings-form button[type="submit"]');
  assert.equal(await settingsSubmit.isDisabled(), true, '未修改时保存按钮应为 disabled');
  assert.equal(await page.locator('#settings-form [data-form-dirty-note]').isVisible(), false);
  const originalSite = await page.locator('#site-url').inputValue();
  await page.locator('#site-url').fill('https://p2-test.example');
  assert.equal(await settingsSubmit.isEnabled(), true, '修改后保存按钮应可用');
  assert.equal(await page.locator('#settings-form [data-form-dirty-note]').textContent(), '有未保存更改');
  // 切换分区后再回来：草稿保留且仍标记未保存
  await page.locator('[data-settings="download-settings-title"]').click();
  await page.locator('#download-settings-title').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#download-settings-form button[type="submit"]').isDisabled(), true, '下载设置未修改时保存按钮应禁用');
  await page.locator('[data-settings="site-settings-title"]').click();
  assert.equal(await page.locator('#site-url').inputValue(), 'https://p2-test.example', '切换分区应保留草稿');
  assert.equal(await page.locator('#settings-form [data-form-dirty-note]').textContent(), '有未保存更改');

  await page.route('**/api/settings', async route => {
    await new Promise(resolve => setTimeout(resolve, 450));
    return route.continue();
  });
  const widthBefore = await settingsSubmit.evaluate(el => el.getBoundingClientRect().width);
  await settingsSubmit.click();
  await page.waitForFunction(() => document.querySelector('#settings-form button[type="submit"]').textContent === '正在保存…');
  const busyState = await page.evaluate(() => {
    const button = document.querySelector('#settings-form button[type="submit"]');
    return {
      text: button.textContent, busy: button.getAttribute('aria-busy'),
      width: button.getBoundingClientRect().width,
      note: document.querySelector('#settings-form [data-form-dirty-note]').textContent,
    };
  });
  assert.equal(busyState.busy, 'true');
  assert.equal(busyState.note, '有未保存更改');
  assert.ok(Math.abs(busyState.width - widthBefore) < 4, `忙态按钮宽度应保持稳定（${busyState.width} vs ${widthBefore}）`);
  await page.getByText('账号与站点设置已保存', { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector('#settings-form button[type="submit"]');
    const note = document.querySelector('#settings-form [data-form-dirty-note]');
    return button.disabled && button.textContent === '保存账号与站点设置' && note.textContent === '已保存' && !note.hidden;
  }, null, { timeout: 2000 });
  await page.unroute('**/api/settings');

  // toast 不覆盖右栏：1360 / 1440 / 1920 宽度下检查与右栏的相交关系
  const toastItem = page.locator('#toast .toast-item').first();
  await toastItem.waitFor();
  for (const width of [1360, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(160);
    if (!(await toastItem.isVisible())) break;
    const geometry = await page.evaluate(() => {
      const toast = document.querySelector('#toast .toast-item')?.getBoundingClientRect();
      const rail = document.querySelector('#taskRail')?.getBoundingClientRect();
      const railVisible = document.querySelector('#taskRail') && getComputedStyle(document.querySelector('#taskRail')).visibility !== 'hidden';
      return { toast: toast && { left: toast.left, right: toast.right }, rail: rail && { left: rail.left }, railVisible };
    });
    if (geometry.railVisible && geometry.toast) {
      assert.ok(geometry.toast.right <= geometry.rail.left - 4,
        `${width}px 下 toast 不应覆盖右栏（toast.right=${rounded(geometry.toast.right)}, rail.left=${rounded(geometry.rail.left)}）`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 960 });

  // 4) 搜索空态与右栏空态行动按钮
  await page.locator('.nav[data-view="library"]').click();
  await page.route('**/api/library?*', route => route.fulfill({ json: { items: libraryItems, page: 1, pages: 1, total: libraryItems.length } }));
  await page.waitForFunction(() => Boolean(document.querySelector('#local-library-refresh')));
  await page.locator('#local-library-refresh').click();
  await page.locator('#local-library-results .library-cover-open').first().waitFor();
  // 书库详情：宽屏也为模态，Tab 不逃逸，触发按钮带 aria-expanded，Esc 关闭并归还焦点
  const trigger = page.locator('#local-library-results .library-cover-open').first();
  assert.equal(await trigger.getAttribute('aria-controls'), 'library-book-dialog');
  await trigger.click();
  await page.locator('#library-book-dialog[open]').waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelector('#library-book-dialog').matches(':modal')), true, '宽屏详情应为模态');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true', '触发卡片按钮应标记 aria-expanded=true');
  let escaped = false;
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press('Tab');
    const toBackground = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) return false;
      return !active.closest('#library-book-dialog');
    });
    if (toBackground) { escaped = true; break; }
  }
  assert.equal(escaped, false, '模态详情内 Tab 不应跳到背景控件');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#library-book-dialog')?.matches(':not([open])'));
  await page.waitForFunction(() => document.querySelector('#local-library-results .library-cover-open')?.getAttribute('aria-expanded') === 'false');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false', '关闭后应清除 aria-expanded');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('#local-library-results') !== null), true, '关闭后焦点应回到触发卡片');

  // 书库空态按钮：去搜索书籍 / 导入书籍
  await page.unroute('**/api/library?*');
  await page.route('**/api/library?*', route => route.fulfill({ json: { items: [], page: 1, pages: 1, total: 0 } }));
  await page.locator('#local-library-refresh').click();
  await page.locator('#local-library-results .empty-with-actions').waitFor();
  assert.equal(await page.locator('#local-library-results [data-library-empty-action="search"]').isVisible(), true);
  assert.equal(await page.locator('#local-library-results [data-library-empty-action="import"]').isVisible(), true);
  assert.equal(await page.locator('#local-library-results [data-library-empty-action="clear"]').count(), 0);

  // 右栏空态（详情页签）给「打开搜索」
  await page.locator('#rail-tab-detail').click();
  await page.locator('#rail-detail [data-rail-open-search]').waitFor({ state: 'visible' });
  await page.locator('#rail-detail [data-rail-open-search]').click();
  await page.waitForFunction(() => !document.querySelector('#view-search').hidden);
  assert.equal(await page.locator('#rail-queue [data-rail-open-search]').count(), 1);

  // 主题书单空态：返回书单列表 / 重新读取
  await page.route('**/api/booklists/search', route => route.fulfill({
    json: { booklists: [{ id: 'p2-empty', url: 'https://example.test/booklist/p2-empty', title: 'P2 空书单', author: '测试整理者', quantity: 0, views: 0, description: '', preview: [] }], page: 1, hasMore: false },
  }));
  await page.route('**/api/booklists/books', route => route.fulfill({
    json: { booklist: { id: 'p2-empty', url: 'https://example.test/booklist/p2-empty', title: 'P2 空书单', author: '测试整理者', quantity: 0, views: 0, description: '', preview: [] }, books: [], sourceTotal: 0 },
  }));
  await page.locator('.nav[data-view="booklists"]').click();
  if (!(await page.locator('.booklist-card').count())) await page.locator('#booklists-submit').click();
  await page.locator('.booklist-card').first().waitFor();
  await page.locator('.booklist-card').first().click();
  await page.locator('#booklist-books [data-booklist-empty="back"]').waitFor();
  assert.equal(await page.locator('#booklist-books [data-booklist-empty="retry"]').isVisible(), true);
  await page.locator('#booklist-books [data-booklist-empty="back"]').click();
  await page.locator('#booklists-browse:not([hidden])').waitFor();
  await page.unroute('**/api/booklists/search');
  await page.unroute('**/api/booklists/books');

  // 5) 移动端书桌摘要折叠条：高度 ≤56、折叠时搜索框在首屏上半部、展开/持久化
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.nav[data-view="search"]').click();
  await page.waitForTimeout(250);
  const toggle = page.locator('#desk-summary-toggle');
  assert.equal(await toggle.isVisible(), true, '移动端应显示书桌摘要折叠条');
  assert.equal(await page.locator('#desk-summary').isVisible(), false, '移动端默认折叠');
  const toggleBox = await toggle.boundingBox();
  assert.ok(toggleBox.height <= 56, `折叠条高度应 ≤56px，实际 ${rounded(toggleBox.height)}`);
  const collapsedQueryBox = await page.locator('#query').boundingBox();
  assert.ok(collapsedQueryBox.y + collapsedQueryBox.height <= 630,
    `折叠后搜索框应位于首屏靠上位置（bottom=${rounded(collapsedQueryBox.y + collapsedQueryBox.height)}）`);
  await toggle.click();
  await page.locator('#desk-summary').waitFor({ state: 'visible' });
  const expandedQueryBox = await page.locator('#query').boundingBox();
  assert.ok(expandedQueryBox.y > collapsedQueryBox.y + 40,
    `展开书桌摘要后搜索框应下移（${rounded(collapsedQueryBox.y)} → ${rounded(expandedQueryBox.y)}）`);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#desk-summary .desk-chip').count(), 4);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, '移动端不应横向溢出');
  await page.screenshot({ path: path.join(resultsDir, 'p2-mobile-summary.png') });
  await page.reload();
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="search"]').click();
  await page.locator('#desk-summary-toggle').waitFor();
  assert.equal(await page.locator('#desk-summary-toggle').getAttribute('aria-expanded'), 'true', '展开状态应跨刷新保留');
  assert.equal(await page.locator('#desk-summary').isVisible(), true);
  await page.locator('#desk-summary-toggle').click();
  await page.locator('#desk-summary').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 960 });

  // 6) token 与组件对照页
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-md').trim()), '12px');
  const tokens = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return ['--radius-sm', '--radius-md', '--radius-lg', '--radius-pill', '--space-1', '--space-6', '--text-2xs', '--text-xl', '--shadow-1', '--shadow-2']
      .map(name => [name, style.getPropertyValue(name).trim()]);
  });
  for (const [name, value] of tokens) assert.ok(value && value !== 'var(' + name + ')', `token ${name} 应有有效值（实际 ${value}）`);
  const previewPath = path.resolve('docs/components-preview.html');
  await access(previewPath);
  const preview = await context.newPage();
  await preview.goto('file:///' + previewPath.replaceAll('\\', '/') + '?theme=dark');
  assert.equal(await preview.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await preview.locator('.cp-grid').isVisible(), true);
  assert.equal(await preview.locator('.reading-badge').count(), 3);
  await preview.screenshot({ path: path.join(resultsDir, 'p2-components-dark.png'), fullPage: true });
  await preview.close();

  assert.deepEqual(pageErrors, [], `页面不应出现脚本错误：${pageErrors.join('；')}`);
  console.log('check-p2 OK：搜索空输入内联提示与 aria 关联、搜索空态筛选计数/清除/修改、书库/右栏/书单空态行动按钮、设置表单 dirty/草稿保留/忙态文字/已保存提示、toast 避让右栏、书库详情统一模态与 focus trap、移动端书桌摘要折叠与持久化、语义 token 与组件对照页');
} finally {
  await browser?.close();
  await service?.close();
  await rm(dataDir, { recursive: true, force: true });
}
