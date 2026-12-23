import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, screen, shell, Tray } from 'electron';
import squirrelStartup from 'electron-squirrel-startup';
import { randomUUID } from 'node:crypto';
import { constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLibrary } from '../src/server.js';
import { epubPdfRenderer } from './epub-pdf.js';
import { fetchDesktopModel } from './model-download.js';
import { jupiterAsset } from '../src/jupiter-model.js';
import { calibreNoHandoffPreferences } from '../src/calibreno-handoff.js';
import { migrateLegacyData, recoverInterruptedLegacyImport } from '../src/desktop-migration.js';
import { downloadDirectoryPath } from '../src/utils.js';
import { windowsMcpRuntime } from './windows-mcp-launcher.js';
import { ElectronSiteProvider, SITE_ENGINE_PARTITION } from './site-engine.js';

const desktopDirectory = path.dirname(fileURLToPath(import.meta.url));
const appIconPath = path.join(desktopDirectory, 'app-icon.png');
const windowIconPath = process.platform === 'win32' ? appIconPath : path.join(desktopDirectory, 'tray.png');
const displayName = 'BookNest';
const installedWindowsAppId = 'com.squirrel.booknest_local_library.BookNest';
const windows = process.platform === 'win32';
const demo = process.argv.includes('--demo');
// 仅后台服务模式：把 Electron 当站点引擎 + 本地服务宿主使用，不创建主窗口（供浏览器预览面板挂载）。
const serverOnly = process.env.BOOKNEST_SERVER_ONLY === '1' || process.argv.includes('--server-only');
const maxBooklistBytes = 1024 * 1024;
const selectionChannel = 'desktop-library:choose-directory';
const revealChannel = 'desktop-library:reveal-file';
const libraryFormats = new Map([
  ['EPUB', '.epub'], ['PDF', '.pdf'], ['MOBI', '.mobi'], ['AZW3', '.azw3'],
  ['DJVU', '.djvu'], ['FB2', '.fb2'], ['TXT', '.txt'], ['DEMO', '.demo.txt'],
]);
const visibleNotifications = new Set();
let mainWindow;
let tray;
let siteLoginWindow = null;
let floatReaderWindow = null;
let service;
let startingService;
let quitting = false;
let allowQuit = false;
let confirmingClose = false;
let importing = false;

function windowsInstallRoot() {
  const executableDirectory = path.dirname(process.execPath);
  const root = path.dirname(executableDirectory);
  if (windows && app.isPackaged && /^app-\d/.test(path.basename(executableDirectory))
    && existsSync(path.join(root, 'Update.exe'))) return root;
}

function windowsAppId() {
  if (windowsInstallRoot()) return installedWindowsAppId;
  // The Windows taskbar otherwise groups these windows under an existing installation's shortcut.
  return app.isPackaged ? 'com.booknest.desktop.portable' : 'com.booknest.desktop.development';
}

function desktopMcpLauncher() {
  const root = windowsInstallRoot();
  let command = process.execPath;
  let entry = path.join(app.getAppPath(), 'src', 'mcp-stdio.js');
  if (root) {
    try {
      const runtime = windowsMcpRuntime(app.getPath('userData'), command);
      entry = path.join(runtime, path.relative(path.dirname(command), entry));
      command = path.join(runtime, path.basename(command));
    } catch (error) {
      console.warn('Could not refresh the Windows MCP runtime:', error.code || error.message);
    }
  }
  return { command, args: [entry], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

function syncWindowsInstallIcon() {
  const root = windowsInstallRoot();
  if (!root) return;
  const target = path.join(root, 'app.ico');
  let temporary;
  try {
    // Squirrel keeps an existing app.ico when it upgrades the uninstall entry.
    const brand = readFileSync(path.join(process.resourcesPath, 'app-icon.ico'));
    try { if (readFileSync(target).equals(brand)) return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    temporary = path.join(root, `.app-icon-${randomUUID()}.tmp`);
    writeFileSync(temporary, brand, { flag: 'wx' });
    renameSync(temporary, target);
  } catch (error) {
    console.warn('Could not refresh the Windows installation icon:', error.code);
  } finally { if (temporary) try { rmSync(temporary, { force: true }); } catch {} }
}

function desktopDataDirectory() {
  // 允许网页预览/开发环境复用同一份数据目录（与 node src/server.js 的 .data/live 对齐）。
  if (process.env.BOOKNEST_DATA_DIR) return path.resolve(process.env.BOOKNEST_DATA_DIR);
  return path.join(app.getPath('userData'), demo ? 'demo' : 'live');
}

function defaultDownloadDirectory() {
  return demo ? path.join(desktopDataDirectory(), 'books') : path.join(app.getPath('downloads'), 'BookNest');
}

function prepareProfile() {
  try {
    const customData = app.commandLine.getSwitchValue('user-data-dir') || process.env.BOOKNEST_USER_DATA;
    // The background preview service must not share the installed app's profile and single-instance lock,
    // otherwise launching the installed shortcut silently exits while the preview is running.
    const profileName = serverOnly ? 'BookNest Local Library Preview' : 'BookNest Local Library';
    const userData = customData ? path.resolve(customData) : path.join(app.getPath('appData'), profileName);
    mkdirSync(userData, { recursive: true });
    app.setPath('userData', userData);
    app.setPath('sessionData', userData);
    return app.requestSingleInstanceLock();
  } catch (error) {
    dialog.showErrorBox('无法打开应用数据目录', error.message);
    return false;
  }
}

function bundledPdfWorker() {
  if (process.platform !== 'win32') return undefined;
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), '.local', 'pdf-runtime', 'dist');
  return path.join(resources, 'pdf-ocr', 'pdf-ocr.exe');
}

function bundledKindleWorker() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined;
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), '.local', 'kindle-runtime', 'dist');
  return path.join(resources, 'kindle-runtime', 'mobitool.exe');
}

