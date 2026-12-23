// 视觉回归基线：主要视图 × 明暗主题 × 空态/有数据态 + 组件对照页。
// 用法：node scripts/check-visual.mjs --update（生成/更新 docs/visual-baseline 基线）
//       node scripts/check-visual.mjs（对比当前截图，超过像素阈值即失败并输出 current 图）
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineDir = path.join(root, 'docs', 'visual-baseline');
const currentDir = path.join(root, 'test-results', 'visual-current');
const update = process.argv.includes('--update');
const threshold = 0.004; // 允许 0.4% 像素差异（抗锯齿/字体次像素），超出即失败
const viewport = { width: 1280, height: 900 };
const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-visual-'));
let service, browser;

const now = '2026-12-22T08:00:00.000Z';
const gridItems = [
  {
    id: 'visual-1', title: '克苏鲁神话(I+II+III+IV+V+VI)', filename: 'cthulhu.epub', format: 'EPUB', author: 'H.P.洛夫克拉夫特',
    availability: 'available', addedAt: now, downloadedAt: now,
    reading: { status: 'unread', percent: 0, favorite: false, tags: [], hasProgress: false },
  },
  {
    id: 'visual-2', title: '存在主义是一种人道主义', filename: 'existentialism.epub', format: 'EPUB', author: '让-保罗·萨特 (Jean-Paul Sartre)',
    availability: 'available', addedAt: now, downloadedAt: now,
    reading: { status: 'reading', percent: 0.45, favorite: true, tags: [], hasProgress: true },
  },
  {
    id: 'visual-3', title: '长书名用于验证两行截断与卡片对齐效果的测试书籍', filename: 'long-title.pdf', format: 'PDF', author: '',
    availability: 'available', addedAt: now, downloadedAt: now,
    reading: { status: 'done', percent: 1, favorite: false, tags: [], hasProgress: true },
  },
];
const readerBook = {
  id: 'visual-1', kind: 'chapters', format: 'EPUB', title: '视觉基线测试书', author: '测试作者', language: 'zh',
  chapters: [{
    index: 0, title: '第一章 起点',
    html: `<section class="chapter"><h1>第一章 起点</h1>${Array.from({ length: 18 }, (_, i) => `<p>第 ${i + 1} 段：${'视觉回归基线用于确认阅读器版面、字号与翻页按钮在不同主题下保持一致的正文内容。'.repeat(2)}</p>`).join('')}</section>`,
  }],
  toc: [{ title: '第一章 起点', depth: 1, chapter: 0, anchor: '' }],
};
const noMotionCss = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';

const createPage = async options => {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', ...options });
  const page = await context.newPage();
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });
  return page;
};

const settle = async (page, ms = 350) => {
  await page.waitForTimeout(ms);
};

const scenarios = [
  {
    name: 'search-default',
    async prepare(page, origin) {
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.waitForTimeout(650);
      await page.locator('#view-search:not([hidden])').waitFor();
      await settle(page);
    },
  },
  {
    name: 'search-empty',
    async prepare(page, origin) {
      await page.route('**/api/search', route => route.fulfill({ json: { books: [], page: 1, hasNext: false } }));
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.locator('.nav[data-view="search"]').click();
      await page.locator('#query').fill('visual-empty');
      await page.locator('#search-submit').click();
      await page.locator('#search-empty:not([hidden])').waitFor();
      await settle(page);
    },
  },
  {
    name: 'library-grid',
    async prepare(page, origin) {
      await page.route('**/api/library?*', route => route.fulfill({ json: { items: gridItems, page: 1, pages: 1, total: gridItems.length } }));
      await page.route('**/api/library/layout', route => route.request().method() === 'POST'
        ? route.fulfill({ json: { layout: 'grid' } }) : route.fulfill({ json: { layout: 'grid' } }));
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.locator('.nav[data-view="library"]').click();
      await page.locator('#local-library-results .library-grid-card').first().waitFor();
      await page.waitForTimeout(300);
      await settle(page);
    },
  },
  {
    name: 'library-empty',
    async prepare(page, origin) {
      await page.route('**/api/library?*', route => route.fulfill({ json: { items: [], page: 1, pages: 1, total: 0 } }));
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.locator('.nav[data-view="library"]').click();
      await page.locator('#local-library-results .empty-with-actions').waitFor();
      await settle(page);
    },
  },
  {
    name: 'settings',
    async prepare(page, origin) {
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.locator('.nav[data-view="settings"]').click();
      await page.locator('#view-settings:not([hidden])').waitFor();
      await page.waitForFunction(() => Boolean(document.querySelector('#site-url')?.value));
      await settle(page, 450);
    },
  },
  {
    name: 'reader',
    async prepare(page, origin) {
      await page.route('**/api/library?*', route => route.fulfill({ json: { items: gridItems, page: 1, pages: 1, total: gridItems.length } }));
      await page.route('**/api/reader/book/*', route => route.fulfill({ json: readerBook }));
      await page.goto(origin);
      await page.locator('#demo-banner:not([hidden])').waitFor();
      await page.locator('.nav[data-view="library"]').click();
      await page.locator('#local-library-results .library-cover-open').first().waitFor();
      await page.locator('#local-library-results .library-cover-open').first().dblclick();
      await page.locator('#reader:not([hidden])').waitFor();
      await page.locator('#reader-content p').first().waitFor();
      await page.waitForTimeout(500);
      await settle(page, 450);
    },
  },
];

