import { extractBooksDom } from './book-extract.js';
import { extractBookDetailsDom } from './book-details.js';
import { adjacentSearchPages, readStableSearch, sameSearchPath, searchPageUrl } from './search-page.js';
import { chromium } from 'playwright-core';
import { mkdir, writeFile, stat, unlink, readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildSearchUrl, maskEmail, validateBookUrl } from './utils.js';
import { demoBooks } from './demo.js';
import { resolveBrowser, pageAccessProblem } from './browser-config.js';
import { findDownloadButton } from './download-link.js';
import { bookFilename, reserveFilename } from './download-name.js';
import { validateBooklistUrl } from './booklist.js';
import { booklistPageState, booklistResponseInfo, readBooklistResponse, booklistResponseDiagnostic, booklistDomDiagnostic, booklistApiCursor, fetchBooklistApiPage, booklistApiRecords } from './booklist-pagination.js';
import { watchDownload } from './download-watch.js';
import { downloadHttp, isDownloadNetworkError } from './http-download.js';
import { atDownloadStage } from './download-errors.js';
import { downloadWithBrowserStream } from './browser-stream-download.js';
import { waitForDownloadStart } from './download-start.js';
import { TaskLimiter } from './task-limiter.js';
import { downloadLimitOnPage, downloadLimitFromText, dailyQuotaFromText, extractDownloadLimitNotice } from './download-limit.js';
import { findExistingDownload } from './existing-download.js';
import { createSiteNavigation } from './site-navigation.js';
import { extractCategoriesDom } from './search-categories.js';
import { extractRecommendationsDom } from './recommendation-extract.js';
import { booklistSearchPath, booklistSearchQuery, demoBooklistSearch, fetchBooklistSearchPage, normalizeBooklistSearch } from './booklist-search.js';

// 站点镜像域名轮换时，明确提示用户要改成的域名，而不是只报“跳转到其他站点”。
function movedSiteMessage(url) {
  let origin = '';
  try { origin = new URL(url).origin; } catch { /* ignore */ }
  return origin ? `站点已跳转到 ${origin}，请在「设置 → 账号与站点」把站点地址改为该域名并重新登录。` : '页面跳转到了其他站点，请检查站点地址。';
}