function bundledKindleWriter() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined;
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), '.local', 'epub3-kindle-runtime', 'dist');
  return path.join(resources, 'epub3-kindle', 'epub3-kindle.exe');
}

function bundledLocalModelRuntime() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined;
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), '.local', 'llama-runtime', 'dist');
  return path.join(resources, 'llama-runtime', 'llama-server.exe');
}

function jupiterModelSource() {
  if (!windows || process.arch !== 'x64' || demo) return undefined;
  return process.env.ZLIB_JUPITER_MODEL_URL || (app.isPackaged ? jupiterAsset.downloadUrl : undefined);
}

const desktopCredentials = {
  async seal(secret) {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error();
      return (await safeStorage.encryptStringAsync(secret)).toString('base64');
    } catch {
      throw new Error('系统凭证存储暂不可用，请检查系统密钥服务后重试');
    }
  },
  async open(secret) {
    try {
      return (await safeStorage.decryptStringAsync(Buffer.from(secret, 'base64'))).result;
    } catch {
      throw new Error('无法读取保存的凭证，请重新配置');
    }
  },
};

function startService() {
  startingService = (async () => {
    const dataDir = desktopDataDirectory();
    if (!demo) await recoverInterruptedLegacyImport(dataDir);
    service = await startLibrary({
      dataDir,
      version: app.getVersion(),
      defaultDirectory: defaultDownloadDirectory(),
      demo,
      // 默认随机端口；设置 PORT 可固定端口（便于把桌面应用的服务直接挂到预览面板）。
      port: Number(process.env.PORT) || 0,
      pdfWorkerPath: bundledPdfWorker(),
      epubPdfRenderer,
      kindleWorkerPath: bundledKindleWorker(),
      kindleWriterPath: bundledKindleWriter(),
      localModelRuntime: bundledLocalModelRuntime(),
      jupiterModelSource: jupiterModelSource(),
      jupiterModelFetch: fetchDesktopModel,
      allowExports: true,
      calibreNoHandoffDirectory: demo ? undefined : process.env.ZLIB_CALIBRENO_HANDOFF_DIR,
      calibreNoHandoffPreferencesPath: demo ? undefined : calibreNoHandoffPreferences(app.getPath('appData')),
      calibreNoHandoffLegacyDirectory: path.join(app.getPath('appData'), 'BookNest-CalibreNo', 'inbox'),
      transferCredentials: desktopCredentials,
      webdavCredentials: desktopCredentials,
      aiCredentials: desktopCredentials,
      accountCredentials: desktopCredentials,
      createSiteProvider: options => new ElectronSiteProvider({ ...options, openLoginWindow: openSiteLoginWindow }),
      mcpLauncher: desktopMcpLauncher(),
      onBooklistCompletion: showCompletionNotification,
      onThemeChange(theme) {
        nativeTheme.themeSource = theme;
      },
      onShutdown(error) {
        if (error) dialog.showErrorBox('停止服务时遇到问题', error.message);
        void quit('desktop-api-shutdown', true);
      },
    });
  })();
  return startingService;
}

async function quit(reason, serviceAlreadyClosed = false) {
  if (quitting || importing) return;
  quitting = true;
  try {
    await startingService?.catch(() => {});
    if (!serviceAlreadyClosed) await service?.close(reason);
  } catch (error) {
    dialog.showErrorBox('停止服务时遇到问题', error.message);
  } finally {
    tray?.destroy();
    allowQuit = true;
    app.quit();
  }
}

function restoreWindow() {
  if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  tray?.destroy();
  tray = undefined;
}

function showCompletionNotification(record) {
  if (!Notification.isSupported() || !mainWindow || quitting || importing) return;
  const notification = new Notification({
    title: '书单已处理完毕',
    body: `${record.title.slice(0, 100)} · 完成 ${record.completed} 本 · 失败 ${record.failed} 本 · 已存在 ${record.existing} 本${record.cancelled ? ` · 已取消 ${record.cancelled} 本` : ''}`,
  });
  visibleNotifications.add(notification);
  notification.once('close', () => visibleNotifications.delete(notification));
  notification.once('failed', () => visibleNotifications.delete(notification));
  notification.once('click', () => {
    visibleNotifications.delete(notification);
    if (!mainWindow || mainWindow.isDestroyed() || quitting || importing) return;
    restoreWindow();
    if (!mainWindow.webContents.isCrashed()) mainWindow.webContents.send('desktop-library:show-completion', record.id);
  });
  notification.show();
}

function hideForBackground() {
  if (!tray) {
    const icon = nativeImage.createFromPath(windowIconPath).resize({ width: 18, height: 18 });
    tray = new Tray(icon);
    tray.setToolTip(displayName);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: restoreWindow },
      { label: '暂停并退出', click: () => void quit('desktop-tray-quit') },
    ]));
    tray.on('double-click', restoreWindow);
  }
  mainWindow.hide();
}

async function requestWindowClose() {
  if (importing || quitting || confirmingClose) return;
  if (!service?.isWorking()) {
    await quit('desktop-window-close');
    return;
  }
  confirmingClose = true;
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      message: '任务仍在运行',
      detail: '可关闭窗口并继续处理任务，或保存任务状态后退出。',
      buttons: ['继续后台运行', '暂停并退出', '取消'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 0) hideForBackground();
    if (response === 1) await quit('desktop-window-close');
  } catch (error) {
    dialog.showErrorBox('关闭窗口时遇到问题', error.message);
  } finally {
    confirmingClose = false;
  }
}

function parseUrl(value) {
  try { return new URL(value); } catch { return null; }
}

