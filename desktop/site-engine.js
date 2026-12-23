import { BrowserWindow, app, session as electronSession } from 'electron';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { buildSearchUrl, maskEmail, validateBookUrl } from '../src/utils.js';
import { demoBooks } from '../src/demo.js';
import { pageAccessProblem } from '../src/browser-config.js';
import { extractBookDetailsDom } from '../src/book-details.js';
import { readStableSearch, sameSearchPath, searchPageUrl, adjacentSearchPages } from '../src/search-page.js';
import { extractCategoriesDom } from '../src/search-categories.js';
import { extractRecommendationsDom } from '../src/recommendation-extract.js';
import {
  booklistBooksPath, booklistSearchPath, booklistSearchQuery, demoBooklistSearch, fetchBooklistBooksPage,
  fetchBooklistSearchPage, normalizeBooklistBooksPage, normalizeBooklistSearch, parseBooklistUrl,
} from '../src/booklist-search.js';
import { dailyQuotaFromText, downloadLimitFromText, downloadLimitOnPage, extractDownloadLimitNotice } from '../src/download-limit.js';
import { downloadCandidates } from '../src/download-link.js';
import { findExistingDownload } from '../src/existing-download.js';
import { bookFilename, reserveFilename } from '../src/download-name.js';
import { atDownloadStage } from '../src/download-errors.js';
import { runElectronTransfer as runElectronTransferFile } from '../src/electron-transfer.js';

// 桌面版内置站点引擎：全部通过 Electron 自带的 Chromium（隐藏 BrowserWindow）完成，
// 不再依赖系统 Chrome / Edge，也不会拉起第二个浏览器进程。
export const SITE_ENGINE_PARTITION = 'persist:booknest-site';
const SITE_ENGINE_ZOOM = 1;

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function chromiumUserAgent() {
  const platform = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '140.0.0.0'} Safari/537.36`;
}

function mapSameSite(value) {
  if (!value) return undefined;
  const key = String(value).toLowerCase();
  if (key === 'lax') return 'lax';
  if (key === 'strict') return 'strict';
  if (key === 'none' || key === 'no_restriction') return 'no_restriction';
  return undefined;
}

// 接受 Playwright 风格（expires）与 Electron 风格（expirationDate）的 Cookie，统一存成前者。
function normalizeStoredCookie(cookie) {
  if (!cookie || typeof cookie.name !== 'string' || !cookie.name) return null;
  const domain = typeof cookie.domain === 'string' ? cookie.domain : '';
  if (!domain) return null;
  const expires = cookie.session ? -1
    : Number.isFinite(cookie.expirationDate) ? Math.floor(cookie.expirationDate)
      : Number.isFinite(cookie.expires) ? Math.floor(cookie.expires) : -1;
  const normalized = {
    name: cookie.name,
    value: typeof cookie.value === 'string' ? cookie.value : '',
    domain,
    path: typeof cookie.path === 'string' && cookie.path ? cookie.path : '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    expires,
  };
  const sameSite = mapSameSite(cookie.sameSite);
  if (sameSite) normalized.sameSite = sameSite;
  return normalized;
}

// 转成 Electron session.cookies.set 所需的 details；用当前站点 URL 写入，避开 domain 字段的兼容问题。
function electronCookieDetails(cookie, site) {
  const host = new URL(site).hostname;
  const details = {
    url: `https://${host}${cookie.path || '/'}`,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (Number.isFinite(cookie.expires) && cookie.expires > 0) {
    details.expirationDate = cookie.expires > 1e12 ? Math.floor(cookie.expires / 1000) : cookie.expires;
  }
  if (cookie.sameSite) details.sameSite = cookie.sameSite;
  return details;
}

class SitePage {
  constructor(provider, win) {
    this.provider = provider;
    this.win = win;
    this.wc = win.webContents;
    this.closed = false;
    this.childIds = new Set();
    this.childWins = new Set();
    win.on('closed', () => {
      this.closed = true;
      provider.livePages.delete(this);
      for (const child of this.childWins) { try { if (!child.isDestroyed()) child.destroy(); } catch { /* ignore */ } }
      this.childWins.clear();
    });
    this.wc.on('did-create-window', child => {
      try {
        this.childIds.add(child.webContents.id);
        this.childWins.add(child);
        child.webContents.setUserAgent(provider.userAgent);
        child.on('closed', () => { this.childIds.delete(child.webContents?.id); this.childWins.delete(child); });
      } catch { /* 子窗口已关闭 */ }
    });
  }

  isClosed() { return this.closed || this.win.isDestroyed(); }

  url() {
    try { return this.wc.getURL() || ''; } catch { return ''; }
  }

  async title() {
    try { return await this.evaluate(() => document.title || ''); } catch { return ''; }
  }

  waitForTimeout(ms) { return sleep(ms); }

  async evaluate(fn, arg) {
    if (this.isClosed()) throw new Error('页面已关闭');
    let code;
    if (typeof fn === 'string') code = fn;
    else {
      const source = fn.toString();
      code = arg === undefined ? `(${source})()` : `(${source})(${JSON.stringify(arg)})`;
    }
    return this.wc.executeJavaScript(code, true);
  }