async function settleBrowserCleanup(work, timeoutMs = 2000) {
  let timer;
  await Promise.race([
    work.catch(() => {}),
    new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  clearTimeout(timer);
}

async function closePage(page) {
  if (page && !page.isClosed()) await settleBrowserCleanup(page.close());
}

async function pageTargetId(context, page) {
  const session = await context.newCDPSession(page);
  try { return (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
  finally { await settleBrowserCleanup(session.detach()); }
}

function browserClosingError() {
  return new Error('浏览器正在关闭，请稍后重试');
}

async function navigateToBookDetail(page, navigate) {
  // Chromium aborts the navigation on HTTP 204 before goto or reload can return the response.
  let empty = false;
  const onResponse = response => {
    if (response.status() !== 204) return;
    const request = response.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) empty = true;
  };
  page.on('response', onResponse);
  let response;
  try { response = await navigate(); }
  catch (error) { if (!empty) throw error; }
  finally { page.off('response', onResponse); }
  if (empty || response?.status() === 204) {
    throw Object.assign(new Error('该版本详情页无内容，暂无法下载。请返回搜索结果选择其他版本。'), { httpStatus: 204 });
  }
  return response;
}

// Electron 会话 Cookie → Playwright addCookies 结构（用于应用内登录窗口的会话桥接）。
export function siteCookieForPlaywright(cookie) {
  if (!cookie || typeof cookie.name !== 'string' || !cookie.name) return null;
  const domain = typeof cookie.domain === 'string' ? cookie.domain : '';
  if (!domain) return null;
  const sameSiteMap = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' };
  const normalized = {
    name: cookie.name,
    value: typeof cookie.value === 'string' ? cookie.value : '',
    domain,
    path: typeof cookie.path === 'string' && cookie.path ? cookie.path : '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    expires: cookie.session ? -1 : (Number.isFinite(cookie.expirationDate) ? Math.floor(cookie.expirationDate) : (Number.isFinite(cookie.expires) ? Math.floor(cookie.expires) : -1)),
  };
  const sameSite = sameSiteMap[cookie.sameSite];
  if (sameSite) normalized.sameSite = sameSite;
  return normalized;
}

export class LibraryProvider {
  sessionProbePage = null;

  constructor({ getSettings, dataDir, demo, headless = false, siteTrust }) {
    Object.assign(this, { getSettings, dataDir, demo, headless, siteTrust });
    this.context = null;
    this.launching = null;
    this.active = 0;
    this.recoveryPage = null;
    this.browserName = '';
    this.sessionMessage = '';
    this.pageCreation = Promise.resolve();
    this.browserTransfers = new TaskLimiter(1);
    this.chromeTransfers = new TaskLimiter(() => Math.min(2, this.getSettings().downloadConcurrency || 1));
    this.booklistRetryDelays = [1500, 3000, 6000, 10000, 15000];
    this.visible = false;
    this.visibleBounds = null;
    this.importedCookies = [];
    this.recommendCache = null;
  }

  importedCookieFile() { return path.join(this.dataDir, 'site-cookies.json'); }

  // 读取此前从应用内登录窗口同步来的会话 Cookie（启动时调用）。
  async loadImportedCookies() {
    try {
      const saved = JSON.parse(await readFile(this.importedCookieFile(), 'utf8'));
      this.importedCookies = Array.isArray(saved)
        ? saved.filter(cookie => cookie && typeof cookie.name === 'string' && typeof cookie.value === 'string' && typeof cookie.domain === 'string')
        : [];
    } catch { this.importedCookies = []; }
    return this.importedCookies.length;
  }

  // 接收来自应用内登录窗口的 Cookie，落盘并在已打开的浏览器上下文中立即生效。
  async importSiteCookies(cookies) {
    if (!Array.isArray(cookies)) throw new Error('登录会话格式无效');
    const normalized = cookies.map(siteCookieForPlaywright).filter(Boolean);
    if (!normalized.length) throw new Error('未读取到可用的登录会话');
    this.importedCookies = normalized;
    try { await writeFile(this.importedCookieFile(), JSON.stringify(normalized), { mode: 0o600 }); } catch { /* 落盘失败不阻断本次会话 */ }
    if (this.context) {
      try { await this.context.addCookies(normalized); } catch { /* 无效 Cookie 忽略 */ }
    }
    return normalized.length;
  }

  // 挑战页（Cloudflare / DiamWall 等）可能以 503 返回并在脚本完成后自行刷新；
  // 等待回到正常文档，避免把挑战页误判为“无法访问”。
  async settleSitePage(page, timeout = 12000) {
    const loadingTitle = /^(loading\b|just a moment|checking your browser|请稍候|正在验证)/i;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!page || page.isClosed()) return false;
      const title = await page.title().catch(() => '');
      if (title && !loadingTitle.test(title)) {
        await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
        return true;
      }
      await page.waitForTimeout(400);
    }
    return false;
  }

  runBrowserTransfer(task, signal) { return this.browserTransfers.run(task, signal); }
  transferHttp(options) { return downloadHttp(options); }
  runChromeTransfer(task, signal) { return this.chromeTransfers.run(task, signal); }

  backgroundMode() { return !this.headless && (this.getSettings().browserMode || 'background') === 'background'; }

  async hideWindowWithSession(session, targetId) {
    const { windowId } = await session.send('Browser.getWindowForTarget', targetId ? { targetId } : {});
    const { bounds } = await session.send('Browser.getWindowBounds', { windowId });
    const onScreen = Number.isFinite(bounds.left) && Number.isFinite(bounds.top) && bounds.left > -10000 && bounds.top > -10000;
    if (onScreen && bounds.width > 0 && bounds.height > 0) this.visibleBounds = { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
    if (bounds.windowState !== 'normal') await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await session.send('Browser.setWindowBounds', { windowId, bounds: { left: -32000, top: -32000, width: 1280, height: 900 } });
    await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    this.visible = false;
  }

  async hideWindow(page) {
    if (this.headless || !page || page.isClosed()) return false;
    let session;
    try {
      session = await this.context.newCDPSession(page);
      await this.hideWindowWithSession(session);
      return true;
    } catch { return false; }
    finally { await session?.detach().catch(() => {}); }
  }

  async showWindow(page) {
    if (this.headless || !page || page.isClosed()) return false;
    let session;
    try {
      session = await this.context.newCDPSession(page);
      const { windowId } = await session.send('Browser.getWindowForTarget');
      await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await session.send('Browser.setWindowBounds', { windowId, bounds: this.visibleBounds || { left: 100, top: 80, width: 1280, height: 900 } });
      this.visible = true;
      return true;
    } catch { return false; }
    finally { await session?.detach().catch(() => {}); }
  }

  async operationPage(context, forceBackground = false) {
    if (this.closed || this.closing) throw browserClosingError();
    if (this.headless || (!forceBackground && !this.backgroundMode())) {
      const page = await context.newPage();
      try {
        await this.siteNavigation?.protect(page);
        if (!this.headless && !this.visible) await this.showWindow(page);
        return page;
      } catch (error) { await closePage(page); throw error; }
    }
    const create = this.pageCreation.then(async () => {
      if (this.closed || this.closing) throw browserClosingError();
      const anchor = context.pages().find(page => !page.isClosed()) || await context.newPage();
      let session, targetId, page, abandonTarget = false;
      try {
        session = await context.newCDPSession(anchor);
        const target = Promise.resolve().then(async () => {
          const { targetId: id } = await session.send('Target.createTarget', { url: 'about:blank', background: true });
          if (abandonTarget) await settleBrowserCleanup(session.send('Target.closeTarget', { targetId: id }));
          else targetId = id;
          return id;
        });
        const match = context.waitForEvent('page', {
          timeout: forceBackground ? 5000 : 30000,
          predicate: async candidate => {
            // Another download can produce its own popup before this tab is ready.
            const wanted = await target;
            return await pageTargetId(context, candidate).catch(() => null) === wanted;
          },
        });
        [page] = await Promise.all([match, target]);
        if (this.closed || this.closing) throw browserClosingError();
        await this.siteNavigation?.protect(page);
        if (!this.visible) {
          await this.hideWindowWithSession(session, targetId);
          this.sessionMessage = `${this.browserName} 正在后台运行；搜索、书单读取和下载不会主动弹出窗口。`;
        }
        return page;
      } catch (error) {
        abandonTarget = true;
        if (page) await closePage(page);
        else if (targetId) await settleBrowserCleanup(session.send('Target.closeTarget', { targetId }));
        throw error;
      } finally { if (session) await settleBrowserCleanup(session.detach()); }
    });
    this.pageCreation = create.catch(() => {});
    return create;
  }

  async browser(interactive = false, forceBackground = false) {
    this.siteTrust?.requireVerified(this.getSettings().site);
    if (this.closed || this.closing) throw browserClosingError();
    if (this.launching) await this.launching;
    if (this.closed || this.closing) throw browserClosingError();
    if (this.context && interactive && this.active && !this.visible) throw new Error('正在搜索或下载，请等待完成后打开登录浏览器');
    if (this.context) return this.context;
    this.launching = (async () => {
      const selected = await resolveBrowser(this.getSettings().browser || 'chrome');
      if (this.closed || this.closing) throw browserClosingError();
      const background = !this.headless && !interactive && (forceBackground || this.backgroundMode());
      this.context = await chromium.launchPersistentContext(path.join(this.dataDir, selected.profile), { executablePath: selected.executablePath, headless: this.headless, args: background ? ['--start-minimized', '--window-position=-32000,-32000', '--window-size=1280,900', '--no-first-run', '--no-default-browser-check'] : [], acceptDownloads: true, downloadsPath: path.join(this.dataDir, 'transfers'), viewport: { width: 1280, height: 900 }, locale: 'zh-CN', ...(this.siteTrust && { serviceWorkers: 'block' }), ...(forceBackground ? { timeout: 10000 } : {}) });
      this.browserName = selected.name;
      if (this.importedCookies.length) {
        try { await this.context.addCookies(this.importedCookies); } catch { /* 无效 Cookie 忽略 */ }
      }
      this.visible = !background && !this.headless;
      this.sessionMessage = background ? `${selected.name} 正在后台运行；搜索、书单读取和下载不会主动弹出窗口。` : '浏览器已打开；请在独立窗口中登录，搜索和下载将共用此会话。';
      const context = this.context;
      context.on('close', () => { if (this.context === context) { this.context = null; this.siteNavigation = null; this.loginPage = null; this.recoveryPage = null; this.sessionProbePage = null; this.sessionMessage = '浏览器已关闭，已保存的会话可在下次打开时使用。'; } });
      if (this.closed || this.closing) return context;
      if (this.siteTrust) {
        try {
          this.siteNavigation = await createSiteNavigation(context, url => {
            try { return new URL(url).origin === this.siteTrust.requireVerified(this.getSettings().site); }
            catch { return false; }
          });
        } catch (error) { await context.close().catch(() => {}); throw error; }
      }
      if (background) await this.hideWindow(context.pages()[0]);
      return context;
    })();
    try {
      const context = await this.launching;
      if (this.closed || this.closing || this.context !== context) throw browserClosingError();
      return context;
    } finally { this.launching = null; }
  }

  async login() {
    if (this.demo) return { message: '演示模式不需要登录' };
    const context = await this.browser(true);
    const site = this.getSettings().site;
    const existing = [this.recoveryPage, this.sessionProbePage, this.loginPage]
      .find(page => page && !page.isClosed() && new URL(page.url()).origin === site);
    const page = existing || context.pages().find(tab => tab.url() === 'about:blank') || await context.newPage();
    try {
      await this.siteNavigation?.protect(page);
      if (!existing) await page.goto(site, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (new URL(page.url()).origin !== site) throw new Error(movedSiteMessage(page.url()));
    } catch (error) {
      const blocked = this.siteNavigation?.wasBlocked(page);
      await closePage(page);
      if (blocked) throw new Error('已拦截登录页面跳转。请在「账号与站点」核对目标地址。');
      throw error;
    }
    this.loginPage = page;
    await this.showWindow(page);
    await page.bringToFront();
    this.visible = true;
    this.sessionMessage = `已显示 ${this.browserName}；请完成登录或网站验证。`;
    return { message: `已打开 ${this.browserName}。请在此独立窗口完成登录或验证，保持窗口打开，然后回到这里搜索。日常 Chrome 的登录状态不会自动共享。` };
  }

  async finishSiteSignIn(context, page, site, email) {
    const cookies = await context.cookies();
    const host = new URL(site).hostname;
    const scoped = cookies.filter(cookie => {
      const domain = String(cookie.domain || '').replace(/^\./, '');
      return domain === host || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`);
    });
    await this.importSiteCookies(scoped.length ? scoped : cookies);
    this.sessionProbePage = page;
    this.sessionMessage = '已通过本机保存的账号登录，搜索、额度与下载共用此会话。';
    return { loggedIn: true, status: 'logged-in', message: `已登录 ${maskEmail(email)}` };
  }

  // 用本机保存的账号在后台浏览器中完成登录，并把会话 Cookie 同步给后续搜索/下载/额度。
  // 供网页版与内置预览使用（无法打开 Electron 应用内登录窗口时）；桌面端仍走应用内登录窗口。
  async signInWithSavedCredentials({ email, password } = {}) {
    if (this.demo) return { loggedIn: false, status: 'demo', message: '演示模式不需要登录' };
    const accountEmail = typeof email === 'string' ? email.trim() : '';
    const accountPassword = typeof password === 'string' ? password : '';
    if (!accountEmail || !accountPassword) throw new Error('请先在「账号与站点」保存 z站账号邮箱和密码');
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    const context = await this.browser(false, true);
    this.active++;
    let page;
    let keep = false;
    try {
      page = await this.operationPage(context, true);
      const open = async target => {
        const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!response?.ok()) await this.settleSitePage(page);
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
        const passwordInput = page.locator('input[type="password"]:visible').first();
        const hasForm = await passwordInput.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        if (!hasForm) {
          status = await this.accountPageStatus(page, site).catch(() => 'unconfirmed');
          if (status === 'logged-in') { keep = true; return await this.finishSiteSignIn(context, page, site, accountEmail); }
          throw new Error('未找到站点登录表单，请确认站点地址或稍后重试');
        }
        const emailInput = page.locator('input[name="email"]:visible, input[type="email"]:visible, input[name="username"]:visible, input[name="login"]:visible, input[autocomplete="username"]:visible').first();
        const emailTarget = await emailInput.count() > 0
          ? emailInput
          : page.locator('input:not([type="hidden"]):not([type="password"]):not([type="checkbox"]):not([type="radio"]):visible').first();
        if (await emailTarget.count() > 0) await emailTarget.fill(accountEmail);
        await passwordInput.fill(accountPassword);
        const submits = [
          page.locator('form:has(input[type="password"]) button[type="submit"]:visible'),
          page.locator('form:has(input[type="password"]) input[type="submit"]:visible'),
          page.locator('button[type="submit"]:visible'),
          page.getByRole('button', { name: /^(登录|登入|log\s*in|sign\s*in)$/i }),
          page.locator('button:has-text("登录"):visible'),
        ];
        let submit = null;
        for (const candidate of submits) { if (await candidate.count() > 0) { submit = candidate.first(); break; } }
        if (!submit) throw new Error('未找到登录提交按钮，请稍后重试');
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null),
          submit.click({ timeout: 8000 }),
        ]);
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (page.isClosed()) break;
          status = await this.accountPageStatus(page, site).catch(() => 'unconfirmed');
          if (['logged-in', 'verification', 'denied'].includes(status)) break;
          await page.waitForTimeout(700);
        }
        if (status !== 'logged-in') {
          const notice = await page.locator('body').innerText().then(text => text.split('\n').map(line => line.trim())
            .find(line => /(incorrect|invalid|wrong|错误|不正确|失败|验证码|captcha|verify|验证)/i.test(line)) || '').catch(() => '');
          const reason = status === 'verification' ? '站点要求完成人机验证' : notice || '请检查账号密码或站点验证要求';
          throw new Error(`自动登录未完成：${reason}`);
        }
      }
      keep = true;
      return await this.finishSiteSignIn(context, page, site, accountEmail);
    } finally {
      this.active--;
      if (!keep) await closePage(page);
    }
  }

  async checkPage(page) {
    const body = (await page.locator('body').innerText()).slice(0, 20000);
    const problem = pageAccessProblem(await page.title(), body, page.url());
    if (problem) throw Object.assign(new Error(problem.message), { code: problem.code, needsUser: true });
  }

  sessionStatus() { return { open: !!this.context, browser: this.browserName, message: this.sessionMessage }; }

  async restoreSession(signal) {
    if (this.demo || signal?.aborted || this.context || this.launching) return;
    const { site, browser } = this.getSettings();
    let page;
    const abort = () => { void closePage(page); };
    try {
      const { profile } = await resolveBrowser(browser || 'chrome');
      const saved = await stat(path.join(this.dataDir, profile)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if ((!saved?.isDirectory() && !this.importedCookies.length) || signal?.aborted || this.context || this.launching) return;
      const context = await this.browser(false, true);
      if (signal?.aborted || context !== this.context || this.getSettings().site !== site) return;
      page = await this.operationPage(context, true);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) return;
      const response = await page.goto(site, { waitUntil: 'domcontentloaded', timeout: 12000 });
      if (signal?.aborted || context !== this.context || new URL(page.url()).origin !== site) return;
      const settled = !response?.ok() ? await this.settleSitePage(page) : true;
      if (signal?.aborted || context !== this.context || new URL(page.url()).origin !== site) return;
      const status = await this.accountPageStatus(page, site);
      if (signal?.aborted || context !== this.context) return;
      if (!response?.ok() && !settled && !['login-required', 'verification', 'denied'].includes(status)) return;
      this.sessionProbePage = page;
    } catch {
      if (!signal?.aborted) {
        this.sessionMessage = '暂时无法核验已保存的登录会话，可打开专用浏览器重新检查。';
        return 'unreachable';
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      if (this.sessionProbePage !== page) await closePage(page);
    }
  }

  async diagnoseSession() {
    if (this.active || this.launching) return 'busy';
    if (!this.context) return 'not-open';
    const site = this.getSettings().site;
    const pages = [this.recoveryPage, this.sessionProbePage, ...this.context.pages()];
    const page = pages.find(candidate => candidate && !candidate.isClosed() && new URL(candidate.url()).origin === site);
    if (!page) return 'no-page';
    return this.accountPageStatus(page, site);
  }

  async accountPageStatus(page, site) {
    const snapshot = await page.locator('body').evaluate((body) => ({
      title: document.title,
      text: (body.innerText || '').slice(0, 20000),
      url: document.URL,
      loginForm: Boolean(body.querySelector('form[action*="login"] input[type="password"], form[action*="signin"] input[type="password"]')),
      signOut: [...body.querySelectorAll('a[href], form[action]')].some(element => {
        try {
          const url = new URL(element.href || element.action, document.URL);
          return url.origin === location.origin && /\/(?:logout|signout)(?:\/|$)/i.test(url.pathname);
        } catch { return false; }
      }),
    }), null, { timeout: 2000 });
    const current = new URL(snapshot.url);
    if (current.origin !== site) return 'no-page';
    const problem = pageAccessProblem(snapshot.title, snapshot.text, snapshot.url);
    if (problem?.code === 'SITE_VERIFICATION_REQUIRED') return 'verification';
    if (problem?.code === 'SITE_ACCESS_DENIED') return 'denied';
    if (problem?.code === 'LOGIN_REQUIRED' || snapshot.loginForm || /\/(?:signin|auth)(?:\/|$)/i.test(current.pathname)) return 'login-required';
    return snapshot.signOut ? 'logged-in' : 'unconfirmed';
  }

  async inspectSession() {
    if (!this.context) return { message: '尚未打开登录浏览器，请先点击右上角的登录按钮。' };
    const page = this.recoveryPage && !this.recoveryPage.isClosed() ? this.recoveryPage : this.context.pages().find(p => p.url().startsWith(this.getSettings().site));
    if (!page) return { message: '浏览器中没有当前站点页面，请先打开登录浏览器。' };
    try {
      await this.checkPage(page);
      const limit = await downloadLimitOnPage(page);
      if (limit) { this.sessionMessage = '网站当前下载额度已用完；检查页面不会改变队列状态。'; return { ...this.sessionStatus(), downloadLimit: { code: limit.code, quota: limit.quota } }; }
      this.sessionMessage = '当前页面未发现拒绝访问或验证提示；这不代表已确认登录，请在网站中核对账号状态。';
    }
    catch (error) { if (!error.needsUser) throw error; this.sessionMessage = error.message; }
    return { ...this.sessionStatus(), message: this.sessionMessage };
  }

  async checkDownloadQuota({ signal } = {}) {
    if (this.demo) return { available: false, message: '演示模式不检查真实网站额度' };
    if (signal?.aborted) throw new Error('额度检查已停止');
    const context = await this.browser();
    this.active++;
    let page;
    const abort = () => { void closePage(page); };
    try {
      page = await this.operationPage(context);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) throw new Error('额度检查已停止');
      await page.setExtraHTTPHeaders({ 'Cache-Control': 'no-cache' });
      const response = await page.goto(this.getSettings().site, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (!response?.ok() && !(await this.settleSitePage(page))) return { available: false, message: '网站暂时无法访问，保持暂停' };
      if (new URL(page.url()).origin !== new URL(this.getSettings().site).origin) return { available: false, message: `${movedSiteMessage(page.url())}额度未确认，保持暂停` };
      await this.checkPage(page);
      if (/\/(?:login|signin|auth)(?:[/?#]|$)/i.test(page.url())) return { available: false, message: '需要重新登录，保持暂停' };
      if (await page.locator('form[action*="login"] input[type="password"], form[action*="signin"] input[type="password"]').count()) return { available: false, message: '需要重新登录，保持暂停' };
      await page.waitForFunction(() => /(?:每日限额|每日下载(?:限额|次数)|daily(?:\s+downloads?)?\s+limit)/i.test(document.body?.textContent || ''), undefined, { timeout: 8000 }).catch(() => {});
      const text = await page.evaluate(extractDownloadLimitNotice);
      const quota = dailyQuotaFromText(text);
      if (signal?.aborted) throw new Error('额度检查已停止');
      if (downloadLimitFromText(text)) return { available: false, quota, message: '每日下载额度仍已用完，继续等待' };
      return { available: !!quota && quota.used < quota.limit, quota, message: quota ? '已读取每日下载额度' : '未读到明确的每日额度，保持暂停；请检查登录或验证状态' };
    } finally { signal?.removeEventListener('abort', abort); await closePage(page); this.active--; }
  }

  async holdForUser(page, error) {
    if (!error.needsUser || !page || page.isClosed()) return false;
    if (this.recoveryPage && this.recoveryPage !== page && !this.recoveryPage.isClosed()) return false;
    this.recoveryPage = page;
    if (this.backgroundMode()) {
      this.sessionMessage = this.visible ? error.message : `${error.message} 浏览器仍保持在后台，请点击“打开登录浏览器”处理。`;
    } else {
      this.sessionMessage = error.message;
      await page.bringToFront().catch(() => {});
    }
    return true;
  }

  // 站点“种类（分类）”列表（/categories）：39 个一级分类 + 802 个子分类，按天缓存在数据目录。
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
      } catch { /* 没有缓存或缓存损坏时重新抓取 */ }
    }
    this.active++;
    let page;
    try {
      const context = await this.browser();
      page = await this.operationPage(context);
      const response = await page.goto(`${site}/categories`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!response?.ok()) await this.settleSitePage(page);
      await page.waitForFunction(() => document.querySelectorAll('.subcategories-container').length > 0, null, { timeout: 12000 }).catch(() => {});
      const data = await page.evaluate(extractCategoriesDom);
      if (!data?.categories?.length) throw new Error('未能读取站点分类列表，请稍后重试');
      const updatedAt = new Date().toISOString();
      await writeFile(file, JSON.stringify({ site, updatedAt, categories: data.categories }), { mode: 0o600 }).catch(() => {});
      return { categories: data.categories, updatedAt };
    } finally {
      await closePage(page);
      this.active--;
    }
  }

  // 站点首页“为您推荐”（z-masonry source=recommend）：与截图同源的账号个性化推荐 + Z-Recommend! 链接。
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
      const context = await this.browser();
      page = await this.operationPage(context);
      const response = await page.goto(`${site}/`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!response?.ok()) await this.settleSitePage(page);
      await page.waitForFunction(() => document.querySelectorAll('z-masonry[source="recommend"] a[href*="/book/"]').length > 0, null, { timeout: 9000 }).catch(() => {});
      // 逐屏滚动触发封面懒加载，再回到顶部。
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
      this.recommendCache = { site, at: Date.now(), data: result };
      return result;
    } catch (error) {
      if (this.recommendCache?.site === site) return { ...this.recommendCache.data, cached: true, warning: error.message };
      throw error;
    } finally {
      await closePage(page);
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
      const books = demoBooks(base).filter(b => (!query || `${b.title} ${b.author}`.toLowerCase().includes(query.toLowerCase())) && (!filters.format || b.format === filters.format) && (!filters.language || b.language === filters.language) && (!filters.yearFrom || +b.year >= +filters.yearFrom) && (!filters.yearTo || +b.year <= +filters.yearTo));
      return { books: pageNumber === 1 ? books : [], page: pageNumber, hasNext: false, source: 'demo' };
    }
    this.active++;
    let page, retained = false;
    const abort = () => { void closePage(page); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const context = await this.browser();
      signal?.throwIfAborted();
      let response;
      if (this.recoveryPage && !this.recoveryPage.isClosed() && this.recoveryPage.url() === target) {
        page = this.recoveryPage; this.recoveryPage = null;
      } else {
        page = await this.operationPage(context);
        signal?.throwIfAborted();
        response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
      }
      if (new URL(page.url()).origin !== initial.origin) throw new Error(movedSiteMessage(page.url()));
      await this.checkPage(page);
      if (!sameSearchPath(new URL(page.url()), initial)) throw new Error('搜索页面发生跳转，请重新搜索。');
      if (response && !response.ok()) {
        // 首次访问可能会遇到 Cloudflare 503 “Loading…” 挑战页，脚本完成后自行刷新；等它稳定再判断。
        if (!(await this.settleSitePage(page))) {
          const status = response.status();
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
      this.sessionMessage = '搜索成功，正在使用当前浏览器会话。';
      const pagination = adjacentSearchPages(result.pageLinks, landing, initial, pageNumber);
      const warning = books.length && result.incomplete ? '网页结果尚未完整载入，已显示可读取的书籍。' : '';
      return { books, page: pageNumber, ...pagination, source: 'website', incomplete: result.incomplete, warning };
    } catch (error) {
      signal?.throwIfAborted();
      retained = await this.holdForUser(page, error);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted && this.recoveryPage === page) this.recoveryPage = null;
      if (!retained || signal?.aborted) await closePage(page);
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
    const abort = () => { void closePage(page); };
    const sameBook = () => {
      const current = new URL(page.url());
      return current.origin === target.origin && /^\/book\//.test(current.pathname)
        && current.pathname.split('/')[2] === target.pathname.split('/')[2];
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const context = await this.browser(false, true);
      signal?.throwIfAborted();
      page = await this.operationPage(context, true);
      signal?.throwIfAborted();
      page.on('download', download => { void download.cancel().catch(() => {}); });
      const response = await navigateToBookDetail(page, () => page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15000 }));
      if (new URL(page.url()).origin !== target.origin) throw new Error(movedSiteMessage(page.url()));
      await this.checkPage(page);
      if (!sameBook()) throw new Error('书籍详情发生跳转。请回到搜索结果重试。');
      const details = await page.evaluate(extractBookDetailsDom);
      if (!sameBook()) throw new Error('书籍详情发生跳转。请回到搜索结果重试。');
      if (response && !response.ok() && (response.status() !== 503 || !Object.keys(details).length)) {
        throw new Error(`书籍详情返回 HTTP ${response.status()}。请稍后重试。`);
      }
      return details;
    } catch (error) {
      signal?.throwIfAborted();
      if (error.httpStatus === 204) return {};
      if (error.needsUser) throw new Error('请打开登录浏览器，检查网站登录或验证状态后重试。');
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      await closePage(page);
      this.active--;
    }
  }

  // 公开专栏（主题书单）：按主题搜索他人推荐的书单列表。
  async searchBooklists(input = {}) {
    const site = this.getSettings().site;
    if (!site) throw new Error('请先在「账号与站点」填写并保存站点地址');
    const params = booklistSearchQuery(input);
    if (this.demo) return demoBooklistSearch(site, params);
    this.active++;
    let page;
    try {
      const context = await this.browser();
      page = await this.operationPage(context);
      const response = await page.goto(`${site}/booklists`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!response?.ok()) await this.settleSitePage(page);
      if (new URL(page.url()).origin !== new URL(site).origin) throw new Error(movedSiteMessage(page.url()));
      const result = await page.evaluate(fetchBooklistSearchPage, { path: booklistSearchPath(params), timeoutMs: 30000 });
      if (result.status === 401 || result.status === 403) {
        throw Object.assign(new Error('搜索主题书单需要登录，请先在「设置 → 账号与站点」登录 z站账号。'), { needsUser: true });
      }
      if (result.status < 200 || result.status >= 300 || !result.payload) throw new Error(`主题书单搜索失败（HTTP ${result.status}）`);
      return normalizeBooklistSearch(result.payload, site, params.page);
    } finally {
      await closePage(page);
      this.active--;
    }
  }

  async importBooklist(value, { signal, onProgress }) {
    const url = validateBooklistUrl(value, this.getSettings().site);
    if (signal.aborted) throw new Error('已停止读取书单');
    if (this.demo) {
      const books = demoBooks(this.getSettings().site);
      const slug = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) || '').replace(/\.html?$/i, '');
      const title = slug || '演示网站书单';
      onProgress?.({ title, books, pages: 1 }); return { title, books, pages: 1, sourceTotal: books.length };
    }
    const context = await this.browser(); this.active++;
    let page, retained = false;
    const stop = () => { void closePage(page); };
    signal.addEventListener('abort', stop, { once: true });
    const target = new URL(url);
    const checkBooklistLocation = () => {
      const current = new URL(page.url());
      if (current.origin !== target.origin) throw new Error(movedSiteMessage(page.url()));
      if (current.pathname !== target.pathname) throw new Error('书单页面发生跳转，请确认书单可访问并已登录');
    };
    const all = new Map(); let title = '网站书单', pages = 0, pageDepth = 1, apiCursor = null, finishedAfterDom = false, sourceTotal = null;
    const complete = () => ({ title: title.trim(), books: [...all.values()], pages, sourceTotal,
      warning: sourceTotal !== null && sourceTotal !== all.size ? `网站标示 ${sourceTotal} 条，实际返回 ${all.size} 本。已读取至分页末尾；数量差异来自网站返回结果，不能保证未返回的条目可访问。` : '' });
    const recoveryAttempts = new Map();
    try {
      if (signal.aborted) throw new Error('已停止读取书单');
      page = await this.operationPage(context);
      if (signal.aborted) throw new Error('已停止读取书单');
      let response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await this.checkPage(page);
      checkBooklistLocation();
      const booklistRoot = page.locator('.booklist-main .readlist-view').first();
      if (response && !response.ok()) {
        // The site sometimes returns 503 while still rendering a complete, usable booklist page.
        const usable = await booklistRoot.waitFor({ state: 'attached', timeout: 3000 }).then(() => true).catch(() => false);
        if (!usable) throw new Error(`书单返回 HTTP ${response.status()}，请检查网站连接${[401, 403].includes(response.status()) ? '及访问权限' : '，稍后可重试读取'}`);
      }
      await booklistRoot.waitFor({ state: 'attached', timeout: 12000 });
      await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
      title = await page.locator('.booklist-header__title-value').first().textContent().catch(() => null) || (await page.title()).split(/—|\|/)[0].trim();
      const listId = target.pathname.split('/')[2];
      booklistLoop: for (let round = 0; round < 1500; round++) {
        if (signal.aborted) throw new Error('已停止读取书单');
        await this.checkPage(page);
        const result = await page.evaluate(extractBooksDom, { booklist: true });
        for (const book of result.books) {
          const bookUrl = new URL(book.url);
          if (bookUrl.origin !== target.origin || !/^\/book\//.test(bookUrl.pathname)) continue;
          book.id = bookUrl.pathname; all.set(book.id, book);
        }
        pages = Math.max(pages, pageDepth);
        onProgress({ title: title.trim(), books: [...all.values()], pages });
        if (all.size >= 5000) throw new Error('书单已读取 5000 本，达到单次上限；可下载已读取部分');
        if (finishedAfterDom) return complete();
        const more = page.locator('.booklist-main .page-load-more').first();
        if (!apiCursor) {
          if (!await more.count()) return complete();
          if (!await more.isVisible()) await more.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
          if (!await more.isVisible()) return complete();
        }
        const before = (await page.evaluate(booklistPageState)).count;
        let loaded, loadError;
        try {
          if (apiCursor) {
            const raw = await page.evaluate(fetchBooklistApiPage, { ...apiCursor, timeoutMs: this.booklistPageTimeoutMs || 30000 });
            loaded = { ok: () => raw.status >= 200 && raw.status < 300, status: () => raw.status, text: async () => raw.text, url: () => apiCursor.url };
          } else {
            const pending = page.waitForResponse(r => new URL(r.url()).pathname.startsWith(`/papi/booklist/${listId}/get-books/`), { timeout: 25000 });
            [loaded] = await Promise.all([pending, more.click({ timeout: 10000 })]);
          }
          if (loaded.ok()) {
            const responseText = await readBooklistResponse(loaded, this.booklistPageTimeoutMs || 30000);
            const info = booklistResponseInfo(responseText);
            if (process.env.BOOKLIST_DIAGNOSTICS === '1') console.log('BOOKLIST_RESPONSE', JSON.stringify({ before, books: all.size, info, shape: booklistResponseDiagnostic(responseText) }));
            if (info.error) throw new Error(`分页接口返回错误：${info.error}，已保留读取结果`);
            if (info.pagination?.totalItems !== null && info.pagination?.totalItems !== undefined) sourceTotal = info.pagination.totalItems;
            if (apiCursor && info.pagination?.current !== apiCursor.page) throw new Error('分页接口未推进到指定页，已保留读取结果');
            if (info.emptyEnd) { pages = Math.max(pages, info.pagination?.current || pages); return complete(); }
            if (apiCursor || info.emptyPage) {
              if (!info.pagination || (!info.pagination.lastPage && !info.pagination.nextPage)) throw new Error('后续分页缺少有效的页码信息，已保留读取结果');
              const records = booklistApiRecords(responseText, url);
              const htmlBooks = records.html ? (await page.evaluate(extractBooksDom, { html: records.html })).books : [];
              const returnedBooks = [...records.books, ...htmlBooks];
              if (returnedBooks.length !== records.expected) throw new Error('后续分页的部分书籍无法识别，已保留读取结果');
              for (const book of returnedBooks) {
                const bookUrl = new URL(book.url);
                if (bookUrl.origin !== target.origin || !/^\/book\//.test(bookUrl.pathname)) throw new Error('后续分页返回了无效书籍链接，已保留读取结果');
                book.id = bookUrl.pathname; all.set(book.id, book);
              }
              if (all.size >= 5000) throw new Error('书单已读取 5000 本，达到单次上限；可下载已读取部分');
              pages = Math.max(pages, info.pagination.current); pageDepth = info.pagination.current;
              if (info.pagination.lastPage) return complete();
              const request = apiCursor || { method: loaded.request().method(), body: loaded.request().postData(), headers: await loaded.request().allHeaders() };
              apiCursor = booklistApiCursor(loaded.url(), request, info.pagination.current, info.pagination.nextPage);
              await page.waitForTimeout(this.headless ? 0 : 600);
              continue booklistLoop;
            }
            try {
              await page.waitForFunction(booklistPageState, { before, requireGrowth: info.requireGrowth }, { timeout: this.booklistPageTimeoutMs || 30000 });
            } catch (error) {
              if (error.name !== 'TimeoutError') throw error;
              if (process.env.BOOKLIST_DIAGNOSTICS === '1') console.log('BOOKLIST_DOM_TIMEOUT', JSON.stringify(await page.evaluate(booklistDomDiagnostic).catch(() => null)));
              throw Object.assign(new Error('分页响应已收到，但书籍内容未正常更新，已保留读取结果'), { code: 'BOOKLIST_PAGE_TIMEOUT' });
            }
            finishedAfterDom = Boolean(info.pagination?.lastPage);
          }
        } catch (error) { loadError = error; }
        if (loadError || !loaded?.ok()) {
          const status = loaded?.status();
          const transient = (status >= 300 && status <= 399)
            || [408, 425, 429].includes(status)
            || (status >= 500 && status <= 599)
            || loadError?.code === 'BOOKLIST_PAGE_TIMEOUT'
            || /Timeout/i.test(loadError?.name || loadError?.message || '');
          const checkpoint = `${all.size}:${pageDepth}`;
          const attempt = recoveryAttempts.get(checkpoint) || 0;
          if (!transient || attempt >= this.booklistRetryDelays.length) {
            if (loadError) throw loadError;
            if (status) throw new Error(`加载后续书籍失败（HTTP ${status}），已保留读取结果`);
            throw loadError || new Error('加载后续书籍失败，已保留读取结果');
          }
          recoveryAttempts.set(checkpoint, attempt + 1);
          const delay = this.booklistRetryDelays[attempt];
          const reason = loadError?.code === 'BOOKLIST_PAGE_TIMEOUT' ? '分页页面更新超时' : status ? `HTTP ${status}` : '分页请求超时';
          onProgress({
            title: title.trim(),
            books: [...all.values()],
            pages,
            message: `网站暂时出现${reason}，${Math.ceil(delay / 1000)} 秒后重新载入并续读（${attempt + 1}/${this.booklistRetryDelays.length}）…`,
          });
          await page.waitForTimeout(delay);
          if (signal.aborted) throw new Error('已停止读取书单');
          response = await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
          await this.checkPage(page);
          checkBooklistLocation();
          await booklistRoot.waitFor({ state: 'attached', timeout: 12000 });
          await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
          pageDepth = 1; apiCursor = null; finishedAfterDom = false;
          continue booklistLoop;
        }
        pageDepth++;
        await new Promise(resolve => setTimeout(resolve, this.headless ? 0 : 600));
      }
      throw new Error('书单加载次数达到上限，已保留读取结果');
    } catch (error) {
      if (signal.aborted) throw new Error('已停止读取书单');
      retained = await this.holdForUser(page, error); throw error;
    } finally { signal.removeEventListener('abort', stop); this.active--; if (!retained) await closePage(page); }
  }

  async download(book, directory, signal, onProgress, options = {}) {
    try {
      if (this.siteTrust && !this.demo) validateBookUrl(book.url, this.siteTrust.requireVerified(this.getSettings().site));
      await mkdir(directory, { recursive: true });
      if (signal.aborted) throw new Error('已取消');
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
        } catch (error) { await unlink(path.join(directory, filename)).catch(() => {}); throw error; }
        onProgress('演示文件已保存');
        return { filename, bytes: (await stat(path.join(directory, filename))).size };
      }
    } catch (error) { throw atDownloadStage(error, 'saving'); }
    const context = await this.browser().catch(error => { throw atDownloadStage(error, 'starting'); });
    this.active++;
    let stage = 'starting';
    let page, download, savedPath, saveTask, watch, retained = false, directRoute, chromeFallback = false;
    const cancel = () => { download?.cancel().catch(() => {}); void closePage(page); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) throw new Error('已取消');
      page = await this.operationPage(context);
      if (signal.aborted) throw new Error('已取消');
      const response = await navigateToBookDetail(page, () => page.goto(book.url, { waitUntil: 'domcontentloaded', timeout: 45000 }));
      const initialLimit = await downloadLimitOnPage(page);
      if (initialLimit) throw initialLimit;
      await this.checkPage(page);
      await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
      let button;
      try { button = await findDownloadButton(page, { timeoutMs: 15000 }); }
      catch (error) {
        const limit = await downloadLimitOnPage(page);
        if (limit) throw limit;
        if (response?.status() !== 503) throw error;
        await page.waitForTimeout(1500);
        await navigateToBookDetail(page, () => page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }));
        const refreshedLimit = await downloadLimitOnPage(page);
        if (refreshedLimit) throw refreshedLimit;
        await this.checkPage(page);
        await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
        button = await findDownloadButton(page, { timeoutMs: 15000 });
      }
      // Start download-response monitoring only after the usable detail page is ready.
      // The site may render a valid detail page with an anomalous HTTP 503 status.
      const requestHeaders = {
        'user-agent': await page.evaluate(() => navigator.userAgent),
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        referer: page.url(),
      };
      let armDirectRoute = false, resolveDirect;
      const directTransfer = new Promise(resolve => { resolveDirect = resolve; });
      directRoute = async route => {
        const request = route.request();
        try {
          if (armDirectRoute && request.isNavigationRequest() && new URL(request.url()).origin !== new URL(book.url).origin) {
            armDirectRoute = false;
            resolveDirect({ url: request.url(), headers: request.headers() });
            await route.abort('aborted');
            return;
          }
        } catch { /* Let malformed or closing requests continue normally. */ }
        await route.fallback().catch(() => {});
      };
      await page.route('**/*', directRoute);
      onProgress('正在排队等待请求文件…');
      const outcome = await this.runBrowserTransfer(async () => {
        if (signal.aborted) throw new Error('已取消');
        const limit = await downloadLimitOnPage(page);
        if (limit) throw limit;
        watch = watchDownload(context, page, { ...this.downloadTimeouts, checkLimit: tab => downloadLimitOnPage(tab, { allowCounter: false }) });
        // Directory-wide file polling cannot associate a GUID with this book.
        // In particular, a late download from a timed-out attempt can otherwise
        // make a new request incorrectly display "saving" and someone else's bytes.
        armDirectRoute = true;
        await this.siteNavigation?.allowFileTransfer(page);
        onProgress('正在请求文件…');
        return waitForDownloadStart({
          page, context, signal, watch, directTransfer,
          timeoutMs: this.downloadTimeouts?.startTimeoutMs,
          trigger: () => button.click({ noWaitAfter: true, timeout: 120000 }),
        });
      }, signal);
      download = outcome.download;
      if (signal.aborted) { await download?.cancel(); throw new Error('已取消'); }
      onProgress('正在传输文件…');
      watch.startTransfer();
      const suggested = download?.suggestedFilename() || '';
      if (/\.(html?|aspx?|php)$/i.test(suggested)) throw new Error('网站返回了网页而非电子书，请检查登录或下载额度');
      stage = 'saving';
      const filename = await reserveFilename(directory, bookFilename(book, suggested));
      savedPath = path.join(directory, filename);
      await page.unroute('**/*', directRoute).catch(() => {}); directRoute = null;
      stage = 'transferring';
      let info;
      if (outcome.direct) {
        Object.assign(requestHeaders, outcome.direct.headers || {});
        for (const name of Object.keys(requestHeaders)) if (!['accept', 'accept-language', 'cookie', 'referer', 'user-agent'].includes(name.toLowerCase())) delete requestHeaders[name];
        await watch.dispose(); watch = null;
        let directFailure;
        try {
          saveTask = this.transferHttp({ url: outcome.direct.url, destination: savedPath, headers: requestHeaders, signal, onProgress });
          info = await saveTask;
        } catch (error) {
          if (!isDownloadNetworkError(error) || signal.aborted) throw error;
          directFailure = error;
        }
        if (!info) {
          chromeFallback = true;
          const code = directFailure?.cause?.cause?.code || directFailure?.cause?.code || directFailure?.code;
          const diagnostic = /^[A-Z][A-Z0-9_]{1,80}$/.test(code || '') ? code : '网络连接异常';
          onProgress(`直连失败（${diagnostic}），正在排队通过 Chrome 稳定传输文件…`);
          if (process.env.DOWNLOAD_DIAGNOSTICS === '1') console.log('DOWNLOAD_DIRECT_FALLBACK', JSON.stringify({ host: new URL(outcome.direct.url).hostname, code: diagnostic }));
          info = await this.runChromeTransfer(async () => {
            if (signal.aborted) throw new Error('已取消');
            saveTask = downloadWithBrowserStream({
              context,
              page,
              url: outcome.direct.url,
              destination: savedPath,
              signal,
              onProgress,
              timeouts: this.downloadTimeouts,
            });
            return saveTask;
          }, signal);
        }
      } else {
        onProgress({ state: 'inProgress', message: 'Chrome 正在传输文件，等待浏览器报告完成…', transferStarted: true, receivedBytes: 0, totalBytes: 0, percent: null });
        saveTask = download.saveAs(savedPath);
        await watch.race(saveTask);
        const failure = await watch.race(download.failure());
        if (failure) throw new Error(failure);
        stage = 'saving';
        info = await stat(savedPath);
      }
      if (!info.size) throw new Error('下载的文件为空');
      const completed = { state: 'completed', message: '文件已保存', receivedBytes: info.size, totalBytes: info.size, percent: 100 };
      onProgress(completed);
      return { filename, bytes: info.size };
    } catch (error) {
      const failure = atDownloadStage(watch?.error || error, stage);
      await download?.cancel().catch(() => {});
      await saveTask?.catch(() => {});
      if (savedPath) await unlink(savedPath).catch(() => {});
      if (signal.aborted) throw new Error('已取消');
      if (/Target page, context or browser has been closed/.test(failure.message)) {
        const phase = chromeFallback ? 'Chrome 兜底传输' : '下载页面处理';
        throw atDownloadStage(new Error(`${phase}期间页面意外关闭，文件未保存（原始错误：${failure.message}）。请重新打开登录浏览器后重试。`), failure.downloadStage);
      }
      if (page && !page.isClosed() && failure.needsUser && this.siteNavigation) {
        await this.siteNavigation.protect(page).catch(() => closePage(page));
      }
      retained = await this.holdForUser(page, failure);
      if (/Timeout/.test(failure.name)) throw atDownloadStage(new Error('下载等待超时：请在登录浏览器中检查额度、验证页面或下载按钮是否跳转到其他页面'), failure.downloadStage);
      throw failure;
    } finally { if (directRoute) await page?.unroute('**/*', directRoute).catch(() => {}); await watch?.dispose(); signal.removeEventListener('abort', cancel); this.active--; if (!retained) await closePage(page); }
  }

  close({ shutdown = false } = {}) {
    if (shutdown) this.closed = true;
    if (this.closing) return this.closing;
    const launching = this.launching;
    this.closing = Promise.resolve().then(async () => {
      const context = this.context ?? await launching?.catch(() => null);
      await context?.close();
      if (this.context === context) this.context = null;
    }).finally(() => { this.closing = null; });
    return this.closing;
  }
}