function isAppPage(url) {
  return Boolean(service && url?.origin === service.origin && url.pathname === '/');
}

function setupWindowAccess(window) {
  const contents = window.webContents;
  const allowedNavigation = value => {
    const target = parseUrl(value);
    return isAppPage(target) || Boolean(service && target?.origin === service.origin && /^\/api\/files\/[\w-]+$/.test(target.pathname));
  };
  contents.setWindowOpenHandler(({ url }) => {
    const target = parseUrl(url);
    if (isAppPage(parseUrl(contents.getURL())) && target?.protocol === 'https:' && !target.username && !target.password) {
      void shell.openExternal(target.href).catch(error => dialog.showErrorBox('无法打开链接', error.message));
    }
    return { action: 'deny' };
  });
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame || !allowedNavigation(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', event => {
    if (!allowedNavigation(event.url)) event.preventDefault();
  });
  contents.on('did-navigate', (_event, url) => {
    // Chromium also permits certain non-network documents without a cancellable navigation event.
    if (service && !quitting && !allowedNavigation(url)) {
      void contents.loadURL(service.origin).catch(() => {});
    }
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.webRequest.onBeforeRequest((details, respond) => {
    const cancel = details.resourceType === 'subFrame' || (details.resourceType === 'mainFrame' && !allowedNavigation(details.url));
    respond({ cancel });
  });
  contents.session.setPermissionCheckHandler((_contents, permission, origin) =>
    permission === 'clipboard-sanitized-write' && Boolean(service) && parseUrl(origin)?.origin === service.origin);
  contents.session.setPermissionRequestHandler((_contents, permission, respond, details) =>
    respond(permission === 'clipboard-sanitized-write' && isAppPage(parseUrl(details.requestingUrl))));
}

function trustedRenderer(event) {
  return event.sender === mainWindow?.webContents &&
    event.senderFrame?.parent === null &&
    isAppPage(parseUrl(event.senderFrame.url));
}

/* ---------------- 浮窗阅读：独立、可置顶、可拖边角缩放的阅读窗口 ---------------- */

function floatWindowTrusted(event) {
  return Boolean(floatReaderWindow) && !floatReaderWindow.isDestroyed() &&
    event.sender === floatReaderWindow.webContents &&
    event.senderFrame?.parent === null &&
    isAppPage(parseUrl(event.senderFrame.url));
}

function sanitizeFloatPrefs(input) {
  const source = input && typeof input === 'object' ? input : {};
  const bg = /^#[0-9a-f]{6}$/i.test(source.bg || '') ? String(source.bg).toLowerCase() : '#fbf7ef';
  const opacity = Math.min(1, Math.max(0.35, Number.isFinite(Number(source.opacity)) ? Number(source.opacity) : 0.88));
  return { bg, opacity, pinned: source.pinned !== false };
}

let floatWindowPinned = false;
let floatKeepOnTopTimer = null;

function stopFloatKeepOnTop() {
  if (floatKeepOnTopTimer) {
    clearInterval(floatKeepOnTopTimer);
    floatKeepOnTopTimer = null;
  }
}

// 全屏游戏激活时可能把自己也设为置顶或直接用全屏表面盖住其他窗口，只在打开/切换时声明一次置顶会失效。
// 置顶期间持续（并在失焦/恢复时立即）重新声明置顶并把浮窗抬到置顶窗口组最上层；moveTop 不抢焦点。
function keepFloatWindowOnTop() {
  const win = floatReaderWindow;
  if (!floatWindowPinned || !win || win.isDestroyed()) return;
  if (!win.isVisible() || win.isMinimized()) return;
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
}

function applyFloatWindowPinned(win, pinned) {
  floatWindowPinned = Boolean(pinned);
  stopFloatKeepOnTop();
  if (!win || win.isDestroyed()) return;
  if (!floatWindowPinned) {
    win.setAlwaysOnTop(false);
    return;
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  keepFloatWindowOnTop();
  floatKeepOnTopTimer = setInterval(keepFloatWindowOnTop, 650);
  floatKeepOnTopTimer.unref?.();
}

function applyFloatWindowPrefs(win, prefs) {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(prefs.bg);
  win.setOpacity(prefs.opacity);
  applyFloatWindowPinned(win, prefs.pinned);
}

function closeFloatReaderWindow() {
  const win = floatReaderWindow;
  if (win && !win.isDestroyed()) win.close();
}

async function openFloatReaderWindow(payload = {}) {
  if (!service || quitting) return { ok: false, error: '服务尚未就绪，请稍后重试' };
  const bookId = typeof payload?.bookId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.bookId) ? payload.bookId : '';
  if (!bookId) return { ok: false, error: '缺少书籍编号，无法打开浮窗阅读' };
  const prefs = sanitizeFloatPrefs(payload?.prefs);
  const target = new URL(service.origin);
  target.searchParams.set('float', '1');
  target.searchParams.set('openBook', bookId);
  target.searchParams.set('t', String(Date.now()));

  if (floatReaderWindow && !floatReaderWindow.isDestroyed()) {
    applyFloatWindowPrefs(floatReaderWindow, prefs);
    await floatReaderWindow.loadURL(target.href);
    if (floatReaderWindow.isMinimized()) floatReaderWindow.restore();
    floatReaderWindow.show();
    floatReaderWindow.focus();
    return { ok: true };
  }

  const anchor = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
  const area = (anchor ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay()).workArea;
  const width = 400;
  const height = Math.min(820, Math.max(520, area.height - 64));
  const preferredX = anchor ? anchor.x + anchor.width - width - 28 : area.x + area.width - width - 24;
  const x = Math.max(area.x + 12, Math.min(area.x + area.width - width - 12, preferredX));
  const preferredY = anchor ? anchor.y + 40 : area.y + 48;
  const y = Math.max(area.y + 12, Math.min(area.y + area.height - height - 12, preferredY));

  const win = new BrowserWindow({
    title: `${displayName} · 浮窗阅读`,
    width,
    height,
    minWidth: 300,
    minHeight: 420,
    x,
    y,
    frame: false,
    thickFrame: true, // Windows：无边框窗口仍保留系统边缘/角落缩放与阴影
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    minimizable: true,
    show: false,
    alwaysOnTop: prefs.pinned,
    backgroundColor: prefs.bg,
    icon: windowIconPath,
    webPreferences: {
      preload: path.join(desktopDirectory, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'local-library-window',
    },
  });
  if (windows) win.removeMenu();
  setupWindowAccess(win);
  floatReaderWindow = win;
  win.setSkipTaskbar(false);
  for (const event of ['blur', 'focus', 'show', 'restore']) {
    win.on(event, () => {
      if (!floatWindowPinned) return;
      keepFloatWindowOnTop();
      // 游戏拿到焦点后可能再次置顶自己，稍后再抬一次
      if (event === 'blur') setTimeout(keepFloatWindowOnTop, 220);
    });
  }
  win.on('closed', () => {
    if (floatReaderWindow === win) {
      stopFloatKeepOnTop();
      floatWindowPinned = false;
      floatReaderWindow = null;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop-library:float-reader-closed');
    }
  });
  win.setOpacity(prefs.opacity);
  applyFloatWindowPinned(win, prefs.pinned);
  try {
    await win.loadURL(target.href);
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    return { ok: false, error: error?.message || '无法打开浮窗阅读' };
  }
  if (win.isDestroyed()) return { ok: false, error: '浮窗已关闭' };
  win.show();
  win.focus();
  return { ok: true };
}

// 应用内登录窗口与内置站点引擎共用同一会话分区，Cookie 即时共享。
const SITE_LOGIN_PARTITION = SITE_ENGINE_PARTITION;

function siteLoginPrefillScript(email, password) {
  return `(() => {
    const email = ${JSON.stringify(email || '')};
    const password = ${JSON.stringify(password || '')};
    if (!email && !password) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const fill = (input, value) => {
      if (!input || !value) return;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const inputs = [...document.querySelectorAll('input')].filter(input => input.offsetParent !== null && !input.disabled && !input.readOnly);
    const passwordInput = inputs.find(input => input.type === 'password');
    const emailInput = inputs.find(input => input !== passwordInput && ['email', 'text', ''].includes((input.type || '').toLowerCase())
      && /email|user|login|name|account|账号|邮箱|用户名/i.test([input.name, input.id, input.placeholder, input.autocomplete].filter(Boolean).join(' ')));
    fill(emailInput, email);
    fill(passwordInput, password);
  })()`;
}

async function openSiteLoginWindow() {
  if (!service || quitting || demo) throw new Error('当前无法打开登录窗口');
  if (siteLoginWindow && !siteLoginWindow.isDestroyed()) { siteLoginWindow.focus(); return { message: '登录窗口已打开' }; }
  const site = String(service.currentSite?.() || '').trim();
  let loginUrl;
  try { loginUrl = new URL(site); } catch { throw new Error('请先在「账号与站点」填写并保存站点地址'); }
  if (!/^https?:$/.test(loginUrl.protocol)) throw new Error('站点地址必须是 http(s) 地址');
  const origin = loginUrl.origin;
  const info = await service.accountLoginInfo?.().catch(() => ({}));
  const win = new BrowserWindow({
    width: 1020, height: 820, minWidth: 720, minHeight: 560,
    parent: mainWindow, show: true, autoHideMenuBar: true,
    title: `登录 z站 · ${displayName}`,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      partition: SITE_LOGIN_PARTITION,
    },
  });
  siteLoginWindow = win;
  const loginSession = win.webContents.session;
  let lastImport = '';
  let syncing = false;
  const syncCookies = async () => {
    if (syncing || !service || quitting) return;
    syncing = true;
    try {
      const cookies = await loginSession.cookies.get({ url: origin + '/' });
      if (!cookies.length) return;
      const fingerprint = JSON.stringify(cookies.map(cookie => [cookie.name, cookie.value]));
      if (fingerprint === lastImport) return;
      lastImport = fingerprint;
      await service.importSiteCookies(cookies);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop-library:site-login-synced', { count: cookies.length });
    } catch { /* 单次同步失败不影响登录 */ }
    finally { syncing = false; }
  };
  const timer = setInterval(() => void syncCookies(), 1500);
  win.webContents.on('did-finish-load', () => {
    void syncCookies();
    if (info?.email || info?.password) {
      win.webContents.executeJavaScript(siteLoginPrefillScript(info.email, info.password), true).catch(() => {});
    }
  });
  win.webContents.on('did-navigate', () => void syncCookies());
  win.webContents.on('did-navigate-in-page', () => void syncCookies());
  win.on('closed', () => {
    clearInterval(timer);
    void syncCookies().finally(() => {
      if (siteLoginWindow === win) siteLoginWindow = null;
    });
  });
  await win.loadURL(loginUrl.href).catch(error => { if (!win.isDestroyed()) win.destroy(); throw error; });
  return { message: '已打开应用内登录窗口，完成登录后回到应用即可' };
}

function installDirectoryActions() {
  const canUseAppMenu = event => process.platform === 'win32' && trustedRenderer(event) && !quitting;
  const mainWindowFrom = event => trustedRenderer(event) && mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  ipcMain.handle('desktop-library:window-minimize', event => {
    const win = mainWindowFrom(event);
    if (win) win.minimize();
  });
  ipcMain.handle('desktop-library:window-toggle-maximize', event => {
    const win = mainWindowFrom(event);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return true;
  });
  ipcMain.handle('desktop-library:window-close', event => {
    const win = mainWindowFrom(event);
    if (win) win.close();
  });
  ipcMain.handle('desktop-library:window-is-maximized', event => Boolean(mainWindowFrom(event)?.isMaximized()));
  ipcMain.handle('desktop-library:open-float-reader', (event, payload) => {
    if (!trustedRenderer(event) || importing || quitting) return { ok: false, error: '当前无法打开浮窗阅读' };
    return openFloatReaderWindow(payload);
  });
  ipcMain.handle('desktop-library:close-float-reader', event => {
    if (!floatWindowTrusted(event) && !trustedRenderer(event)) return false;
    closeFloatReaderWindow();
    return true;
  });
  ipcMain.handle('desktop-library:set-float-reader-pinned', (event, pinned) => {
    if (!floatWindowTrusted(event)) return false;
    applyFloatWindowPinned(floatReaderWindow, Boolean(pinned));
    return true;
  });
  ipcMain.handle('desktop-library:set-float-reader-appearance', (event, input) => {
    if (!floatWindowTrusted(event) || !floatReaderWindow || floatReaderWindow.isDestroyed()) return false;
    const prefs = sanitizeFloatPrefs(input);
    floatReaderWindow.setBackgroundColor(prefs.bg);
    floatReaderWindow.setOpacity(prefs.opacity);
    return true;
  });
  ipcMain.handle('desktop-library:menu-items', event => canUseAppMenu(event)
    ? fileCommands().map(item => item.type === 'separator' ? null : { id: item.id, label: item.label, disabled: item.enabled === false })
    : []);
  ipcMain.handle('desktop-library:run-menu-item', (event, id) => {
    if (importing || !canUseAppMenu(event) || typeof id !== 'string') return;
    const command = fileCommands().find(item => item.id === id);
    if (command && command.enabled !== false) command.click?.();
  });
  ipcMain.handle('desktop-library:open-site-login', event => {
    if (!trustedRenderer(event) || importing || quitting) return null;
    return openSiteLoginWindow();
  });
  ipcMain.handle('desktop-library:import-legacy', event => {
    if (trustedRenderer(event)) return importLegacyData();
  });
  ipcMain.handle('desktop-library:choose-watch-directory', async event => {
    if (!trustedRenderer(event) || importing || quitting) return '';
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择要监视的书籍文件夹',
      properties: ['openDirectory'],
    });
    return result.canceled ? '' : result.filePaths[0] || '';
  });
  ipcMain.handle('desktop-library:choose-booklist', async event => {
    if (!trustedRenderer(event) || importing || quitting) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '从文件导入书单', properties: ['openFile'],
      filters: [{ name: 'TXT / CSV 书单', extensions: ['txt', 'csv'] }],
    });
    if (result.canceled || !result.filePaths[0] || importing || quitting || !trustedRenderer(event)) return null;
    const handle = await open(result.filePaths[0], constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) throw new Error('请选择书单文件');
      if (metadata.size > maxBooklistBytes) throw new Error('书单不能超过 1 MB');
      const bytes = Buffer.allocUnsafe(maxBooklistBytes + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > maxBooklistBytes) throw new Error('书单不能超过 1 MB');
      return bytes.toString('utf8', 0, length);
    } finally { await handle.close(); }
  });
  ipcMain.handle('desktop-library:open-boox-transfer', async event => {
    if (!trustedRenderer(event) || importing || quitting) return false;
    const current = service;
    const url = await current.booxTransferPage();
    if (!url || service !== current || !trustedRenderer(event) || importing || quitting) return false;
    await shell.openExternal(url);
    return true;
  });
  const canUseCalibreNo = event => !demo && service && trustedRenderer(event) && !importing && !quitting;
  ipcMain.handle('desktop-library:choose-calibreno-inbox', async event => {
    if (!canUseCalibreNo(event)) return null;
    const defaultPath = await service.getCalibreNoHandoffDirectory().catch(() => null);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 CalibreNo 待整理文件夹',
      defaultPath: defaultPath || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0] || !canUseCalibreNo(event)) return null;
    const directory = await service.setCalibreNoHandoffDirectory(result.filePaths[0]);
    return { directory };
  });
  ipcMain.handle('desktop-library:open-calibreno-inbox', async (event, handoffId) => {
    if (!canUseCalibreNo(event)) return false;
    const current = service;
    const inbox = await current.getCalibreNoHandoffDirectory(handoffId);
    if (!inbox || service !== current || !canUseCalibreNo(event)) return false;
    if (await shell.openPath(inbox)) throw new Error('无法打开待整理文件夹。');
    return true;
  });
  ipcMain.handle('desktop-library:receive-with-calibreno', async event => {
    if (!canUseCalibreNo(event)) return false;
    const current = service;
    if (!await current.getCalibreNoHandoffDirectory() || service !== current || !canUseCalibreNo(event)) return false;
    try { await shell.openExternal('dalibre://inbox'); }
    catch { throw new Error('请在 CalibreNo 的「待整理」中选择该文件夹。'); }
    return true;
  });
  ipcMain.handle('desktop-library:open-calibreno-book', async (event, libraryId, bookId) => {
    if (!canUseCalibreNo(event) || typeof libraryId !== 'string'
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(libraryId)
        || !Number.isSafeInteger(bookId) || bookId < 1) return false;
    await shell.openExternal(`dalibre://book/${libraryId}/${bookId}`);
    return true;
  });
  ipcMain.handle(selectionChannel, async (event, requestedDirectory) => {
    if (!trustedRenderer(event) || importing || quitting) return null;
    const current = service;
    let defaultPath = current.directory;
    if (typeof requestedDirectory === 'string' && requestedDirectory.length <= 4096 &&
        (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(requestedDirectory))) {
      try { defaultPath = downloadDirectoryPath(requestedDirectory); } catch { /* Use the saved folder. */ }
    }
    const result = await dialog.showOpenDialog(mainWindow, { defaultPath, properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || service !== current || !trustedRenderer(event) || importing || quitting) return null;
    return result.filePaths[0] || null;
  });
  ipcMain.handle(revealChannel, async (event, jobId) => {
    if (!trustedRenderer(event) || importing || quitting || typeof jobId !== 'string' || !/^[\w-]{1,128}$/.test(jobId)) return false;
    const current = service;
    const file = await current.findCompletedFile(jobId);
    if (!file || !(await stat(file).catch(() => null))?.isFile()) return false;
    if (service !== current || !trustedRenderer(event) || importing || quitting) return false;
    shell.showItemInFolder(file);
    return true;
  });
  const libraryRequest = (event, id) => trustedRenderer(event) && !importing && !quitting
    && typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
  ipcMain.handle('desktop-library:open-library-file', async (event, id) => {
    if (!libraryRequest(event, id)) return false;
    const current = service;
    const entry = await current.resolveLibraryFile(id);
    if (service !== current || !libraryRequest(event, id)) return false;
    const extension = libraryFormats.get(entry?.format);
    if (!extension || ((entry.format === 'DEMO') !== demo)) return false;
    const file = entry.file.toLowerCase();
    if (!file.endsWith(extension) && !(entry.format === 'DJVU' && file.endsWith('.djv'))) return false;
    const error = await shell.openPath(entry.file);
    if (error) throw new Error('系统无法打开此文件，请先确认已安装适合该格式的阅读器。');
    await current.markLibraryOpened(id).catch(() => {});
    return true;
  });
  ipcMain.handle('desktop-library:reveal-library-file', async (event, id) => {
    if (!libraryRequest(event, id)) return false;
    const current = service;
    const entry = await current.resolveLibraryFile(id);
    if (!entry || service !== current || !libraryRequest(event, id)) return false;
    shell.showItemInFolder(entry.file);
    return true;
  });
  ipcMain.handle('desktop-library:relink-library-file', async (event, id) => {
    if (!libraryRequest(event, id)) return false;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择书籍移动后的文件',
      properties: ['openFile'],
      filters: [{
        name: demo ? '演示文件' : '电子书',
        extensions: demo ? ['txt'] : [...libraryFormats.values()].filter(value => value !== '.demo.txt').map(value => value.slice(1)).concat('djv'),
      }],
    });
    if (result.canceled || !result.filePaths[0] || !libraryRequest(event, id)) return false;
    return service.relinkLibraryFile(id, result.filePaths[0]);
  });
  const canSelectConversionFile = event => !demo && service && trustedRenderer(event) && !importing && !quitting;
  ipcMain.handle('desktop-library:import-books', async (event, kind, mode) => {
    if (!canSelectConversionFile(event) || !['files', 'folder'].includes(kind) || !['copy', 'link'].includes(mode)) return null;
    const current = service;
    const selection = await dialog.showOpenDialog(mainWindow, kind === 'folder' ? {
      title: '选择要导入的文件夹（包含子目录）', properties: ['openDirectory'],
    } : {
      title: '导入本地电子书', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'txt', 'fb2', 'mobi', 'azw3', 'djvu', 'djv'] }],
    });
    if (selection.canceled || !selection.filePaths.length || current !== service || !canSelectConversionFile(event)) return null;
    let last = 0;
    return current.importLibraryBooks(selection.filePaths, mode, update => {
      const now = Date.now();
      if (now - last < 150 || event.sender.isDestroyed() || current !== service) return;
      last = now;
      event.sender.send('desktop-library:import-progress', update);
    });
  });
  ipcMain.handle('desktop-library:cancel-import-books', event => {
    if (canSelectConversionFile(event)) service.cancelLibraryImport();
  });
  ipcMain.handle('desktop-library:trash-books', async (event, ids) => {
    if (!canSelectConversionFile(event) || !Array.isArray(ids) || !ids.length || ids.length > 50
        || !ids.every(id => libraryRequest(event, id)) || new Set(ids).size !== ids.length) return null;
    const current = service;
    const files = await Promise.all(ids.map(id => current.resolveLibraryFile(id)));
    const existing = files.map((file, index) => ({ id: ids[index], file })).filter(item => item.file);
    const missingIds = files.map((file, index) => file ? null : ids[index]).filter(Boolean);
    // 文件已不在原位置的书籍没有可移入回收站的文件，直接移出书库记录。
    if (!existing.length) {
      await current.removeLibraryBooks(ids);
      return { removed: ids, trashed: 0, missing: missingIds.length };
    }
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'warning', message: '同时将 ' + ids.length + ' 本书的磁盘文件移入回收站？',
      detail: (missingIds.length ? `其中 ${missingIds.length} 本的文件已不在原位置，只会移出书库记录。\n\n` : '')
        + '包含关联原文件时，原位置的文件也会移走。云端副本保留。\n\n' + existing.map(item => item.file.file).join('\n'),
      buttons: ['取消', '移入回收站'], defaultId: 0, cancelId: 0,
    });
    if (answer.response !== 1 || current !== service || !canSelectConversionFile(event)) return null;
    const removed = [];
    let trashed = 0;
    for (const item of existing) {
      if (current !== service || !canSelectConversionFile(event)) break;
      const book = await current.resolveLibraryFile(item.id);
      if (!book || ['file', 'mtime', 'ctime', 'bytes'].some(key => book[key] !== item.file[key])) continue;
      try { await shell.trashItem(book.file); removed.push(item.id); trashed++; }
      catch { /* Keep the library entry for files the OS could not move. */ }
    }
    removed.push(...missingIds);
    if (removed.length) await current.removeLibraryBooks(removed);
    return { removed, trashed, missing: missingIds.length };
  });
  ipcMain.handle('desktop-library:choose-conversion-file', async event => {
    if (!canSelectConversionFile(event)) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择要转换的本地文件',
      properties: ['openFile'],
      filters: [{ name: '可转换的书籍', extensions: ['txt', 'epub', 'pdf', 'fb2', 'mobi', 'azw3'] }],
    });
    if (result.canceled || !result.filePaths[0] || !canSelectConversionFile(event)) return null;
    return service.selectLocalConversionFile(result.filePaths[0]);
  });
  ipcMain.handle('desktop-library:choose-export-directory', async event => {
    if (!canSelectConversionFile(event)) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择导出目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0] || !canSelectConversionFile(event)) return null;
    return service.selectExportDirectory(result.filePaths[0]);
  });
  ipcMain.handle('desktop-library:open-export-directory', async (event, id) => {
    if (!libraryRequest(event, id) || demo) return false;
    const current = service;
    const directory = await current.resolveExportDirectory(id);
    if (!directory || service !== current || !libraryRequest(event, id)) return false;
    return await shell.openPath(directory) === '';
  });
}

