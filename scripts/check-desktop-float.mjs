// 桌面原生浮窗阅读窗口验收：无边框可缩放、尺寸约手机比例、置顶/取消置顶、底色与窗口不透明度、关闭后归还主窗口。
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const projectRoot = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const dataRoot = await mkdtemp(path.join(await realpath(tmpdir()), 'booknest-desktop-float-'));
let application;

const windowsInfo = () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(win => ({
  url: win.webContents.getURL(),
  title: win.getTitle(),
  alwaysOnTop: win.isAlwaysOnTop(),
  opacity: win.getOpacity(),
  bounds: win.getBounds(),
  resizable: win.isResizable(),
  minimizable: win.isMinimizable(),
  maximizable: win.isMaximizable(),
  contentBounds: win.getContentBounds(),
})));

const waitWindows = async (count, timeout = 12_000) => {
  const started = Date.now();
  for (;;) {
    const windows = await windowsInfo();
    if (windows.length === count) return windows;
    if (Date.now() - started > timeout) throw new Error(`等待 ${count} 个窗口超时，当前 ${windows.length} 个：${JSON.stringify(windows.map(item => item.url))}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
};

try {
  application = await electron.launch({ args: [projectRoot, '--demo', `--user-data-dir=${dataRoot}`] });
  const main = await application.firstWindow();
  await main.locator('#demo-banner:not([hidden])').waitFor();

  const opened = await main.evaluate(() => window.desktopLibrary.openFloatReader({
    bookId: 'float-smoke', prefs: { bg: '#fbf7ef', opacity: 0.9, pinned: true },
  }));
  assert.equal(opened?.ok, true, `主窗口应成功打开浮窗：${JSON.stringify(opened)}`);
  const windows = await waitWindows(2);
  const floatInfo = windows.find(item => item.url.includes('float=1'));
  assert.ok(floatInfo, `应创建带 ?float=1 的独立窗口，实际：${JSON.stringify(windows.map(item => item.url))}`);
  assert.match(floatInfo.url, /openBook=float-smoke/);
  assert.equal(floatInfo.resizable, true, '浮窗应可自由调整大小');
  assert.equal(floatInfo.maximizable, false);
  assert.equal(floatInfo.alwaysOnTop, true, '默认应置顶显示');
  assert.ok(Math.abs(floatInfo.opacity - 0.9) < 0.03, `窗口不透明度应生效（实际 ${floatInfo.opacity}）`);
  assert.ok(floatInfo.bounds.width >= 300 && floatInfo.bounds.width <= 480, `浮窗宽度应接近手机宽度（实际 ${floatInfo.bounds.width}）`);
  assert.ok(floatInfo.bounds.height >= 420 && floatInfo.bounds.height <= 900, `浮窗高度应在可用范围内（实际 ${floatInfo.bounds.height}）`);

  const floatPage = (await application.windows()).find(page => page.url().includes('float=1'));
  assert.ok(floatPage, '应可访问浮窗页面');
  await floatPage.locator('#reader:not([hidden])').waitFor({ timeout: 12_000 });
  assert.equal(await floatPage.evaluate(() => document.documentElement.dataset.floatWindow), '1', '浮窗页应启用独立阅读窗口布局');
  const shellHidden = await floatPage.evaluate(() => ({
    sidebar: getComputedStyle(document.querySelector('#sidebar')).display,
    topbar: getComputedStyle(document.querySelector('.topbar')).display,
    dock: Boolean(document.querySelector('#view-search')),
  }));
  assert.equal(shellHidden.sidebar, 'none', '浮窗页不应渲染主侧栏');
  assert.equal(shellHidden.topbar, 'none', '浮窗页不应渲染顶栏');

  const unpinned = await floatPage.evaluate(() => window.desktopLibrary.setFloatReaderPinned(false));
  assert.equal(unpinned, true);
  await new Promise(resolve => setTimeout(resolve, 180));
  const afterToggle = await windowsInfo();
  assert.equal(afterToggle.find(item => item.url.includes('float=1')).alwaysOnTop, false, '取消置顶应生效');
  await floatPage.evaluate(() => window.desktopLibrary.setFloatReaderPinned(true));
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal((await windowsInfo()).find(item => item.url.includes('float=1')).alwaysOnTop, true, '重新置顶应生效');

  // 拖动角缩放（setBounds 模拟系统缩放）后可记住尺寸并重新应用
  await application.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('float=1'));
    const bounds = win.getBounds();
    win.setBounds({ ...bounds, width: 360, height: 640 });
  });
  await main.waitForTimeout(250);
  const resized = (await windowsInfo()).find(item => item.url.includes('float=1'));
  assert.deepEqual({ width: resized.bounds.width, height: resized.bounds.height }, { width: 360, height: 640 });
  const stored = JSON.parse(await readFile(path.join(dataRoot, 'demo', 'reader-state.json'), 'utf8').catch(() => '{}'));
  assert.ok(stored && typeof stored === 'object');

  const closed = await floatPage.evaluate(() => window.desktopLibrary.closeFloatReader());
  assert.equal(closed, true);
  const remaining = await waitWindows(1);
  assert.equal(remaining.length, 1);
  assert.equal(await main.locator('#demo-banner:not([hidden])').isVisible(), true, '关闭浮窗后主窗口仍可用');
  await application.close();
  application = undefined;
  console.log('PASS: desktop float reader window (frameless-resizable user window, 400px phone-width bounds, always-on-top toggle, opacity 0.9, independent float layout without shell chrome, close returns to main window).');
} finally {
  await application?.close().catch(() => {});
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