  async goto(target, { timeout = 45000 } = {}) {
    const wc = this.wc;
    return new Promise(resolve => {
      if (this.isClosed()) return resolve({ ok: false, status: 0, error: '页面已关闭', closed: true });
      let finished = false, status = 0, navigated = false;
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        wc.removeListener('did-navigate', onNav);
        wc.removeListener('did-fail-load', onFail);
        wc.removeListener('dom-ready', onReady);
      };
      const done = result => { if (finished) return; finished = true; cleanup(); resolve(result); };
      const onNav = (event, navUrl, code) => { status = Number(code) || 0; navigated = true; };
      const onReady = () => {
        if (!navigated) status = 200;
        done({ ok: status >= 200 && status < 400, status, url: wc.getURL() || target });
      };
      const onFail = (event, errorCode, errorDesc, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return; // -3 = 重定向/下载导致的导航中止
        done({ ok: false, status: status || 0, error: errorDesc || String(errorCode), code: errorCode, url: wc.getURL() || target });
      };
      timer = setTimeout(() => done({ ok: false, status, error: 'timeout', timeout: true, url: wc.getURL() || target }), timeout);
      wc.on('did-navigate', onNav);
      wc.on('did-fail-load', onFail);
      wc.once('dom-ready', onReady);
      Promise.resolve().then(() => wc.loadURL(target)).catch(error => {
        done({ ok: false, status: status || 0, error: error?.message || String(error), code: error?.code, url: wc.getURL() || target });
      });
    });
  }

  async waitForFunction(fn, arg, { timeout = 10000, polling = 200 } = {}) {
    const deadline = Date.now() + timeout;
    let lastError;
    for (;;) {
      if (this.isClosed()) throw new Error('页面已关闭');
      try { if (await this.evaluate(fn, arg)) return true; } catch (error) { lastError = error; }
      if (Date.now() >= deadline) break;
      await sleep(polling);
    }
    const error = new Error(`waitForFunction timeout after ${timeout}ms`);
    error.name = 'TimeoutError';
    if (lastError) error.cause = lastError;
    throw error;
  }

  async close() {
    if (this.isClosed()) return;
    try { this.win.destroy(); } catch { /* 已销毁 */ }
  }
}

export class ElectronSiteProvider {
  constructor({ getSettings, dataDir, demo = false, siteTrust, openLoginWindow } = {}) {
    this.getSettings = getSettings;
    this.dataDir = dataDir;
    this.demo = Boolean(demo);
    this.siteTrust = siteTrust;
    this.openLoginWindow = openLoginWindow;
    this.active = 0;
    this.launching = null;
    this.closing = null;
    this.closed = false;
    this.context = null;
    this.session = null;
    this.livePages = new Set();
    this.sessionProbePage = null;
    this.browserName = '内置 Chromium';
    this.sessionMessage = '使用 BookNest 内置浏览器内核（Electron Chromium），不依赖系统 Chrome / Edge。';
    this.importedCookies = [];
    this.cookiesApplied = false;
    this.pendingDownload = null;
    this.recommendCache = null;
    this.userAgent = chromiumUserAgent();
    this.booklistPageTimeoutMs = 30000;
  }

  importedCookieFile() { return path.join(this.dataDir, 'site-cookies.json'); }

  async loadImportedCookies() {
    try {
      const saved = JSON.parse(await readFile(this.importedCookieFile(), 'utf8'));
      this.importedCookies = Array.isArray(saved) ? saved.map(normalizeStoredCookie).filter(Boolean) : [];
    } catch { this.importedCookies = []; }
    return this.importedCookies.length;
  }

  async ensureSiteSession() {
    if (this.closed) throw new Error('内置浏览器已关闭');
    if (!this.session) {
      this.session = electronSession.fromPartition(SITE_ENGINE_PARTITION);
      this.session.setPermissionRequestHandler((webContents, permission, callback) => callback(false));
      try { this.session.setUserAgent(this.userAgent); } catch { /* 旧版本无此 API，逐窗口设置 */ }
      this.session.on('will-download', (event, item) => {
        if (!this.pendingDownload) { try { item.cancel(); } catch { /* ignore */ } }
      });
    }
    await this.applyImportedCookies();
    return this.session;
  }

  async applyImportedCookies() {
    if (this.cookiesApplied || !this.session || !this.importedCookies.length) return;
    const site = this.getSettings?.().site;
    if (!site) return;
    this.cookiesApplied = true;
    for (const cookie of this.importedCookies) {
      try { await this.session.cookies.set(electronCookieDetails(cookie, site)); } catch { /* 单条 Cookie 失败不影响其余 */ }
    }
  }

  // 接收来自应用内登录窗口（同分区）或网页模式的 Cookie：落盘并在会话中生效。
  async importSiteCookies(cookies) {
    if (!Array.isArray(cookies)) throw new Error('登录会话格式无效');
    const normalized = cookies.map(normalizeStoredCookie).filter(Boolean);
    if (!normalized.length) throw new Error('未读取到可用的登录会话');
    this.importedCookies = normalized;
    try {
      await mkdir(this.dataDir, { recursive: true });
      await writeFile(this.importedCookieFile(), JSON.stringify(normalized), { mode: 0o600 });
    } catch { /* 落盘失败不阻断本次会话 */ }
    await this.ensureSiteSession();
    this.cookiesApplied = false;
    await this.applyImportedCookies();
    return normalized.length;
  }

  originOf(url) {
    try { return new URL(url).origin; } catch { return ''; }
  }

  // 站点镜像域名轮换时，明确提示用户要改成的域名，而不是只报“跳转到其他站点”。
  movedSiteMessage(url) {
    const origin = this.originOf(url);
    return origin ? `站点已跳转到 ${origin}，请在「设置 → 账号与站点」把站点地址改为该域名并重新登录。` : '页面跳转到了其他站点，请检查站点地址。';
  }