async function openDownloads() {
  if (!service || importing || quitting) return;
  try {
    const error = await shell.openPath(service.directory);
    if (error) throw new Error(error);
  } catch (error) {
    dialog.showErrorBox('无法打开下载文件夹', error.message);
  }
}

async function importLegacyData() {
  if (!mainWindow || importing || quitting || demo || !service) return;
  importing = true;
  let result;
  try {
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: '选择旧版本的项目文件夹',
      properties: ['openDirectory'],
    });
    if (selection.canceled) return;
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      message: '导入旧版设置和任务记录？',
      detail: '请先退出旧版程序。当前任务将在导入时暂停，已保存的书籍保留原位置。导入后请在桌面版重新登录。',
      buttons: ['取消', '继续导入'],
      defaultId: 0,
      cancelId: 0,
    });
    if (confirmation.response !== 1) return;

    try { await service.close('desktop-migration'); }
    finally { service = undefined; }
    const options = {
      projectDirectory: selection.filePaths[0],
      dataDirectory: desktopDataDirectory(),
      defaultDownloadDirectory: defaultDownloadDirectory(),
    };
    try {
      result = await migrateLegacyData(options);
    } catch (error) {
      if (error.code !== 'MIGRATION_DESTINATION_NOT_EMPTY') throw error;
      const replacement = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        message: '桌面版已有设置或任务',
        detail: '替换前会备份现有记录。已下载的书籍仍保留在原文件夹。',
        buttons: ['保留现有数据', '备份并替换'],
        defaultId: 0,
        cancelId: 0,
      });
      if (replacement.response !== 1) return;
      result = await migrateLegacyData({ ...options, replaceExisting: true });
    }
  } catch (error) {
    dialog.showErrorBox('无法导入旧版数据', error.message);
  } finally {
    if (!service) {
      try {
        await startService();
        await mainWindow.loadURL(service.origin);
      } catch (error) {
        dialog.showErrorBox(`无法重新启动 ${displayName}`, error.message);
        importing = false;
        void quit('desktop-restart-failed');
      }
    }
    importing = false;
  }
  if (result && !quitting) {
    const details = [];
    if (result.unavailableHistory) details.push(`有 ${result.unavailableHistory} 条历史路径目前不可用。`);
    if (result.downloadDirectoryChanged) details.push('后续下载将使用桌面版默认文件夹。');
    if (result.recoveredFromBackup) details.push('部分任务记录来自旧版备份。');
    if (result.backupDirectory) details.push(`原桌面版记录的备份位于 ${result.backupDirectory}`);
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: result.status === 'already-imported' ? '这些旧版记录已经导入' : '已导入旧版记录',
      detail: details.join('\n'),
    });
  }
}

