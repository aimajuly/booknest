// 书库网格卡片对齐与一致性回归：徽标/格式行、操作区行高与列宽、收藏按钮去重、窄屏不溢出。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-cards-ui-'));
const resultsDir = path.resolve('test-results');
let service, browser;

const now = '2026-12-22T08:00:00.000Z';
const makeItem = (id, patch) => ({
  id, title: `书籍 ${id}`, filename: `book-${id}.epub`, format: 'EPUB', author: '测试作者', availability: 'available',
  addedAt: now, downloadedAt: now, ...patch,
});
const reading = (status, percent, favorite = false) => ({ status, percent, favorite, tags: [], hasProgress: percent > 0 });
const items = [
  makeItem('a', {
    title: '克苏鲁神话(I+II+III+IV+V+VI)', author: 'H.P.洛夫克拉夫特',
    reading: reading('unread', 0),
  }),
  makeItem('b', {
    title: '存在主义是一种人道主义', author: '让-保罗·萨特 (Jean-Paul Sartre)',
    reading: reading('reading', 0.45, true),
  }),
  makeItem('c', {
    title: '没有作者且书名很长很长很长需要两行省略的测试书籍', author: '', format: 'TXT', filename: 'book-c.txt',
    reading: reading('done', 1),
  }),
  makeItem('d', {
    title: '读到最后百分比', author: '某作者', format: 'AZW3',
    reading: reading('reading', 1),
  }),
  makeItem('e', {
    title: '文件已经丢失', author: '某作者', format: 'PDF', filename: 'book-e.pdf', availability: 'missing',
    reading: reading('unread', 0),
  }),
];