  async partitionExists() {
    try {
      const base = app.getPath('sessionData') || app.getPath('userData');
      const dir = path.join(base, 'Partitions', SITE_ENGINE_PARTITION.replace(/^persist:/, ''));
      return Boolean((await stat(dir)).isDirectory());
    } catch { return false; }
  }

  async openPage() {
    if (this.closed) throw new Error('内置浏览器已关闭');
    const ses = await this.ensureSiteSession();
    const win = new BrowserWindow({
      width: 1280, height: 900, show: false, useContentSize: true,
      webPreferences: {
        session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false, spellcheck: false,
      },
    });
    win.webContents.setUserAgent(this.userAgent);
    win.webContents.setZoomFactor(SITE_ENGINE_ZOOM);
    win.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        show: false, width: 1024, height: 768,
        webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true },
      },
    }));
    const page = new SitePage(this, win);
    this.livePages.add(page);
    if (!this.context) this.context = { engine: 'electron', since: Date.now() };
    return page;
  }

  async settleSitePage(page, timeout = 12000) {
    const loadingTitle = /^(loading\b|just a moment|checking your browser|请稍候|正在验证)/i;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!page || page.isClosed()) return false;
      const title = await page.title().catch(() => '');
      if (title && !loadingTitle.test(title)) return true;
      await page.waitForTimeout(400);
    }
    return false;
  }

  async checkPage(page) {
    const snapshot = await page.evaluate(() => ({
      title: document.title || '',
      text: (document.body?.innerText || '').slice(0, 20000),
      url: location.href,
    }));
    const problem = pageAccessProblem(snapshot.title, snapshot.text, snapshot.url);
    if (problem) {
      const message = problem.message.replace(/Chrome \/ Edge/g, '内置登录窗口').replace(/专用浏览器|登录浏览器/g, '登录窗口');
      throw Object.assign(new Error(message), { code: problem.code, needsUser: true });
    }
  }

  async accountPageStatus(page, site) {
    const snapshot = await page.evaluate(() => ({
      title: document.title,
      text: (document.body?.innerText || '').slice(0, 20000),
      url: location.href,
      loginForm: Boolean(document.querySelector('form[action*="login"] input[type="password"], form[action*="signin"] input[type="password"]')),
      signOut: [...document.querySelectorAll('a[href], form[action]')].some(element => {
        try {
          const url = new URL(element.href || element.action, location.href);
          return url.origin === location.origin && /\/(?:logout|signout)(?:\/|$)/i.test(url.pathname);
        } catch { return false; }
      }),
    })).catch(() => null);
    if (!snapshot) return 'no-page';
    let current;
    try { current = new URL(snapshot.url); } catch { return 'no-page'; }
    if (current.origin !== site) return 'no-page';
    const problem = pageAccessProblem(snapshot.title, snapshot.text, snapshot.url);
    if (problem?.code === 'SITE_VERIFICATION_REQUIRED') return 'verification';
    if (problem?.code === 'SITE_ACCESS_DENIED') return 'denied';
    if (problem?.code === 'LOGIN_REQUIRED' || snapshot.loginForm || /\/(?:signin|auth)(?:\/|$)/i.test(current.pathname)) return 'login-required';
    return snapshot.signOut ? 'logged-in' : 'unconfirmed';
  }

  sessionStatus() { return { open: Boolean(this.context), browser: this.browserName, message: this.sessionMessage }; }

  async restoreSession(signal) {
    if (this.demo || signal?.aborted || this.context || this.launching) return;
    const site = this.getSettings().site;
    if (!site) return;
    if (!this.importedCookies.length && !(await this.partitionExists())) return;
    let page;
    this.launching = (async () => {
      const abort = () => { void page?.close(); };
      try {
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) return;
        page = await this.openPage();
        const response = await page.goto(site, { timeout: 15000 });
        if (signal?.aborted) return;
        if (this.originOf(page.url()) !== site) { this.sessionMessage = this.movedSiteMessage(page.url()); return 'moved'; }
        const settled = response.ok ? true : await this.settleSitePage(page);
        if (signal?.aborted) return;
        if (this.originOf(page.url()) !== site) { this.sessionMessage = this.movedSiteMessage(page.url()); return 'moved'; }
        const status = await this.accountPageStatus(page, site);
        if (signal?.aborted) return;
        if (!response.ok && !settled && !['login-required', 'verification', 'denied'].includes(status)) return;
        this.sessionProbePage = page;
        if (status === 'logged-in') this.sessionMessage = '已通过内置 Chromium 恢复登录会话。';
      } catch {
        if (!signal?.aborted) {
          this.sessionMessage = '暂时无法核验已保存的登录会话，可打开应用内登录窗口重新检查。';
          return 'unreachable';
        }
      } finally {
        signal?.removeEventListener('abort', abort);
        if (this.sessionProbePage !== page) await page?.close().catch(() => {});
      }
    })();
    try { await this.launching; } finally { this.launching = null; }
  }

  async diagnoseSession() {
    if (this.active || this.launching) return 'busy';
    if (!this.context) return 'not-open';
    const site = this.getSettings().site;
    const page = [this.sessionProbePage, ...this.livePages]
      .find(candidate => candidate && !candidate.isClosed() && this.originOf(candidate.url()) === site);
    if (!page) return 'no-page';
    return this.accountPageStatus(page, site);
  }

  async inspectSession() {
    if (!this.context) return { message: '尚未打开内置站点会话，请先点击登录按钮。' };
    const site = this.getSettings().site;
    const page = [this.sessionProbePage, ...this.livePages]
      .find(candidate => candidate && !candidate.isClosed() && this.originOf(candidate.url()) === site);
    if (!page) return { message: '内置浏览器中没有当前站点页面，请先点击登录按钮。' };
    try {
      await this.checkPage(page);
      const limit = await downloadLimitOnPage(page);
      if (limit) {
        this.sessionMessage = '网站当前下载额度已用完；检查页面不会改变队列状态。';
        return { ...this.sessionStatus(), downloadLimit: { code: limit.code, quota: limit.quota } };
      }
      this.sessionMessage = '当前页面未发现拒绝访问或验证提示；这不代表已确认登录，请在网站中核对账号状态。';
    } catch (error) {
      if (!error.needsUser) throw error;
      this.sessionMessage = error.message;
    }
    return { ...this.sessionStatus(), message: this.sessionMessage };
  }

  async login() {
    if (this.demo) return { message: '演示模式不需要登录' };
    if (typeof this.openLoginWindow === 'function') {
      const result = await this.openLoginWindow();
      return result?.message ? result : { message: '已打开应用内登录窗口，完成登录后回到应用即可。' };
    }
    const page = await this.openPage();
    page.win.show();
    page.win.loadURL(this.getSettings().site).catch(() => {});
    return { message: '已打开内置站点窗口，请完成登录后回到应用。' };
  }

  async finishSignIn(page, site, email) {
    const cookies = await this.session.cookies.get({ url: `${site}/` });
    await this.importSiteCookies(cookies);
    this.sessionProbePage = page;
    this.sessionMessage = '已通过本机保存的账号登录，搜索、额度与下载共用内置浏览器会话。';
    return { loggedIn: true, status: 'logged-in', message: `已登录 ${maskEmail(email)}` };
  }

  async signInWithSavedCredentials({ email, password } = {}) {
    if (this.demo) return { loggedIn: false, status: 'demo', message: '演示模式不需要登录' };
    const accountEmail = typeof email === 'string' ? email.trim() : '';
    const accountPassword = typeof password === 'string' ? password : '';
    if (!accountEmail || !accountPassword) throw new Error('请先在「账号与站点」保存 z站账号邮箱和密码');
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    this.active++;
    let page;
    try {
      page = await this.openPage();
      const open = async target => {
        const response = await page.goto(target, { timeout: 45000 });
        if (!response.ok) await this.settleSitePage(page);
      };
      await open(site);
      let status = await this.accountPageStatus(page, site).catch(() => 'unconfirmed');
      if (status !== 'logged-in') {
        let loginUrl = '';
        try {
          loginUrl = await page.evaluate(() => {
            const anchors = [...document.querySelectorAll('a[href]')];
            const hit = anchors.find(anchor => {
              try {
                const url = new URL(anchor.getAttribute('href'), location.href);
                return url.origin === location.origin && /^\/(?:login|signin|auth)(?:\/|$)/i.test(url.pathname);
              } catch { return false; }
            });
            return hit ? hit.href : '';
          });
        } catch { loginUrl = ''; }
        if (!loginUrl) loginUrl = new URL('/login', site).href;
        await open(loginUrl);
        const hasForm = await page.waitForFunction(() => Boolean(document.querySelector('input[type="password"]')), undefined, { timeout: 15000 }).then(() => true).catch(() => false);
        if (!hasForm) {
          status = await this.accountPageStatus(page, site).catch(() => 'unconfirmed');
          if (status === 'logged-in') return await this.finishSignIn(page, site, accountEmail);
          throw new Error('未找到站点登录表单，请确认站点地址或稍后重试');
        }
        await page.evaluate(({ email: accountEmail, password: accountPassword }) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          const visible = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]'));
          const fill = (input, value) => {
            if (!input) return;
            setter.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
          };
          const inputs = [...document.querySelectorAll('input')].filter(el => visible(el) && !el.disabled && !el.readOnly);
          const passwordInput = inputs.find(el => el.type === 'password');
          const emailInput = inputs.find(el => el !== passwordInput && ['email', 'text', ''].includes((el.type || '').toLowerCase())
            && /email|user|login|name|account|账号|邮箱|用户名/i.test([el.name, el.id, el.placeholder, el.autocomplete].filter(Boolean).join(' ')));
          fill(emailInput, accountEmail);
          fill(passwordInput, accountPassword);
        }, { email: accountEmail, password: accountPassword });
        const submitted = await page.evaluate(() => {
          const visible = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
          const form = document.querySelector('form:has(input[type="password"])')
            || [...document.querySelectorAll('form')].find(candidate => candidate.querySelector('input[type="password"]'));
          const buttons = form
            ? [...form.querySelectorAll('button[type="submit"], input[type="submit"], button')]
            : [...document.querySelectorAll('button[type="submit"], input[type="submit"], button')];
          const button = buttons.find(el => visible(el) && (/登录|登入|log\s*in|sign\s*in/i.test(el.textContent || el.value || '') || el.type === 'submit'));
          if (button) { button.click(); return true; }
          if (form) { form.submit?.(); return true; }
          return false;
        });
        if (!submitted) throw new Error('未找到登录提交按钮，请稍后重试');
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          await sleep(700);
          if (page.isClosed()) break;
          status = await this.accountPageStatus(page, site).catch(() => 'unconfirmed');
          if (['logged-in', 'verification', 'denied'].includes(status)) break;
        }
        if (status !== 'logged-in') {
          const notice = await page.evaluate(() => (document.body?.innerText || '').split('\n').map(line => line.trim())
            .find(line => /(incorrect|invalid|wrong|错误|不正确|失败|验证码|captcha|verify|验证)/i.test(line)) || '').catch(() => '');
          const reason = status === 'verification' ? '站点要求完成人机验证' : notice || '请检查账号密码或站点验证要求';
          throw new Error(`自动登录未完成：${reason}`);
        }
      }
      return await this.finishSignIn(page, site, accountEmail);
    } finally {
      this.active--;
      if (page && this.sessionProbePage !== page) await page.close().catch(() => {});
    }
  }

  async checkDownloadQuota({ signal } = {}) {
    if (this.demo) return { available: false, message: '演示模式不检查真实网站额度' };
    if (signal?.aborted) throw new Error('额度检查已停止');
    this.active++;
    let page;
    try {
      page = await this.openPage();
      if (signal?.aborted) throw new Error('额度检查已停止');
      const site = this.getSettings().site;
      const response = await page.goto(site, { timeout: 30000 });
      if (!response.ok && !(await this.settleSitePage(page))) return { available: false, message: '网站暂时无法访问，保持暂停' };
      if (this.originOf(page.url()) !== site) return { available: false, message: `${this.movedSiteMessage(page.url())}额度未确认，保持暂停` };
      await this.checkPage(page);
      if (/\/(?:login|signin|auth)(?:[/?#]|$)/i.test(page.url())) return { available: false, message: '需要重新登录，保持暂停' };
      const loginForm = await page.evaluate(() => Boolean(document.querySelector('form[action*="login"] input[type="password"], form[action*="signin"] input[type="password"]'))).catch(() => false);
      if (loginForm) return { available: false, message: '需要重新登录，保持暂停' };
      await page.waitForFunction(() => /(?:每日限额|每日下载(?:限额|次数)|daily(?:\s+downloads?)?\s+limit)/i.test(document.body?.textContent || ''), undefined, { timeout: 8000 }).catch(() => {});
      const text = await page.evaluate(extractDownloadLimitNotice);
      const quota = dailyQuotaFromText(text);
      if (signal?.aborted) throw new Error('额度检查已停止');
      if (downloadLimitFromText(text)) return { available: false, quota, message: '每日下载额度仍已用完，继续等待' };
      return { available: Boolean(quota) && quota.used < quota.limit, quota, message: quota ? '已读取每日下载额度' : '未读到明确的每日额度，保持暂停；请检查登录或验证状态' };
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async categories({ force = false } = {}) {
    if (this.demo) return { categories: [], updatedAt: '', demo: true };
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    const file = path.join(this.dataDir, 'search-categories.json');
    const maxAge = 24 * 60 * 60 * 1000;
    if (!force) {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        if (saved?.site === site && Array.isArray(saved.categories) && saved.categories.length && Date.now() - Date.parse(saved.updatedAt || 0) < maxAge) {
          return { categories: saved.categories, updatedAt: saved.updatedAt, cached: true };
        }
      } catch { /* 重新抓取 */ }
    }
    this.active++;
    let page;
    try {
      page = await this.openPage();
      const response = await page.goto(`${site}/categories`, { timeout: 45000 });
      if (!response.ok) await this.settleSitePage(page);
      if (this.originOf(page.url()) !== site) throw new Error(this.movedSiteMessage(page.url()));
      await page.waitForFunction(() => document.querySelectorAll('.subcategories-container').length > 0, undefined, { timeout: 12000 }).catch(() => {});
      const data = await page.evaluate(extractCategoriesDom);
      if (!data?.categories?.length) throw new Error('未能读取站点分类列表，请稍后重试');
      const updatedAt = new Date().toISOString();
      await writeFile(file, JSON.stringify({ site, updatedAt, categories: data.categories }), { mode: 0o600 }).catch(() => {});
      return { categories: data.categories, updatedAt };
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async recommendations({ force = false } = {}) {
    if (this.demo) return { books: [], exploreUrl: '', message: '演示模式暂无真实推荐', demo: true };
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    if (!force && this.recommendCache?.site === site && Date.now() - this.recommendCache.at < 5 * 60 * 1000) {
      return { ...this.recommendCache.data, cached: true };
    }
    this.active++;
    let page;
    try {
      page = await this.openPage();
      const response = await page.goto(`${site}/`, { timeout: 45000 });
      if (!response.ok) await this.settleSitePage(page);
      if (this.originOf(page.url()) !== site) throw new Error(this.movedSiteMessage(page.url()));
      await page.waitForFunction(() => document.querySelectorAll('z-masonry[source="recommend"] a[href*="/book/"]').length > 0, undefined, { timeout: 9000 }).catch(() => {});
      await page.evaluate(async () => {
        const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
        const height = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        for (let y = 0; y < height; y += step) {
          window.scrollTo(0, y);
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        window.scrollTo(0, 0);
      }).catch(() => {});
      await page.waitForTimeout(700);
      const data = await page.evaluate(extractRecommendationsDom);
      const books = data.books || [];
      const result = {
        books,
        exploreUrl: data.exploreUrl || `${site}/users/zrecommended`,
        message: books.length ? '' : '站点未返回推荐书籍，请确认已登录 z站账号后重试',
      };
      if (books.length) this.recommendCache = { site, at: Date.now(), data: result };
      return result;
    } catch (error) {
      if (this.recommendCache?.site === site) return { ...this.recommendCache.data, cached: true, warning: error.message };
      throw error;
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async search(query, filters, pageNumber = 1, { pageUrl, signal } = {}) {
    const base = this.getSettings().site;
    const initial = new URL(buildSearchUrl(base, query, filters, pageNumber));
    const requested = pageUrl === undefined ? initial : searchPageUrl(pageUrl, initial);
    if (!requested) throw new Error('搜索分页链接无效，请重新搜索。');
    const target = requested.href;
    signal?.throwIfAborted();
    if (this.demo) {
      const books = demoBooks(base).filter(b => (!query || `${b.title} ${b.author}`.toLowerCase().includes(query.toLowerCase()))
        && (!filters.format || b.format === filters.format) && (!filters.language || b.language === filters.language)
        && (!filters.yearFrom || +b.year >= +filters.yearFrom) && (!filters.yearTo || +b.year <= +filters.yearTo));
      return { books: pageNumber === 1 ? books : [], page: pageNumber, hasNext: false, source: 'demo' };
    }
    this.active++;
    let page;
    try {
      page = await this.openPage();
      signal?.throwIfAborted();
      const abort = () => { void page?.close(); };
      signal?.addEventListener('abort', abort, { once: true });
      const response = await page.goto(target, { timeout: 45000 });
      signal?.throwIfAborted();
      if (this.originOf(page.url()) !== initial.origin) throw new Error(this.movedSiteMessage(page.url()));
      await this.checkPage(page);
      if (!sameSearchPath(new URL(page.url()), initial)) throw new Error('搜索页面发生跳转，请重新搜索。');
      if (!response.ok) {
        const settled = await this.settleSitePage(page);
        if (signal?.aborted) signal.throwIfAborted();
        if (!settled) {
          const status = response.status || 0;
          const hint = status >= 500 ? '书源暂时无法服务，稍后重试。' : '请检查站点地址或登录状态。';
          throw new Error(`网站返回 HTTP ${status}。${hint}`);
        }
      }
      const result = await readStableSearch(page, signal);
      const landing = new URL(page.url());
      if (landing.origin === initial.origin && !sameSearchPath(landing, initial)) await this.checkPage(page);
      if (!sameSearchPath(landing, initial)) throw new Error('搜索页面发生跳转，请重新搜索。');
      signal?.throwIfAborted();
      const { books } = result;
      if (!books.length && !result.noResults) await this.checkPage(page);
      if (!books.length && !result.noResults) throw new Error('未能识别搜索结果。请检查网页是否加载完成、登录或验证后重试。');
      this.sessionMessage = '搜索成功，正在使用内置浏览器会话。';
      const pagination = adjacentSearchPages(result.pageLinks, landing, initial, pageNumber);
      const warning = books.length && result.incomplete ? '网页结果尚未完整载入，已显示可读取的书籍。' : '';
      return { books, page: pageNumber, ...pagination, source: 'website', incomplete: result.incomplete, warning };
    } catch (error) {
      if (signal?.aborted) throw error;
      throw error;
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async bookDetails(value, { signal } = {}) {
    const base = this.getSettings().site;
    const target = validateBookUrl(value, base);
    signal?.throwIfAborted();
    if (this.demo) {
      const book = demoBooks(base).find(item => item.id === target.pathname);
      return book ? { authors: [book.author] } : {};
    }
    this.active++;
    let page;
    try {
      page = await this.openPage();
      signal?.addEventListener('abort', () => { void page?.close(); }, { once: true });
      signal?.throwIfAborted();
      const response = await page.goto(target.href, { timeout: 20000 });
      if (this.originOf(page.url()) !== target.origin) throw new Error(this.movedSiteMessage(page.url()));
      await this.checkPage(page);
      const sameBook = () => {
        let current;
        try { current = new URL(page.url()); } catch { return false; }
        return current.origin === target.origin && /^\/book\//.test(current.pathname)
          && current.pathname.split('/')[2] === target.pathname.split('/')[2];
      };
      if (!sameBook()) throw new Error('书籍详情发生跳转。请回到搜索结果重试。');
      if (!response.ok) await this.settleSitePage(page, 6000);
      const details = await page.evaluate(extractBookDetailsDom);
      if (!sameBook()) throw new Error('书籍详情发生跳转。请回到搜索结果重试。');
      if (!response.ok && (response.status !== 503 || !Object.keys(details).length)) {
        throw new Error(`书籍详情返回 HTTP ${response.status}。请稍后重试。`);
      }
      return details;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error.needsUser) throw new Error('请检查网站登录或验证状态后重试。');
      throw error;
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  // 公开专栏（主题书单）：调用站点 /papi/booklist/get-page 接口按主题搜索他人推荐的书单。
  async searchBooklists(input = {}) {
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    const params = booklistSearchQuery(input);
    if (this.demo) return demoBooklistSearch(site, params);
    this.active++;
    let page;
    try {
      page = await this.openPage();
      const response = await page.goto(`${site}/booklists`, { timeout: 45000 });
      if (!response.ok) await this.settleSitePage(page, 10000);
      if (this.originOf(page.url()) !== site) throw new Error(this.movedSiteMessage(page.url()));
      const result = await page.evaluate(fetchBooklistSearchPage, { path: booklistSearchPath(params), timeoutMs: 30000 });
      if (result.status === 401 || result.status === 403) {
        throw Object.assign(new Error('搜索主题书单需要登录，请先在「设置 → 账号与站点」登录 z站账号。'), { needsUser: true });
      }
      if (result.status < 200 || result.status >= 300 || !result.payload) throw new Error(`主题书单搜索失败（HTTP ${result.status}）`);
      const data = normalizeBooklistSearch(result.payload, site, params.page);
      this.sessionMessage = '主题书单读取成功，正在使用内置浏览器会话。';
      return data;
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  // 读取书单全部书籍：先打开书单页确认可访问并读取标题/作者/简介，再用站点分页接口逐页拉取。
  async importBooklist(value, { signal, onProgress } = {}) {
    const target = parseBooklistUrl(value, this.getSettings().site);
    const url = target.url;
    if (signal?.aborted) throw new Error('已停止读取书单');
    if (this.demo) {
      const books = demoBooks(this.getSettings().site);
      const slug = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) || '').replace(/\.html?$/i, '');
      const title = slug || '演示网站书单';
      onProgress?.({ title, books, pages: 1 });
      return { title, author: '', description: '', books, pages: 1, sourceTotal: books.length };
    }
    const origin = new URL(url).origin, pathname = new URL(url).pathname;
    this.active++;
    let page;
    const stop = () => { void page?.close(); };
    try {
      page = await this.openPage();
      signal?.addEventListener('abort', stop, { once: true });
      const response = await page.goto(url, { timeout: 45000 });
      await this.checkPage(page);
      const checkLocation = () => {
        let current;
        try { current = new URL(page.url()); } catch { throw new Error('书单页面发生跳转，请确认书单可访问并已登录'); }
        if (current.origin !== origin) throw new Error(this.movedSiteMessage(page.url()));
        if (current.pathname !== pathname) throw new Error('书单页面发生跳转，请确认书单可访问并已登录');
      };
      checkLocation();
      const ready = await page.waitForFunction(() => Boolean(document.querySelector('.booklist-main .readlist-view, .booklist-main')), undefined, { timeout: 12000 }).then(() => true).catch(() => false);
      if (!ready) {
        if (!response.ok) throw new Error(`书单返回 HTTP ${response.status}，请检查网站连接${[401, 403].includes(response.status) ? '及访问权限' : '，稍后可重试读取'}`);
        throw new Error('未能识别书单页面，请检查书单链接');
      }
      if (!response.ok) await this.settleSitePage(page, 4000);
      const header = await page.evaluate(() => {
        const clean = value => (value || '').replace(/\s+/g, ' ').trim();
        return {
          title: clean(document.querySelector('.booklist-header__title-value')?.textContent || ''),
          author: clean(document.querySelector('.booklist-header z-account')?.textContent || ''),
          description: clean(document.querySelector('.booklist-header__description')?.textContent || '').slice(0, 500),
        };
      }).catch(() => ({}));
      let title = header.title || await page.evaluate(() => (document.title.split(/—|\|/)[0] || '').trim()).catch(() => '') || '网站书单';
      const listId = target.id, listHash = target.hash, site = this.getSettings().site;
      const pageBooks = new Map();
      let totalPages = null, sourceTotal = null, completed = 0, failed = null;
      const flatten = () => {
        const all = new Map();
        for (const pageNumber of [...pageBooks.keys()].sort((a, b) => a - b)) {
          for (const book of pageBooks.get(pageNumber) || []) if (!all.has(book.id)) all.set(book.id, book);
        }
        return [...all.values()];
      };
      const report = () => {
        const current = flatten();
        onProgress?.({
          title: title.trim() || '网站书单', books: current, pages: completed, totalPages,
          message: totalPages ? `已读取 ${current.length} 本（${completed} / ${totalPages} 页）…` : `已读取 ${current.length} 本…`,
        });
      };
      const fetchPage = async (pageNumber, attempt = 0) => {
        if (signal?.aborted) throw new Error('已停止读取书单');
        let result;
        try {
          result = await page.evaluate(fetchBooklistBooksPage, { path: booklistBooksPath({ id: listId, hash: listHash, page: pageNumber }), timeoutMs: this.booklistPageTimeoutMs || 30000 });
        } catch (error) {
          if (attempt < 2 && !signal?.aborted && !page.isClosed()) { await sleep(500 * (attempt + 1)); return fetchPage(pageNumber, attempt + 1); }
          throw error;
        }
        if (result.status === 401 || result.status === 403) {
          throw Object.assign(new Error('读取书单需要登录，请先在「设置 → 账号与站点」登录 z站账号。'), { needsUser: true });
        }
        const transient = result.status === 408 || result.status === 425 || result.status === 429 || (result.status >= 500 && result.status <= 599) || result.payload === null;
        if (transient && attempt < 2 && !signal?.aborted) {
          await sleep(500 * (attempt + 1));
          return fetchPage(pageNumber, attempt + 1);
        }
        if (result.status < 200 || result.status >= 300 || !result.payload) throw new Error(`读取书单分页失败（第 ${pageNumber} 页 HTTP ${result.status}）`);
        return normalizeBooklistBooksPage(result.payload, site, pageNumber);
      };
      const record = (parsed, pageNumber) => {
        if (parsed.pagination.totalItems !== null) sourceTotal = parsed.pagination.totalItems;
        if (parsed.pagination.totalPages) totalPages = Math.max(totalPages || 0, parsed.pagination.totalPages);
        pageBooks.set(parsed.pagination.current || pageNumber, parsed.books);
        completed = pageBooks.size;
        report();
        return parsed;
      };
      const first = await fetchPage(1);
      record(first, 1);
      if (!first.pagination.totalPages) {
        // 站点未给出总页数时退回顺序读取，按 next 指针前进。
        let next = first.pagination.next;
        while (next && next <= 500) {
          const parsed = record(await fetchPage(next), next);
          next = parsed.pagination.next;
        }
      } else {
        const total = first.pagination.totalPages;
        const cap = 250; // 250 页 × 20 本 = 5000 本上限
        const limit = Math.min(total, cap);
        let cursor = 2;
        const worker = async () => {
          for (;;) {
            if (failed) return;
            if (signal?.aborted) { failed = failed || new Error('已停止读取书单'); return; }
            const pageNumber = cursor++;
            if (pageNumber > limit) return;
            try { record(await fetchPage(pageNumber), pageNumber); }
            catch (error) { failed = failed || error; return; }
          }
        };
        const workers = Array.from({ length: Math.min(4, Math.max(1, limit - 1)) }, () => worker());
        await Promise.all(workers);
        if (failed) throw failed;
        if (total > cap) throw new Error('书单已读取 5000 本，达到单次上限；可下载已读取部分');
      }
      const books = flatten();
      if (books.length >= 5000) throw new Error('书单已读取 5000 本，达到单次上限；可下载已读取部分');
      const resolvedTitle = title.trim() || '网站书单';
      onProgress?.({ title: resolvedTitle, books, pages: completed, totalPages, message: `已读取 ${books.length} 本` });
      return { title: resolvedTitle, author: header.author || '', description: header.description || '', books, pages: completed, sourceTotal, totalPages };
    } catch (error) {
      if (signal?.aborted) throw new Error('已停止读取书单');
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async findDownloadAnchor(page, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const links = await page.evaluate(() => {
        const visible = el => Boolean(el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]'));
        return [...document.querySelectorAll('a[href]')].map((el, index) => ({
          index,
          href: el.getAttribute('href'),
          className: String(el.className || ''),
          label: (el.textContent || '').trim(),
          disabled: el.matches('[aria-disabled="true"], .disabled'),
          visible: visible(el),
        }));
      }).catch(() => []);
      const candidates = downloadCandidates(links.filter(link => link.visible), page.url());
      if (candidates.length) return candidates[0];
      if (Date.now() >= deadline) break;
      await sleep(250);
    }
    throw new Error('未找到可用的文件下载链接（已排除线上阅读按钮）。请检查登录状态、下载额度或该版本是否允许下载。');
  }

  runElectronTransfer({ page, session, book, directory, signal, onProgress, anchor }) {
    this.pendingDownload = { page };
    return runElectronTransferFile({
      page, session, book, directory, signal, onProgress, anchor,
      reserve: (dir, suggested) => reserveFilename(dir, bookFilename(book, suggested)),
      checkLimit: () => downloadLimitOnPage(page),
    }).finally(() => {
      if (this.pendingDownload?.page === page) this.pendingDownload = null;
    });
  }

  async download(book, directory, signal, onProgress, options = {}) {
    try {
      if (this.siteTrust && !this.demo) validateBookUrl(book.url, this.siteTrust.requireVerified(this.getSettings().site));
      await mkdir(directory, { recursive: true });
      if (signal?.aborted) throw new Error('已取消');
      if (!this.demo && !options.redownload) {
        const existing = await findExistingDownload(directory, book);
        if (existing) {
          onProgress({ state: 'completed', message: '文件已存在，已跳过下载', receivedBytes: existing.bytes, totalBytes: existing.bytes, percent: 100 });
          return existing;
        }
      }
      if (this.demo) {
        const filename = await reserveFilename(directory, bookFilename(book, '', { demo: true }));
        try {
          await writeFile(path.join(directory, filename), `演示下载占位文件（不是电子书）\n${book.title}\n${book.author}\n此文件仅用于验证下载队列和保存流程。\n`);
        } catch (error) {
          await unlink(path.join(directory, filename)).catch(() => {});
          throw error;
        }
        onProgress('演示文件已保存');
        return { filename, bytes: (await stat(path.join(directory, filename))).size };
      }
    } catch (error) { throw atDownloadStage(error, 'saving'); }

    let page;
    let stage = 'starting';
    this.active++;
    try {
      page = await this.openPage();
      if (signal?.aborted) throw new Error('已取消');
      const response = await page.goto(book.url, { timeout: 45000 });
      const initialLimit = await downloadLimitOnPage(page);
      if (initialLimit) throw initialLimit;
      if (!response.ok && response.status !== 503) throw new Error(`书籍详情返回 HTTP ${response.status}。请稍后重试。`);
      if (!response.ok) await this.settleSitePage(page);
      await this.checkPage(page);
      await page.waitForFunction(() => document.readyState === 'complete', undefined, { timeout: 10000 }).catch(() => {});
      let anchor;
      try {
        anchor = await this.findDownloadAnchor(page, 15000);
      } catch (error) {
        const limit = await downloadLimitOnPage(page).catch(() => null);
        if (limit) throw limit;
        throw error;
      }
      const session = await this.ensureSiteSession();
      const outcome = await this.runElectronTransfer({ page, session, book, directory, signal, onProgress, anchor });
      if (outcome?.error) throw outcome.error;
      if (signal?.aborted) throw new Error('已取消');
      stage = 'saving';
      const info = await stat(outcome.savedPath).catch(() => null);
      if (!info?.size) {
        await unlink(outcome.savedPath).catch(() => {});
        throw new Error('下载的文件为空');
      }
      onProgress({ state: 'completed', message: '文件已保存', receivedBytes: info.size, totalBytes: info.size, percent: 100 });
      return { filename: outcome.filename, bytes: info.size };
    } catch (error) {
      if (signal?.aborted) throw atDownloadStage(new Error('已取消'), stage);
      throw atDownloadStage(error, stage);
    } finally {
      await page?.close().catch(() => {});
      this.active--;
    }
  }

  async close({ shutdown = false } = {}) {
    if (shutdown) this.closed = true;
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.sessionProbePage = null;
      this.pendingDownload = null;
      const pages = [...this.livePages];
      for (const page of pages) { try { await page.close(); } catch { /* ignore */ } }
      this.livePages.clear();
      this.context = null;
      this.cookiesApplied = false;
    })().finally(() => { this.closing = null; });
    return this.closing;
  }
}
