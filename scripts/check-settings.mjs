// 设置中心 UI 回归：自建演示服务 + 无头浏览器，覆盖设置中心、AI 配置与书桌摘要/流水线布局。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-settings-ui-'));
const resultsDir = path.resolve('test-results');
let service, browser;
const pageErrors = [];
const pipelineDisplay = page => page.evaluate(() => getComputedStyle(document.querySelector('#pipeline')).display);
const activeSettingsKey = page => page.locator('#view-settings [data-settings][aria-pressed="true"]').evaluate(el => el.dataset.settings);
const activeAiKey = page => page.locator('[data-ai-settings][aria-pressed="true"]').evaluate(el => el.dataset.aiSettings);

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;
  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text().slice(0, 200)); });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();

  // 1) 导航结构调整：主导航不再有 AI 配置；侧栏底部有 AI 快速入口；书桌摘要在搜索页顶部
  assert.equal(await page.locator('.nav[data-view="ai"]').count(), 0, 'AI 配置不再是主导航项');
  assert.equal(await page.locator('#ai-quick-entry').isVisible(), true, '侧栏底部应显示 AI 快速入口');
  assert.equal(await page.locator('#ai-quick-entry').evaluate(el => el.hasAttribute('data-configured')), false, 'AI 快速入口不应再设置常驻状态点');
  assert.notEqual(await page.locator('#ai-quick-entry').evaluate(el => getComputedStyle(el, '::after').content), '""', 'AI 快速入口图标上不应渲染圆点');
  assert.equal(await page.locator('#view-recommend #desk-summary').count(), 0, '书桌摘要已移出推荐页');
  assert.equal(await page.locator('#view-search #desk-summary').isVisible(), true, '书桌摘要显示在搜索书籍顶部');
  assert.equal(await page.locator('#view-search #desk-summary .desk-chip').count(), 4, '书桌摘要应包含继续阅读卡片');
  assert.equal(await page.locator('#view-search #desk-summary [data-desk-action="continue"]').isVisible(), true, '继续阅读卡片应可见');
  assert.equal(await pipelineDisplay(page), 'none', '搜索页不显示流水线');

  // 2) 流水线仅在下载队列显示
  for (const [view, expected] of [['recommend', false], ['booklists', false], ['booklist', false], ['queue', true], ['library', false]]) {
    await page.locator(`.nav[data-view="${view}"]`).click();
    await page.locator(`#view-${view}:not([hidden])`).waitFor();
    assert.equal((await pipelineDisplay(page)) !== 'none', expected, `流水线在 ${view} 视图的显隐`);
  }
  // 书桌摘要跳转到书库（点击卡片）
  await page.locator('.nav[data-view="search"]').click();
  await page.locator('#view-search:not([hidden])').waitFor();
  await page.locator('#desk-summary [data-desk-action="library"]').click();
  await page.locator('#view-library:not([hidden])').waitFor();

  // 3) 设置中心：分区标题、分组导航切换
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings:not([hidden])').waitFor();
  assert.equal(await pipelineDisplay(page), 'none', '设置页不显示流水线');
  assert.deepEqual(
    await page.locator('#view-settings .settings-section-title').allTextContents(),
    ['账号与站点', '下载', '外观', 'AI 配置', '同步', '诊断与本地数据'],
  );
  assert.equal(await page.locator('#view-settings .settings-nav-label').count(), 4, '设置侧栏分为四组');
  for (const selector of ['#settings-nav-account', '#settings-nav-download', '#settings-nav-appearance', '#settings-nav-ai', '#settings-nav-sync', '#settings-nav-diagnostics']) {
    assert.ok((await page.locator(selector).textContent()).trim().length > 0, `${selector} 应有状态文字`);
  }
  const sections = [
    ['site-settings-title', '账号与站点', 'group-site-settings-title'],
    ['download-settings-title', '下载', 'group-download-settings-title'],
    ['appearance-title', '外观', 'group-appearance-title'],
    ['ai-settings-title', 'AI 配置', 'group-ai-settings-title'],
    ['sync-title', '同步', 'group-sync-title'],
    ['diagnostics-title', '诊断与本地数据', 'group-diagnostics-title'],
  ];
  for (const [key, heading, groupId] of sections) {
    await page.locator(`#view-settings [data-settings="${key}"]`).click();
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(await activeSettingsKey(page), key);
    assert.deepEqual(await page.locator('#view-settings .settings-group:not([hidden])').evaluateAll(list => list.map(el => el.id)), [groupId]);
  }

  // 3b) 传书已拆为独立视图：侧栏工具入口进入，设置中心不再包含传书
  assert.equal(await page.locator('#view-settings [data-settings="transfer-settings-title"]').count(), 0, '设置中心不应再有传书分区');
  await page.locator('.nav[data-view="transfer"]').click();
  await page.locator('#view-transfer:not([hidden])').waitFor();
  assert.equal(await page.locator('#view-transfer #transfer-settings').isVisible(), true, '独立传书页应显示传书设置与记录');
  assert.equal(await page.locator('#view-transfer .transfer-panel').count(), 5, '传书页应包含 4 个目标和最近传书记录');
  assert.equal(await page.locator('#transfer-go-library').isVisible(), true, '传书页应提供去书库选书入口');
  assert.equal(await pipelineDisplay(page), 'none', '传书页不显示流水线');
  await page.screenshot({ path: path.join(resultsDir, 'transfer-view.png') });
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings:not([hidden])').waitFor();

  // 4) 外观：明暗主题预览卡即点即生效，并同步徽标/侧栏状态
  await page.locator('#view-settings [data-settings="appearance-title"]').click();
  assert.equal(await page.locator('#appearance-options .theme-option').count(), 2);
  const saveTheme = theme => {
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/appearance' && response.request().method() === 'POST' && response.ok());
    return page.locator(`input[name="appearance-theme"][value="${theme}"]`).check().then(() => saved);
  };
  await saveTheme('dark');
  await page.waitForSelector('html[data-theme="dark"]', { state: 'attached' });
  await page.waitForFunction(() => document.querySelector('#settings-badge-appearance .settings-badge-text').textContent === '暗色主题');
  assert.equal((await page.locator('#settings-nav-appearance').textContent()).trim(), '暗色主题');
  await saveTheme('light');
  await page.waitForSelector('html[data-theme="light"]', { state: 'attached' });
  await page.waitForFunction(() => document.querySelector('#settings-badge-appearance .settings-badge-text').textContent === '明亮主题');

  // 5) 分区记忆：切换到同步后刷新页面，仍回到同步分区
  await page.locator('#view-settings [data-settings="sync-title"]').click();
  assert.equal(await page.evaluate(() => localStorage.getItem('booknest.settingsSection')), 'sync-title');
  await page.reload();
  await page.locator('.nav[data-view="settings"]').click();
  await page.locator('#view-settings:not([hidden])').waitFor();
  assert.equal(await activeSettingsKey(page), 'sync-title', '刷新后恢复上次设置分区');
  assert.equal(await page.locator('#group-sync-title').isVisible(), true);

  // 6) 设置搜索：浮层结果（不挤压导航）→ 回车/点击跳转并展开折叠面板；Esc/点外部关闭
  await page.locator('#view-settings [data-settings="site-settings-title"]').click();
  await page.locator('#settings-search').fill('额度恢复');
  await page.locator('#settings-search-results .settings-search-hit').first().waitFor();
  assert.equal(await page.locator('#settings-search-results').evaluate(el => getComputedStyle(el).position), 'absolute');
  await page.screenshot({ path: path.join(resultsDir, 'settings-hub-search-overlay.png') });
  await page.locator('#settings-search').press('Enter');
  await page.waitForFunction(() => document.querySelector('#view-settings [data-settings][aria-pressed="true"]')?.dataset.settings === 'download-settings-title');
  assert.equal(await page.locator('#quota-recovery-options').evaluate(el => el.open), true, '跳转到折叠项时自动展开');
  assert.equal(await page.locator('#settings-search').inputValue(), '');
  assert.equal(await page.locator('#settings-search-results').isHidden(), true);

  await page.locator('#settings-search').fill('没有这个设置项zzz');
  await page.locator('.settings-search-empty').waitFor();
  assert.match(await page.locator('.settings-search-empty').textContent(), /没有找到相关设置/);
  await page.locator('#settings-search').press('Escape');
  assert.equal(await page.locator('#settings-search-results').isHidden(), true);
  assert.equal(await page.locator('#settings-search').inputValue(), '');

  await page.locator('#settings-search').fill('额度恢复');
  await page.locator('#settings-search-results .settings-search-hit').first().waitFor();
  await page.locator('#view-settings .settings-group:not([hidden]) .settings-lead').click();
  assert.equal(await page.locator('#settings-search-results').isHidden(), true, '点击外部收起搜索结果');
  assert.equal(await page.locator('#settings-search').inputValue(), '额度恢复', '点击外部保留搜索词');
  await page.locator('#settings-search').fill('');

  // 7) 搜索 AI 配置项：自动切到 AI 分区 + 对应子页签，并点亮快速入口
  await page.locator('#settings-search').fill('MCP');
  await page.locator('#settings-search-results .settings-search-hit').first().waitFor();
  assert.ok((await page.locator('#settings-search-results .settings-search-hit strong').allTextContents()).some(text => /MCP/.test(text)));
  await page.locator('#settings-search-results .settings-search-hit').first().click();
  await page.waitForFunction(() => document.querySelector('#view-settings [data-settings][aria-pressed="true"]')?.dataset.settings === 'ai-settings-title');
  await page.waitForFunction(() => document.querySelector('[data-ai-settings][aria-pressed="true"]')?.dataset.aiSettings === 'mcp');
  assert.equal(await page.locator('#ai-mcp-pane').isVisible(), true);
  assert.equal(await page.locator('#ai-quick-entry').evaluate(el => el.classList.contains('is-active')), true);
  assert.equal(await page.locator('#ai-quick-entry').getAttribute('aria-current'), 'page');
  await page.locator('[data-ai-settings="preference"]').click();

  // 8) 侧栏 AI 快速入口：从搜索页进入设置 → AI 配置；子页签切换；离开后高亮取消
  await page.locator('.nav[data-view="search"]').click();
  await page.locator('#view-search:not([hidden])').waitFor();
  await page.locator('#ai-quick-entry').click();
  await page.locator('#view-settings:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('#view-settings [data-settings][aria-pressed="true"]')?.dataset.settings === 'ai-settings-title');
  assert.equal(await activeAiKey(page), 'preference', '快速入口默认打开 PDF 默认处理方式');
  assert.equal(await page.locator('#ai-preference-pane').isVisible(), true);
  for (const [key, paneId] of [['model', 'ai-model-pane'], ['api', 'ai-api-pane'], ['mcp', 'ai-mcp-pane'], ['preference', 'ai-preference-pane']]) {
    await page.locator(`[data-ai-settings="${key}"]`).click();
    await page.locator(`#${paneId}:not([hidden])`).waitFor();
    assert.equal(await activeAiKey(page), key);
  }
  await page.locator('#view-settings [data-settings="download-settings-title"]').click();
  assert.equal(await page.locator('#ai-quick-entry').evaluate(el => el.classList.contains('is-active')), false, '离开 AI 分区后取消高亮');
  assert.equal(await page.locator('#ai-quick-entry').getAttribute('aria-current'), null);

  // 来自 MCP 弹窗 / 转换对话框的跳转事件
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('zlib:open-ai-settings', { detail: { section: 'mcp' } })));
  await page.waitForFunction(() => document.querySelector('[data-ai-settings][aria-pressed="true"]')?.dataset.aiSettings === 'mcp');
  assert.equal(await page.evaluate(() => document.querySelector('.view:not([hidden])')?.id), 'view-settings');
  assert.equal(await page.locator('#ai-mcp-pane').isVisible(), true);
  await page.screenshot({ path: path.join(resultsDir, 'settings-hub-ai.png') });

  // 8b) 本地文件与会话：下载位置可自定义保存；不再显示浏览器配置目录
  await page.locator('#view-settings [data-settings="diagnostics-title"]').click();
  await page.locator('#group-diagnostics-title').waitFor();
  const diagnostics = page.locator('#group-diagnostics-title');
  assert.equal(await diagnostics.getByText('会话存储', { exact: true }).count(), 0, '不再显示会话存储行');
  assert.equal(await diagnostics.getByText('browser-profile-chrome', { exact: false }).count(), 0, '不再显示浏览器配置目录');
  await diagnostics.locator('summary', { hasText: '本地文件与会话' }).click();
  const downloadInput = page.locator('#download-directory');
  await downloadInput.waitFor();
  assert.equal(await downloadInput.evaluate(el => el.tagName), 'INPUT', '下载位置应为可编辑输入框');
  const initialDirectory = await downloadInput.inputValue();
  assert.ok(initialDirectory.length > 0, '下载位置应显示当前目录');
  const customDirectory = path.join(dataDir, 'custom-books');
  await downloadInput.fill(customDirectory);
  await page.locator('#save-download-directory').click();
  await page.waitForFunction(dir => document.querySelector('#download-directory')?.value === dir
    && document.querySelector('#download-directory-input')?.value === dir, customDirectory, { timeout: 8000 });
  const savedDirectory = await page.evaluate(async () => (await (await fetch('/api/state')).json()).settings.downloadDirectory);
  assert.equal(savedDirectory, customDirectory, '下载位置应保存到设置');
  // 空值保存给出内联错误
  await downloadInput.fill('');
  await page.locator('#save-download-directory').click();
  await page.locator('#download-directory-error').waitFor();
  assert.match(await page.locator('#download-directory-error').textContent(), /请填写下载保存目录/);
  // 恢复原目录
  await downloadInput.fill(initialDirectory);
  await page.locator('#save-download-directory').click();
  await page.waitForFunction(dir => document.querySelector('#download-directory')?.value === dir, initialDirectory, { timeout: 8000 });
  await page.screenshot({ path: path.join(resultsDir, 'settings-download-location.png') });

  // 9) 响应式：桌面 / 窄桌面 / 折叠侧栏 / 移动端均无横向溢出，快速入口保持可见
  await page.locator('#view-settings [data-settings="appearance-title"]').click();
  for (const [width, height] of [[1280, 900], [1100, 820], [900, 800], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(240);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${width}px 设置页不得横向溢出`);
    assert.equal(await page.locator('#ai-quick-entry').isVisible(), true, `${width}px 快速入口应可见`);
  }
  assert.equal(await page.locator('#settings-search').isVisible(), true, '移动端仍可搜索设置项');

  assert.deepEqual(pageErrors, []);
  console.log('check-settings OK：设置分区切换/主题预览卡/分区记忆/设置搜索跳转/AI 快速入口与子页签/书桌摘要位置/流水线仅队列/响应式');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