const rounded = value => Math.round(value * 10) / 10;
const collect = page => page.evaluate(() => {
  const cards = [...document.querySelectorAll('.library-grid-card')];
  return cards.map(card => {
    const box = card.getBoundingClientRect();
    const rect = el => {
      const r = el.getBoundingClientRect();
      return { top: r.top - box.top, left: r.left - box.left, right: r.right - box.left, width: r.width, height: r.height };
    };
    const badge = card.querySelector('.reading-badge');
    const tag = card.querySelector('.format-tag');
    const meta = card.querySelector('.library-meta');
    const actions = card.querySelector('.library-actions');
    return {
      id: card.dataset.libraryId,
      width: box.width, height: box.height,
      favoriteCount: card.querySelectorAll('.library-favorite-button').length,
      meta: meta ? rect(meta) : null,
      badge: badge ? { ...rect(badge), text: badge.textContent, clipped: badge.scrollWidth > badge.clientWidth + 1 } : null,
      tag: tag ? rect(tag) : null,
      actions: actions ? rect(actions) : null,
      buttons: actions ? [...actions.children].map(el => ({
        text: el.textContent.trim(), ...rect(el), clipped: el.scrollWidth > el.clientWidth + 1,
      })) : [],
      overflowX: card.scrollWidth - card.clientWidth,
    };
  });
});

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, version: '1.1.18', defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto(origin);
  await page.waitForTimeout(600);
  await page.route('**/api/library?*', route => route.fulfill({ json: { items, page: 1, pages: 1, total: items.length } }));
  await page.locator('.nav[data-view="library"]').first().click();
  await page.waitForTimeout(400);
  await page.locator('[data-library-layout="grid"]').click();
  await page.locator('#local-library-refresh').click();
  await page.waitForFunction(count => document.querySelectorAll('.library-grid-card').length === count, items.length);
  await page.locator('.library-grid-card .library-cover-image').first().waitFor({ state: 'attached' }).catch(() => {});

  const checkViewport = async label => {
    await page.waitForTimeout(250);
    const cards = await collect(page);
    assert.equal(cards.length, items.length, `${label}：应渲染全部卡片`);
    const base = cards[0];
    for (const card of cards) {
      assert.equal(card.favoriteCount, 1, `${label}：每张卡片只保留封面上的收藏按钮（${card.id}）`);
      assert.ok(Math.abs(card.width - base.width) < 0.5 && Math.abs(card.height - base.height) < 0.5, `${label}：卡片尺寸应一致（${card.id}）`);
      assert.ok(card.overflowX <= 1, `${label}：卡片不应横向溢出（${card.id}）`);
      assert.ok(card.meta && card.badge && card.tag && card.actions, `${label}：卡片应包含徽标行与操作区（${card.id}）`);
      assert.ok(Math.abs(card.meta.top - base.meta.top) < 0.6, `${label}：徽标行应顶端对齐（${card.id} ${card.meta.top} vs ${base.meta.top}）`);
      assert.ok(Math.abs(card.actions.top - base.actions.top) < 0.6, `${label}：操作区应顶端对齐（${card.id} ${card.actions.top} vs ${base.actions.top}）`);
      const badgeMid = card.badge.top + card.badge.height / 2;
      const tagMid = card.tag.top + card.tag.height / 2;
      assert.ok(Math.abs(badgeMid - tagMid) < 1, `${label}：阅读徽标与格式标签应垂直居中对齐（${card.id}）`);
      assert.ok(card.badge.right <= card.tag.left + 0.5, `${label}：阅读徽标与格式标签不应重叠（${card.id}）`);
      assert.equal(card.badge.clipped, false, `${label}：阅读徽标文字不应被截断（${card.id} ${card.badge.text}）`);
      for (const button of card.buttons) {
        assert.equal(button.clipped, false, `${label}：按钮文字不应被截断（${card.id} ${button.text}）`);
      }
      assert.ok(card.actions.height >= 59, `${label}：操作区应保留统一高度（${card.id} ${card.actions.height}）`);
    }
    // 有阅读按钮的卡片：主按钮独占一行，次级按钮等宽两列
    for (const card of cards.filter(entry => entry.buttons.length >= 2)) {
      const [primary, second, third] = card.buttons;
      assert.ok(Math.abs(primary.width - (cards[0].meta.width)) < 1, `${label}：主操作应占满整行（${card.id}）`);
      if (second && third) {
        assert.ok(Math.abs(second.top - third.top) < 0.6, `${label}：次级操作应在同一行（${card.id}）`);
        assert.ok(Math.abs(second.width - third.width) < 0.6, `${label}：次级操作应等宽（${card.id}）`);
        assert.ok(Math.abs(second.width * 2 + 4 - primary.width) < 1, `${label}：次级操作应填满两列（${card.id}）`);
      }
    }
    const missing = cards.find(card => card.id === 'e');
    assert.equal(missing.buttons.length, 0, `${label}：不可用书籍在浏览器中不显示操作按钮`);
    return cards;
  };

  await checkViewport('桌面');
  await page.locator('.library-grid-card[data-library-id="b"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(resultsDir, 'library-cards-desktop.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await checkViewport('窄屏');
  await page.locator('.library-grid-card[data-library-id="b"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(resultsDir, 'library-cards-mobile.png') });

  // 多选模式：隐藏收藏按钮、阅读徽标与操作区，退出后恢复
  await page.locator('#library-select').click();
  await page.waitForTimeout(200);
  const selecting = await page.evaluate(() => {
    const card = document.querySelector('.library-grid-card');
    const hidden = el => !el || getComputedStyle(el).display === 'none';
    return {
      favorite: hidden(card.querySelector('.library-favorite-button')),
      badge: hidden(card.querySelector('.reading-badge')),
      actions: hidden(card.querySelector('.library-actions')),
    };
  });
  assert.deepEqual(selecting, { favorite: true, badge: true, actions: true }, '多选模式下应隐藏收藏按钮、阅读徽标与操作区');
  await page.locator('#library-select').click();
  await page.waitForTimeout(200);
  const restored = await page.evaluate(() => {
    const card = document.querySelector('.library-grid-card');
    return {
      favorite: getComputedStyle(card.querySelector('.library-favorite-button')).display !== 'none',
      badge: getComputedStyle(card.querySelector('.reading-badge')).display !== 'none',
      actions: getComputedStyle(card.querySelector('.library-actions')).display !== 'none',
    };
  });
  assert.deepEqual(restored, { favorite: true, badge: true, actions: true }, '退出多选后应恢复显示');

  assert.deepEqual(pageErrors, [], `页面不应出现脚本错误：${pageErrors.join('；')}`);
  console.log('check-library-cards OK：网格卡片收藏按钮去重、阅读徽标+格式标签同行对齐、主操作整行与次级操作等宽两列、桌面与窄屏行高一致且无截断溢出、多选模式隐藏恢复。');
} finally {
  await browser?.close();
  await service?.close();
  await rm(dataDir, { recursive: true, force: true });
}