function menuCommand(name) {
  if (!mainWindow || mainWindow.isDestroyed() || importing || quitting) return;
  const contents = mainWindow.webContents;
  if (contents.isCrashed() || !isAppPage(parseUrl(contents.getURL()))) return;
  restoreWindow();
  contents.send('desktop-library:menu-command', name);
}

function fileCommands() {
  return [
    { id: 'booklist', label: '从文件导入书单…', click: () => menuCommand('booklist') },
    { id: 'convert', label: '转换本地电子书…', enabled: !demo, click: () => menuCommand('convert') },
    { id: 'folder', label: '打开下载文件夹', click: () => void openDownloads() },
    { type: 'separator' },
    ...(process.platform === 'darwin' ? [{ label: '关闭窗口', role: 'close' }] : [
      { id: 'settings', label: '设置…', click: () => menuCommand('settings') },
      { id: 'quit', label: '退出 ' + displayName, click: () => void quit('desktop-menu-quit') },
    ]),
  ];
}

function installMenu() {
  if (process.platform === 'win32') {
    Menu.setHighlightColors({ light: { background: '#edf2fe', foreground: '#3a5bc7' }, dark: { background: '#182449', foreground: '#9eb1ff' } });
  }
  const template = [
    { label: '文件', submenu: fileCommands() },
    { role: 'editMenu', label: '编辑' },
    { role: 'windowMenu', label: '窗口' },
  ];
  if (process.platform === 'darwin') template.unshift({ label: displayName, submenu: [
    { role: 'about', label: '关于 ' + displayName }, { type: 'separator' },
    { label: '设置…', accelerator: 'Command+,', click: () => menuCommand('settings') },
    { type: 'separator' }, { role: 'services', label: '服务' }, { type: 'separator' },
    { role: 'hide', label: '隐藏 ' + displayName }, { role: 'hideOthers', label: '隐藏其他应用' },
    { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: '退出 ' + displayName },
  ] });
  const menu = Menu.buildFromTemplate(template);
  const labels = new Map([
    ['undo', '撤销'],
    ['redo', '重做'],
    ['cut', '剪切'],
    ['copy', '复制'],
    ['paste', '粘贴'],
    ['pasteandmatchstyle', '粘贴并匹配样式'],
    ['delete', '删除'],
    ['selectall', '全选'],
    ['Substitutions', '替换'],
    ['showsubstitutions', '显示替换选项'],
    ['togglesmartquotes', '智能引号'],
    ['togglesmartdashes', '智能破折号'],
    ['toggletextreplacement', '文本替换'],
    ['Speech', '朗读'],
    ['startspeaking', '开始朗读'],
    ['stopspeaking', '停止朗读'],
    ['minimize', '最小化'],
    ['zoom', '缩放窗口'],
    ['close', '关闭窗口'],
    ['front', '全部置于前台'],
  ]);
  function translate(item) {
    const label = labels.get(item.role || item.label);
    if (label) item.label = label;
    item.submenu?.items.forEach(translate);
  }
  // Keep Electron's platform-specific roles, shortcuts and separators.
  for (const item of menu.items) {
    if (item.role === 'editmenu' || item.role === 'windowmenu') item.submenu.items.forEach(translate);
  }
  Menu.setApplicationMenu(menu);
}