const diffImages = (first, second) => {
  const a = PNG.sync.read(first);
  const b = PNG.sync.read(second);
  if (a.width !== b.width || a.height !== b.height) return { ratio: 1, note: `尺寸不同 ${a.width}x${a.height} vs ${b.width}x${b.height}` };
  let diff = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    if (Math.abs(a.data[index] - b.data[index]) > 2
      || Math.abs(a.data[index + 1] - b.data[index + 1]) > 2
      || Math.abs(a.data[index + 2] - b.data[index + 2]) > 2) diff += 1;
  }
  return { ratio: diff / (a.width * a.height), note: `${diff} 像素不同` };
};

try {
  await mkdir(baselineDir, { recursive: true });
  await mkdir(currentDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  browser = await launchBrowser({ headless: true, systemBrowser: true });
  const captures = [];

  for (const scenario of scenarios) {
    const page = await createPage();
    await scenario.prepare(page, origin);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.waitForTimeout(140);
      const buffer = await page.screenshot({ type: 'png' });
      captures.push({ name: `${scenario.name}-${theme}.png`, buffer });
    }
    await page.close();
  }

  // 组件对照页（自带 light/dark 参数）
  for (const theme of ['light', 'dark']) {
    const page = await createPage();
    const fileUrl = 'file:///' + path.join(root, 'docs', 'components-preview.html').replaceAll('\\', '/') + `?theme=${theme}`;
    await page.goto(fileUrl);
    await settle(page, 200);
    const buffer = await page.screenshot({ type: 'png' });
    captures.push({ name: `components-${theme}.png`, buffer });
    await page.close();
  }

  const failures = [];
  for (const { name, buffer } of captures) {
    const baselinePath = path.join(baselineDir, name);
    if (update) {
      await writeFile(baselinePath, buffer);
      console.log(`baseline updated: ${name} (${Math.round(buffer.length / 1024)} KB)`);
      continue;
    }
    assert.equal(existsSync(baselinePath), true, `缺少视觉基线 ${name}，请先运行 node scripts/check-visual.mjs --update`);
    const baseline = await readFile(baselinePath);
    const result = diffImages(baseline, buffer);
    if (result.ratio > threshold) {
      await writeFile(path.join(currentDir, name), buffer);
      failures.push({ name, ratio: +(result.ratio * 100).toFixed(2), note: result.note });
    } else {
      console.log(`baseline ok: ${name} (diff ${(result.ratio * 100).toFixed(2)}%)`);
    }
  }
  if (failures.length) {
    console.error('视觉回归失败：', JSON.stringify(failures, null, 2));
    console.error(`当前截图已写入 test-results/visual-current/，确认差异为预期后可运行 node scripts/check-visual.mjs --update 更新基线。`);
    process.exitCode = 1;
  } else if (!update) {
    console.log(`check-visual OK：${captures.length} 张基线截图一致（阈值 ${threshold * 100}%）`);
  }
} finally {
  await browser?.close();
  await service?.close();
  await rm(dataDir, { recursive: true, force: true });
}
