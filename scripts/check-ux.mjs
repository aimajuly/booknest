// UX 回归：对比度、错误归一化、错误提示（alert/关闭/焦点归还）、断线横幅与重连。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-ux-'));
const resultsDir = path.resolve('test-results');
let service, browser;

const contrastScan = () => {
  const parse = value => { const m = value.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(',').map(s => parseFloat(s)); return { r, g, b, a }; };
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const effectiveBg = el => { let cur = el; while (cur) { const cs = getComputedStyle(cur); const bg = parse(cs.backgroundColor); if (bg && bg.a > 0.85) return bg; cur = cur.parentElement; } return null; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const out = []; const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!el.getClientRects().length) continue;
    if (el.closest('[hidden]')) continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').trim();
    if (!text) continue;
    const cs = getComputedStyle(el); const fg = parse(cs.color); if (!fg) continue;
    const bg = effectiveBg(el); if (!bg) continue;
    const size = parseFloat(cs.fontSize); const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const r = ratio(fg, bg); const need = large ? 3 : 4.5;
    if (r < need) {
      const key = el.tagName + cs.color + Math.round(r * 100) + text.slice(0, 16);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text: text.slice(0, 30), cls: String(el.className || '').slice(0, 36), ratio: +r.toFixed(2), need });
    }
  }
  return out;
};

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

  // 1) 旧「绑定 z站地址」入口已移除，页面不含旧域名绑定入口
  assert.equal(await page.locator('#account-bind-site').count(), 0, '不应再有硬编码旧域名的绑定按钮');
  assert.equal((await page.locator('#account-form').textContent()).includes('绑定 z站地址'), false, '账号区不应再出现旧域名绑定入口');

  // 2) 对比度：搜索 / 设置 / 队列，明暗主题均无正文文字低于阈值
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const [view, selector] of [['search', '.nav[data-view="search"]'], ['settings', '.nav[data-view="settings"]'], ['queue', '.nav[data-view="queue"]']]) {
      await page.locator(selector).click();
      await page.waitForTimeout(450);
      const issues = await page.evaluate(contrastScan);
      assert.deepEqual(issues, [], `${theme} ${view} 对比度不达标：${JSON.stringify(issues)}`);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // 3) 搜索异常文案归一化：502 HTML 与断网不得暴露底层英文异常
  await page.locator('.nav[data-view="search"]').click();
  await page.route('**/api/search', route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }));
  await page.locator('#query').fill('测试');
  await page.locator('#search-submit').click();
  await page.waitForFunction(() => !document.querySelector('#search-message').hidden && document.querySelector('#search-message').textContent.length > 0);
  const gatewayText = await page.locator('#search-message').textContent();
  assert.match(gatewayText, /HTTP 502/);
  assert.doesNotMatch(gatewayText, /Unexpected token|is not valid JSON|Failed to fetch/i);
  assert.equal(await page.locator('#search-recovery').isVisible(), true, '搜索失败后应出现重试入口');
  await page.unroute('**/api/search');
  await page.route('**/api/search', route => route.abort('failed'));
  await page.locator('#search-submit').click();
  await page.waitForFunction(() => document.querySelector('#search-message').textContent.includes('无法连接本地服务'));
  const networkText = await page.locator('#search-message').textContent();
  assert.match(networkText, /无法连接本地服务，请确认 BookNest 仍在运行/);
  assert.doesNotMatch(networkText, /Failed to fetch/i);
  await page.unroute('**/api/search');

  // 4) 错误 toast：alert 语义、可关闭、持续可见、焦点归还
  await page.route('**/api/settings', route => route.abort('failed'));
  await page.locator('.nav[data-view="settings"]').click();
  await page.waitForTimeout(400);
  const settingsSubmit = page.locator('#settings-form button[type="submit"]');
  await page.locator('#site-url').fill('https://demo-edit.example');
  await settingsSubmit.click();
  await page.locator('#toast .toast-item.error').first().waitFor();
  const errorToast = await page.evaluate(() => {
    const host = document.querySelector('#toast');
    const item = host.querySelector('.toast-item.error');
    return { role: host.getAttribute('role'), live: host.getAttribute('aria-live'), text: item.querySelector('.toast-text').textContent, close: Boolean(item.querySelector('.toast-close')) };
  });
  assert.equal(errorToast.role, 'alert');
  assert.equal(errorToast.live, 'assertive');
  assert.match(errorToast.text, /无法连接本地服务/);
  assert.doesNotMatch(errorToast.text, /Failed to fetch/i);
  assert.equal(errorToast.close, true, '错误提示应带关闭按钮');
  await page.waitForTimeout(6000);
  assert.equal(await page.locator('#toast .toast-item.error').isVisible(), true, '错误提示不应在 5 秒内自动消失');
  await page.locator('#toast .toast-item.error .toast-close').click();
  await page.waitForFunction(() => document.querySelectorAll('#toast .toast-item').length === 0);
  assert.equal(await page.locator('#toast').isHidden(), true, '关闭最后一条提示后容器应隐藏');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#settings-form button[type="submit"]')), true, '关闭错误提示后焦点应回到触发按钮');
  await page.unroute('**/api/settings');

  // 5) 断线横幅：吸顶可见、中文文案、重试按钮、离线操作提示、恢复提示
  let settingsCalls = 0;
  await page.route('**/api/settings', route => { settingsCalls++; return route.abort('failed'); });
  await page.route('**/api/state', route => route.abort('failed'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#connection-error:not([hidden])').waitFor({ timeout: 5000 });
  const banner = await page.evaluate(() => {
    const el = document.querySelector('#connection-error');
    const rect = el.getBoundingClientRect();
    return { text: document.querySelector('#connection-error-text').textContent, position: getComputedStyle(el).position, retry: Boolean(document.querySelector('#connection-retry')), top: rect.top };
  });
  assert.match(banner.text, /无法连接本地服务，请确认 BookNest 仍在运行/);
  assert.doesNotMatch(banner.text, /Failed to fetch/i);
  assert.equal(banner.position, 'sticky', '断线横幅应吸顶');
  assert.equal(banner.retry, true, '断线横幅应提供重新连接按钮');
  assert.equal(await page.evaluate(() => document.body.classList.contains('is-disconnected')), true);
  // 缩小视口后滚动，横幅仍在视口内
  await page.setViewportSize({ width: 1280, height: 460 });
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => { const r = document.querySelector('#connection-error').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), true, '滚动后断线横幅仍应可见');
  // 离线期间点击保存：不发请求且给出中文提示
  await page.locator('.nav[data-view="settings"]').click();
  await page.waitForTimeout(350);
  await page.locator('#settings-form button[type="submit"]').click();
  await page.waitForTimeout(400);
  assert.equal(settingsCalls, 0, '断连期间不应向后端提交');
  assert.match(await page.locator('#toast').innerText(), /本地服务未连接/);
  // 服务恢复后重试连接
  await page.unroute('**/api/state');
  await page.unroute('**/api/settings');
  await page.locator('#connection-retry').click();
  await page.locator('#connection-error').waitFor({ state: 'hidden', timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('#toast').innerText.includes('已重新连接本地服务'));
  assert.equal(await page.evaluate(() => document.body.classList.contains('is-disconnected')), false);
  await page.waitForFunction(() => [...document.querySelectorAll('#toast .toast-close')].length === 0 || true);
  await page.close();

  // 6) 首屏主题：暗色缓存时在 /api/state 返回前即应用暗色
  {
    const themed = await context.newPage();
    await themed.goto(origin);
    await themed.waitForTimeout(300);
    await themed.evaluate(() => localStorage.setItem('booknest.theme', 'dark'));
    await themed.route('**/api/state', async route => { await new Promise(resolve => setTimeout(resolve, 1200)); return route.continue(); });
    await themed.reload({ waitUntil: 'domcontentloaded' });
    const early = await themed.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor }));
    assert.equal(early.theme, 'dark', '暗色缓存应在首屏脚本执行时立即生效');
    assert.notEqual(early.bg, 'rgb(246, 241, 231)', '暗色首帧不应先渲染浅色背景');
    await themed.waitForTimeout(1900);
    await themed.unroute('**/api/state');
    await themed.evaluate(() => localStorage.removeItem('booknest.theme'));
    await themed.close();
  }

  // 7) 设置搜索：combobox 语义、高亮、方向键与清除按钮
  {
    const p = await context.newPage();
    await p.goto(origin);
    await p.locator('.nav[data-view="settings"]').click();
    await p.locator('#settings-search').fill('额度');
    await p.waitForSelector('.settings-search-hit');
    const meta = await p.evaluate(() => ({
      role: document.querySelector('#settings-search').getAttribute('role'),
      expanded: document.querySelector('#settings-search').getAttribute('aria-expanded'),
      listRole: document.querySelector('#settings-search-results').getAttribute('role'),
      hitRole: document.querySelector('.settings-search-hit').getAttribute('role'),
      marks: document.querySelectorAll('.settings-search-hit mark').length,
      clear: !document.querySelector('#settings-search-clear').hidden,
    }));
    assert.equal(meta.role, 'combobox');
    assert.equal(meta.expanded, 'true');
    assert.equal(meta.listRole, 'listbox');
    assert.equal(meta.hitRole, 'option');
    assert.ok(meta.marks > 0, '匹配片段应高亮');
    assert.equal(meta.clear, true);
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'settings-search-hit-1');
    await p.keyboard.press('ArrowUp');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'settings-search-hit-0');
    await p.locator('#settings-search-clear').click();
    assert.equal(await p.locator('#settings-search').inputValue(), '');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'settings-search');
    await p.close();
  }

  // 8) 搜索骨架与停止搜索
  {
    const p = await context.newPage();
    await p.route('**/api/search', async route => {
      await new Promise(resolve => setTimeout(resolve, 3000));
      try { await route.fulfill({ json: { books: [], page: 1, hasNext: false } }); } catch { /* 已被「停止搜索」中止 */ }
    });
    await p.goto(origin);
    await p.locator('#demo-banner:not([hidden])').waitFor();
    await p.locator('#query').fill('a');
    await p.locator('#search-submit').click();
    await p.waitForSelector('#book-grid .book-skeleton');
    assert.equal(await p.locator('#book-grid .book-skeleton').count(), 8);
    assert.equal(await p.locator('#book-grid').getAttribute('aria-busy'), 'true');
    assert.equal(await p.locator('#stop-search').isVisible(), true);
    assert.equal(await p.locator('#search-submit').isDisabled(), true);
    await p.locator('#stop-search').click();
    await p.waitForFunction(() => document.querySelectorAll('#book-grid .book-skeleton').length === 0);
    assert.equal(await p.locator('#search-submit').isDisabled(), false);
    assert.equal(await p.locator('#stop-search').isHidden(), true);
    await p.locator('#toast').filter({ hasText: '已停止搜索' }).waitFor();
    await p.unroute('**/api/search');
    // 正常搜索后结果卡片辅助文字字号不低于 11px
    await p.locator('#search-submit').click();
    await p.waitForSelector('.book-card', { timeout: 15000 });
    const sizes = await p.evaluate(() => ({
      meta: parseFloat(getComputedStyle(document.querySelector('.book-meta')).fontSize),
      author: parseFloat(getComputedStyle(document.querySelector('.book-author')).fontSize),
    }));
    assert.ok(sizes.meta >= 11, `book-meta 字号 ${sizes.meta}px 应不小于 11px`);
    assert.ok(sizes.author >= 11, `book-author 字号 ${sizes.author}px 应不小于 11px`);
    await p.close();
  }

  // 9) 字段级校验：账号邮箱与站点地址
  {
    const p = await context.newPage();
    await p.goto(origin);
    await p.locator('.nav[data-view="settings"]').click();
    await p.locator('#account-email').click();
    await p.locator('#account-email').fill('bad-email');
    await p.locator('#account-save').click();
    await p.waitForSelector('#account-email-error:not([hidden])');
    assert.equal(await p.locator('#account-email').getAttribute('aria-invalid'), 'true');
    assert.match(await p.locator('#account-email-error').textContent(), /请输入有效的账号邮箱/);
    assert.equal(await p.evaluate(() => document.activeElement.id), 'account-email');
    await p.locator('#account-email').fill('');
    await p.locator('#site-url').fill('ftp://bad');
    await p.locator('#settings-form button[type="submit"]').click();
    await p.waitForSelector('#site-url-error:not([hidden])');
    assert.equal(await p.locator('#site-url').getAttribute('aria-invalid'), 'true');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'site-url');
    await p.locator('#site-url').fill('');
    await p.waitForFunction(() => document.querySelector('#site-url-error').hidden);
    assert.equal(await p.locator('#site-url').getAttribute('aria-invalid'), null);
    await p.close();
  }

  // 10) 书单详情错误重试
  {
    const p = await context.newPage();
    await p.goto(origin);
    await p.locator('.nav[data-view="booklists"]').click();
    await p.waitForSelector('.booklist-card');
    await p.route('**/api/booklists/books', route => route.abort('failed'));
    await p.locator('.booklist-card').first().click();
    await p.waitForSelector('#booklist-detail-recovery:not([hidden])');
    assert.match(await p.locator('#booklist-detail-message').textContent(), /无法连接本地服务/);
    assert.equal(await p.locator('#booklist-detail-message').getAttribute('role'), 'alert');
    await p.unroute('**/api/booklists/books');
    await p.locator('#booklist-detail-retry').click();
    await p.waitForFunction(() => document.querySelector('#booklist-detail-body') && !document.querySelector('#booklist-detail-body').hidden, { timeout: 15000 });
    assert.equal(await p.locator('#booklist-detail-recovery').isHidden(), true);
    await p.close();
  }

  // 11) 大书单确认弹窗：Esc 取消并回焦；「先下载前 10 本」只提交前 10 个 id
  {
    const p = await context.newPage();
    let downloadBody = null;
    await p.route('**/api/booklists/download', route => {
      downloadBody = route.request().postDataJSON();
      return route.fulfill({ json: { added: 10, skippedLibrary: 0, skippedQueue: 0, reused: 0, message: '已加入 10 本' } });
    });
    await p.goto(origin);
    await p.locator('.nav[data-view="booklists"]').click();
    await p.waitForSelector('.booklist-card');
    await p.route('**/api/booklists/books', async route => {
      const res = await route.fetch();
      const data = await res.json();
      const template = data.books[0];
      data.books = Array.from({ length: 25 }, (_, i) => ({
        ...template, id: `/book/${1000 + i}/demo-ux`, url: `https://demo.example/book/${1000 + i}/demo-ux/book.html`,
        title: `测试书 ${i + 1}`, order: i + 1, owned: false, ownedFormat: '', queueState: '',
      }));
      data.booklist = { ...data.booklist, total: 25, owned: 0, downloadable: 25, sourceTotal: 25 };
      return route.fulfill({ response: res, json: data });
    });
    await p.locator('.booklist-card').first().click();
    await p.waitForFunction(() => document.querySelector('#booklist-detail-body') && !document.querySelector('#booklist-detail-body').hidden);
    await p.locator('#booklist-download-all').click();
    await p.locator('#confirm-dialog[open]').waitFor();
    assert.match(await p.locator('#confirm-dialog-message').textContent(), /将按书单顺序入队 25 本/);
    assert.equal(await p.evaluate(() => document.activeElement.textContent), '先不下');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('#confirm-dialog[open]'));
    await p.waitForFunction(() => document.activeElement.id === 'booklist-download-all');
    assert.equal(downloadBody, null, '取消确认后不应发起下载请求');
    await p.locator('#booklist-download-all').click();
    await p.locator('#confirm-dialog[open]').waitFor();
    await p.locator('#confirm-dialog [data-confirm-alternate]').click();
    for (let i = 0; i < 40 && !downloadBody; i++) await p.waitForTimeout(100);
    assert.ok(downloadBody, '应发起下载请求');
    assert.deepEqual(downloadBody.ids, Array.from({ length: 10 }, (_, i) => `/book/${1000 + i}/demo-ux`));
    await p.unroute('**/api/booklists/books');
    await p.unroute('**/api/booklists/download');
    await p.close();
  }

  // 12) 书库加载失败与非 JSON 响应的错误提示与重试
  {
    const p = await context.newPage();
    await p.route('**/api/library?*', route => route.abort('failed'));
    await p.goto(origin);
    await p.locator('.nav[data-view="library"]').click();
    await p.waitForSelector('#local-library-retry:not([hidden])');
    const text = await p.locator('#local-library-notice').textContent();
    assert.match(text, /无法连接本地服务/);
    assert.doesNotMatch(text, /Failed to fetch/i);
    await p.unroute('**/api/library?*');
    await p.locator('#local-library-retry').click();
    await p.waitForFunction(() => document.querySelector('#local-library-retry').hidden);
    await p.close();
  }

  // 13) 390px 移动端：可见操作控件热区 ≥36px，且无横向溢出
  {
    const p = await context.newPage();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(origin);
    await p.locator('#demo-banner:not([hidden])').waitFor();
    const small = await p.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('button, a, summary, select')) {
        if (!el.getClientRects().length || el.closest('dialog:not([open])')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const w = Math.round(r.width), h = Math.round(r.height);
        if (h < 40 || w < 40) out.push({ label: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 20), w, h });
      }
      return { overflow: document.documentElement.scrollWidth > innerWidth + 1, targets: out.filter(item => !item.label.startsWith('AI 配置') && !item.label.startsWith('书单提醒') && !item.label.startsWith('MCP')) };
    });
    assert.equal(small.overflow, false, '390px 不应横向溢出');
    assert.deepEqual(small.targets, [], `移动端存在小于 40px 的可交互控件：${JSON.stringify(small.targets)}`);
    await p.locator('.nav[data-view="settings"]').click();
    await p.waitForTimeout(400);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, '390px 设置页不应横向溢出');
    await p.close();
  }

  // 14) 新开页面确认干净状态与无脚本错误
  const clean = await context.newPage();
  await clean.goto(origin);
  await clean.waitForTimeout(500);
  assert.equal(await clean.locator('#connection-error').isHidden(), true);
  await clean.close();
  assert.deepEqual(pageErrors, []);

  console.log('check-ux OK：对比度（明暗×3 视图 0 违规）/ 异常归一化 / alert toast 与焦点归还 / 断线吸顶+重连 / 首屏主题 / 设置搜索键盘 / 搜索骨架与停止 / 字段级校验 / 书单与书库错误重试 / 大书单确认 / 移动端 40px 热区');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