async function openWindow(appId) {
  mainWindow = new BrowserWindow({
    title: displayName,
    width: 1200,
    height: 820,
    minWidth: 700,
    ...(windows && {
      // 我们自绘融入顶栏的窗口控制键，不再使用系统 titleBarOverlay 浮层
      frame: false,
      thickFrame: true,
    }),
    minHeight: 520,
    show: false,
    icon: windowIconPath,
    webPreferences: {
      preload: path.join(desktopDirectory, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'local-library-window',
    },
  });
  if (windows) mainWindow.removeMenu();
  if (windows) {
    const notifyMaximized = () => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('desktop-library:window-maximized', mainWindow.isMaximized());
    };
    mainWindow.on('maximize', notifyMaximized);
    mainWindow.on('unmaximize', notifyMaximized);
  }
  if (appId && appId !== installedWindowsAppId) {
    const projectArgument = app.isPackaged ? '' : ` "${app.getAppPath()}"`;
    mainWindow.setAppDetails({
      appId,
      appIconPath: app.isPackaged ? process.execPath : path.join(desktopDirectory, 'app-icon.ico'),
      relaunchCommand: `"${process.execPath}"${projectArgument}${demo ? ' --demo' : ''}`,
      relaunchDisplayName: displayName,
    });
  }
  setupWindowAccess(mainWindow);
  mainWindow.on('close', event => {
    if (allowQuit) return;
    event.preventDefault();
    void requestWindowClose();
  });
  const window = mainWindow;
  await window.loadURL(service.origin);
  let lastRecovery = -Infinity;
  let recovering = false;
  const canRecover = () => service && window === mainWindow && !window.isDestroyed() && !quitting && !importing;
  window.webContents.on('render-process-gone', async (_event, details) => {
    if (details.reason === 'clean-exit' || recovering || !canRecover()) return;
    recovering = true;
    try {
      const now = performance.now();
      if (now - lastRecovery >= 30_000) {
        lastRecovery = now;
        try { await window.loadURL(service.origin); return; } catch { if (!canRecover()) return; }
      }
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: '界面进程已退出',
        detail: '后台服务仍在运行。可以重新加载界面，继续查询下载和转换任务。',
        buttons: ['重新加载', '关闭提示'], defaultId: 0, cancelId: 1,
      });
      if (response === 0 && canRecover()) {
        lastRecovery = performance.now();
        await window.loadURL(service.origin);
      }
    } catch (error) {
      if (canRecover()) dialog.showErrorBox('无法恢复界面', error.message);
    } finally {
      recovering = false;
    }
  });
  restoreWindow();
}

if (!squirrelStartup || process.argv[1] === '--squirrel-install' || process.argv[1] === '--squirrel-updated') syncWindowsInstallIcon();
// On Squirrel events the startup helper quits after its shortcut command finishes.
if (!squirrelStartup && !prepareProfile()) app.quit();
else if (!squirrelStartup) {
  const appId = windows ? windowsAppId() : undefined;
  if (appId) app.setAppUserModelId(appId);
  app.on('activate', restoreWindow);
  app.on('second-instance', restoreWindow);
  // 后台服务模式没有主窗口；隐藏的站点引擎窗口关闭后不能让 Electron 按默认行为退出。
  if (serverOnly) app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    if (allowQuit) return;
    event.preventDefault();
    void quit('desktop-quit');
  });
  app.whenReady().then(async () => {
    if (!app.isPackaged) app.dock?.setIcon(appIconPath);
    app.setAboutPanelOptions({ applicationName: displayName, applicationVersion: app.getVersion(), iconPath: appIconPath });
    installDirectoryActions();
    installMenu();
    await startService();
    if (quitting) return;
    if (serverOnly) {
      if (service.reused) { console.log(`已有 BookNest 服务在运行：${service.origin}`); app.exit(0); return; }
      console.log(`BookNest 后台服务（Electron 引擎）已启动：${service.origin}`);
    } else await openWindow(appId);
  }).catch(error => {
    if (quitting) return;
    dialog.showErrorBox(`无法启动 ${displayName}`, error.message);
    void quit('desktop-start-failed');
  });
}
