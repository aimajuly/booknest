import { rendererAssets } from './renderer-assets.js';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { LibraryProvider } from './provider.js';
import { DownloadQueue } from './queue.js';
import { atomicJson, browserMode, downloadConcurrency, downloadDirectoryPath, parseBooklist, filtersFrom, siteUrl, validateBook } from './utils.js';
import { APP_ID, serviceProfile, startLocalServer, openBrowser } from './startup.js';
import { browserPreference } from './browser-config.js';
import { validateBooklistUrl } from './booklist.js';
import { booklistSearchQuery, parseBooklistUrl } from './booklist-search.js';
import { randomUUID } from 'node:crypto';
import { configureDownloadProxy } from './download-proxy.js';
import { startRuntimeDiagnostics } from './runtime-diagnostics.js';
import { QuotaRecovery, quotaRecoverySettings } from './quota-recovery.js';
import { checkDirectoryWritable, checkEnvironment } from './environment-diagnostics.js';
import { BooklistCompletions } from './booklist-completions.js';
import { createLocalLibrary } from './local-library.js';
import { createLibraryImporter } from './library-import.js';
import { createLibraryWatch } from './library-watch.js';
import { createLibraryShelves } from './library-shelves.js';
import { createLibraryHealth } from './library-health.js';
import { createBooklistCache } from './booklist-cache.js';
import { createAppearanceStore } from './appearance.js';
import { createLibraryUploadImport } from './library-upload-import.js';
import { createTransfers } from './transfers.js';
import { createWebdavSync } from './webdav-sync.js';
import { createCalibreNoHandoff } from './calibreno-handoff.js';
import { createConversions } from './conversions.js';
import { createAiSettings } from './ai-settings.js';
import { createMcpConnection } from './mcp-connection.js';
import { callMcpTool, mcpToolFailure } from './mcp-tools.js';
import { McpToolError } from './mcp-tool-access.js';
import { createMcpDownloads } from './mcp-downloads.js';
import { createMcpHandoffs } from './mcp-handoffs.js';
import { createManagedModelRuntime } from './local-model.js';
import { createJupiterModel, jupiterAsset } from './jupiter-model.js';
import { createJupiterPreview } from './jupiter-preview.js';
import { createSiteTrust, defaultSite } from './site-trust.js';
import { createAccount } from './account.js';
import { SEARCH_FORMATS, SEARCH_LANGUAGES, SEARCH_TYPES } from './search-options.js';
import { readBookForReader, readComicPage, readerAsset, hasReaderAssets } from './reader-content.js';
import { createReaderStore } from './reader-state.js';
import { formatAllNotes, formatBookNotes } from './reader-export.js';
import { createReadingStats } from './reading-stats.js';
import { createTranslate } from './translate.js';
import { createBackupService } from './backup.js';
import { createReadingAssistant } from './reading-assistant.js';
import { createFulltextIndex } from './fulltext.js';
import { createOpds } from './opds.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bookLayouts = new Set(['cover', 'grid', 'list']);
const settingsDependentActions = new Set([
  '/api/search', '/api/search/book-details', '/api/login', '/api/account/login', '/api/browser/check', '/api/diagnostics',
  '/api/recommendations',
  '/api/quota/check', '/api/quota-recovery', '/api/quota-recovery/wait',
  '/api/queue/add', '/api/queue/action', '/api/booklist/import', '/api/booklist/download',
  '/api/booklist/match', '/api/booklist/match-download',
  '/api/booklists/search', '/api/booklists/books', '/api/booklists/download',
]);
export async function startLibrary({
  demo = false,
  version,
  dataDir = path.join(root, '.data', demo ? 'demo' : 'live'),
  defaultDirectory = path.join(root, 'downloads', demo ? 'demo' : 'books'),
  port = 0,
  moveLegacyFiles = port !== 0,
  onShutdown = () => {},
  onBooklistCompletion = () => {},
  onThemeChange = () => {},
  transferCredentials,
  webdavCredentials,
  webdavWifi,
  aiCredentials,
  accountCredentials,
  mcpLauncher,
  localModelRuntime,
  jupiterModelSource,
  jupiterModelFetch,
  pdfWorkerPath,
  kindleWorkerPath,
  kindleWriterPath,
  epubPdfRenderer,
  allowExports = false,
  calibreNoHandoffDirectory,
  calibreNoHandoffPreferencesPath,
  calibreNoHandoffLegacyDirectory,
  siteTrustOptions,
  createSiteProvider,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 必须为 0–65535');
  let closing = null;
  const readerAssetLoads = new Map();
  let savingSettings = false;
  let settingsDependentRequests = 0;
  const profile = serviceProfile(dataDir);
  await mkdir(dataDir, { recursive: true });
  const configFile = path.join(dataDir, 'settings.json');
  const appearanceStore = await createAppearanceStore({ dataDir, onThemeChange });
  const saveAppearance = update => appearanceStore.save(update).then(result => { webdav?.scheduleReadingSync?.(); return result; });

  async function prepareDownloadDirectory(value) {
    const target = downloadDirectoryPath(value);
    try {
      await mkdir(target, { recursive: true });
      await checkDirectoryWritable(target);
    } catch (error) {
      throw new Error(`无法使用下载目录 ${target}：${error.message}`);
    }
    return target;
  }
  let settings = { site: demo && !defaultSite ? 'https://demo.example' : defaultSite, browser: 'chrome', browserMode: 'background', restoreSessionOnStart: false, downloadDirectory: defaultDirectory, downloadConcurrency: 2, ...quotaRecoverySettings() };
  let hasSavedSettings = false;
  try {
    const saved = JSON.parse(await readFile(configFile, 'utf8'));
    settings = { site: siteUrl(saved.site), browser: browserPreference(saved.browser), browserMode: browserMode(saved.browserMode), restoreSessionOnStart: saved.restoreSessionOnStart === true, downloadDirectory: downloadDirectoryPath(saved.downloadDirectory || defaultDirectory), downloadConcurrency: downloadConcurrency(saved.downloadConcurrency), ...quotaRecoverySettings(saved) };
    hasSavedSettings = true;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!demo && !hasSavedSettings) {
    settings.restoreSessionOnStart = true;
  }
  // Validate saved paths when the user changes them or starts a download. An offline drive
  // must not prevent opening the library, changing settings, or converting local books.
  let directory = hasSavedSettings ? settings.downloadDirectory : await prepareDownloadDirectory(settings.downloadDirectory);
  const downloadNetwork = demo ? { active: false, source: 'demo', message: '演示模式无需外部下载网络。' } : await configureDownloadProxy();
  const siteTrust = await createSiteTrust({ ...siteTrustOptions, dataDir, demo });
  const account = await createAccount({ dataDir, demo, credentials: accountCredentials });
  // 桌面版由主进程注入 Electron 内置 Chromium 引擎；网页/测试环境保持 Playwright 引擎。
  const provider = createSiteProvider
    ? await createSiteProvider({ getSettings: () => settings, dataDir, demo, siteTrust })
    : new LibraryProvider({ getSettings: () => settings, dataDir, demo, siteTrust });
  await provider.loadImportedCookies();
  const clients = new Map();
  const changedProgress = new Map();
  let queueEventTimer, needsQueueSnapshot = false;
  function broadcast(event, data, allow = () => true) {
    let message;
    for (const [client, incremental] of clients) {
      if (!allow(incremental)) continue;
      if (client.writableLength > 2 * 1024 * 1024) { client.destroy(); clients.delete(client); }
      else {
        message ??= `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        client.write(message);
      }
    }
  }
  function queueChanged(progressJob) {
    if (closing || !clients.size) return;
    if (progressJob) changedProgress.set(progressJob.id, progressJob);
    else needsQueueSnapshot = true;
    if (queueEventTimer) return;
    queueEventTimer = setTimeout(() => {
      queueEventTimer = null;
      if (needsQueueSnapshot) broadcast('queue', queueSnapshot());
      else {
        const updates = [...changedProgress.values()].filter(job => job.status === 'running')
          .map(({ id, message, progress }) => ({ id, message, progress }));
        if (updates.length && [...clients.values()].some(Boolean)) broadcast('queue-progress', updates, incremental => incremental);
        if ([...clients.values()].includes(false)) broadcast('queue', queueSnapshot(), incremental => !incremental);
      }
      needsQueueSnapshot = false;
      changedProgress.clear();
    }, 150);
    queueEventTimer.unref();
  }
  const completions = new BooklistCompletions(path.join(dataDir, 'booklist-completions.json'), {
    onChange: snapshot => { if (clients.size) broadcast('completions', snapshot); },
    onNotify: record => { if (!demo && !closing) onBooklistCompletion(record); },
  });
  let library, webdav;
  const queue = new DownloadQueue({
    file: path.join(dataDir, 'queue.json'), provider, directory, concurrency: settings.downloadConcurrency,
    delayMs: demo ? 150 : 2500, onChange: queueChanged, moveLegacyFiles,
    onPersist: async jobs => {
      const [notices, index] = await Promise.allSettled([completions.reconcile(jobs), library?.sync(jobs)]);
      if (notices.status === 'rejected') diagnostics.record('completion_history_save_failed', { code: notices.reason?.code });
      if (index.status === 'rejected') diagnostics.record('library_sync_failed', { code: index.reason?.code });
      else if (index.value === true && clients.size && !closing) broadcast('library', {});
    },
  });
  await queue.init();
  library = await createLocalLibrary({ dataDir, demo, pdfWorkerPath, getJobs: () => queue.jobs, filePath: job => queue.filePath(job),
    onDownloaded: ids => webdav?.trigger('download', ids) });
  const readerStore = await createReaderStore({ dataDir });
  const readingStats = await createReadingStats({ dataDir });
  const libraryShelves = await createLibraryShelves({ dataDir });
  const libraryHealth = createLibraryHealth({ dataDir, library });
  const booklistCache = createBooklistCache({ dataDir });
  const libraryChanged = () => { if (clients.size && !closing) broadcast('library', {}); };
  const importer = createLibraryImporter({ library, demo, getDirectory: () => directory, onChange: libraryChanged });
  const libraryWatch = await createLibraryWatch({
    dataDir, demo, importer,
    onChange: snapshot => { if (!closing && clients.size) broadcast('library-watch', snapshot); },
  });
  const uploadImport = await createLibraryUploadImport({ dataDir, demo, importer });
  const backup = createBackupService({
    dataDir, version, appId: APP_ID, readerStore, readingStats, libraryShelves, libraryWatch, library,
    async getDiagnostics() {
      const env = await checkEnvironment({
        settings, directory, demo, provider, siteVerified: siteTrust.inspect(settings.site).usable,
        busy: () => queue.busy || matching?.running || websiteBooklist?.running, failureStages: [],
      });
      const state = readerStore.exportState();
      const stats = readingStats.summary({ days: 30 });
      const listed = await library.list({ page: 1, pageSize: 1 }, webdav.libraryStatuses(), false, id => readerStore.summary(id));
      const webdavState = webdav.snapshot();
      const aiState = await aiSettings.snapshot().catch(() => ({}));
      const mcpState = mcp.snapshot();
      let conversionState = null;
      try { conversionState = await conversions.availability(); } catch { conversionState = null; }
      return {
        report: env.report,
        status: {
          demo,
          dataDirectory: path.basename(dataDir),
          settings: {
            site: settings.site, browser: settings.browser, browserMode: settings.browserMode,
            downloadConcurrency: settings.downloadConcurrency, quotaAutoResume: settings.quotaAutoResume,
            restoreSessionOnStart: settings.restoreSessionOnStart,
          },
          library: { total: listed.total },
          reading: { books: Object.keys(state.books || {}).length, stats: { seconds: stats.total.seconds, pages: stats.total.pages, days: stats.total.days } },
          shelves: libraryShelves.snapshot().shelves.length,
          watchFolders: libraryWatch.snapshot().folders.length,
          queue: { jobs: queue.jobs.length, busy: queue.busy, paused: queue.paused },
          webdav: { available: Boolean(webdavState?.available), configured: Boolean(webdavState?.configured) },
          ai: { available: Boolean(aiState?.available), configured: Boolean(aiState?.configured) },
          mcp: { available: Boolean(mcpState?.available), enabled: Boolean(mcpState?.enabled), ready: Boolean(mcpState?.ready) },
          conversions: conversionState,
        },
      };
    },
  });
  async function removeLibraryBooks(ids) {
    const result = await library.remove(ids);
    libraryChanged();
    return result;
  }
  const transfers = createTransfers({ dataDir, demo, library, getBrowser: () => settings.browser, credentials: transferCredentials });
  webdav = await createWebdavSync({
    dataDir, demo, library, reader: readerStore, shelves: libraryShelves, appearance: appearanceStore, credentials: webdavCredentials, isWifi: webdavWifi, getDirectory: () => directory,
    syncExports: (...args) => conversions.syncExports(...args),
    onChange(job) {
      if (closing || !clients.size) return;
      if (job?.direction === 'import' && (job.status === 'completed' || job.bookSaved)) broadcast('library', {});
      broadcast('webdav', job ? { direction: job.direction, status: job.status, name: job.name,
        libraryId: job.libraryId, message: job.message } : {});
    },
    onReaderSync(summary) {
      if (closing || !clients.size || !summary) return;
      broadcast('reader-sync', summary);
      if (summary.localChanged || summary.changed) broadcast('library', {});
    },
  });
  const calibreNoHandoff = createCalibreNoHandoff({ dataDir, demo, directory: calibreNoHandoffDirectory,
    preferencesPath: calibreNoHandoffPreferencesPath, legacyDirectory: calibreNoHandoffLegacyDirectory, library });
  await completions.init(queue.jobs).catch(error => {
    console.error('无法读取书单提醒记录：', error.code || 'UNKNOWN');
  });
  const queueSnapshot = () => ({ ...queue.snapshot(), completions: completions.snapshot() });
  const quotaRecovery = new QuotaRecovery({ queue, provider, getSettings: () => settings, onChange: queueChanged });
  let quotaSettingsWrites = Promise.resolve();
  function updateQuotaSettings(getOptions) {
    const write = quotaSettingsWrites.then(async () => {
      const options = await getOptions();
      const updated = { ...settings, ...options };
      await atomicJson(configFile, updated);
      settings = updated;
      quotaRecovery.configure();
    });
    quotaSettingsWrites = write.catch(() => {});
    return write;
  }
  let matching = null, matchingTask = null;
  let searchFailed = false;
  const websiteBooklistFile = path.join(dataDir, 'website-booklist.json');
  let websiteBooklist = null, importController = null, importTask = null;
  try {
    const saved = JSON.parse(await readFile(websiteBooklistFile, 'utf8'));
    if (Array.isArray(saved?.books)) websiteBooklist = { ...saved, running: false };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
      console.warn('无法恢复网站书单记录：', error.code || 'UNKNOWN');
    }
  }
  let startupSessionController;
  let startupSessionTask;
  function probeSavedAccount() {
    const controller = startupSessionController = new AbortController();
    startupSessionTask = provider.restoreSession(controller.signal).catch(() => 'unreachable').finally(() => {
      startupSessionTask = null;
      if (!closing && !controller.signal.aborted) broadcast('account-session', {});
    });
    return startupSessionTask;
  }
  async function stopStartupSessionCheck() {
    if (!startupSessionTask) return;
    startupSessionController.abort();
    await startupSessionTask;
  }
  const accountCheckBusy = () => savingSettings || startupSessionTask || provider.active || provider.launching
    || queue.busy || matching?.running || websiteBooklist?.running;

  async function accountSessionStatus() {
    if (demo) return 'demo';
    if (!siteTrust.inspect(settings.site).usable) return 'unconfirmed';
    if (accountCheckBusy()) return 'busy';
    const { site, browser } = settings;
    const context = provider.context;
    const status = await provider.diagnoseSession().catch(() => 'unconfirmed');
    if (accountCheckBusy()) return 'busy';
    if (!provider.context) return 'not-open';
    if (provider.context !== context || settings.site !== site || settings.browser !== browser) return 'unconfirmed';
    return status;
  }

  let origin = `http://127.0.0.1:${port}`;
  const requests = new Set();
  const aiRequest = new AbortController();
  const aiSettings = createAiSettings({ dataDir, demo, credentials: aiCredentials });
  const translate = createTranslate({ aiSettings });
  const readingAssistant = createReadingAssistant({ library, aiSettings });
  const fulltext = createFulltextIndex({ dataDir, library });
  const opds = await createOpds({ dataDir, demo, library, appId: APP_ID, version });
  const mcp = createMcpConnection({ dataDir, demo, launcher: mcpLauncher, onActivityChange: () => {
    if (!closing) broadcast('mcp-activity', {});
  } });
  const mcpDownloads = createMcpDownloads({
    queue, library, getSite: () => settings.site,
    searchBooks: (query, filters, page, options) => withMcpSettings('SOURCE_SEARCH_BUSY', () => {
      if (matching?.running) throw new McpToolError('SOURCE_SEARCH_BUSY', 409);
      return searchSite(query, filters, page, options);
    }),
    enqueueBook: (book, expectedSite) => withMcpSettings('DOWNLOAD_QUEUE_UNAVAILABLE', () => {
      if (expectedSite !== settings.site) throw new McpToolError('SOURCE_CANDIDATE_EXPIRED', 409);
      let selected;
      try { selected = validateBook(book, settings.site); }
      catch { throw new McpToolError('SOURCE_CANDIDATE_EXPIRED', 409); }
      return addBooks([selected], undefined, { includeJobs: true, preservePause: true });
    }),
  });
  const mcpHandoffs = createMcpHandoffs({ calibreNoHandoff });
  const diagnostics = startRuntimeDiagnostics({ directory: path.join(dataDir, 'logs'), getStatus: () => ({ paused: queue.paused, busy: queue.busy, running: queue.controllers.size, jobs: queue.jobs.length }) });
  const jupiterModel = createJupiterModel({ dataDir, demo, source: jupiterModelSource, fetchModel: jupiterModelFetch,
    runtimeAvailable: () => jupiterRuntime.available(),
    async onInactive() {
      await jupiterPreview.stop();
      await jupiterRuntime.unload();
    },
  });
  const jupiterRuntime = createManagedModelRuntime({ demo, runtimePath: localModelRuntime, profile: jupiterModel.activeProfile });
  const conversions = createConversions({
    dataDir, demo, library, pdfWorkerPath, kindleWorkerPath, kindleWriterPath, epubPdfRenderer, aiSettings, allowExports,
    pdfNoteModel: { snapshot: jupiterModel.snapshot, scoreTokens: jupiterRuntime.scoreTokens,
      async profile() {
        if (!await jupiterRuntime.available()) return null;
        const profile = await jupiterModel.activeProfile();
        return profile && { id: profile.id, model: profile.model, version: jupiterAsset.version };
      },
    },
    onLibraryChange: id => { libraryChanged(); webdav.trigger('conversion', [id]); },
    onError: error => diagnostics.record('conversion_state_save_failed', { code: error.code }),
  });
  const jupiterPreview = createJupiterPreview({ dataDir, demo, asset: jupiterAsset, pdfWorkerPath,
    sourceForPreview: conversions.sourceForJupiterPreview, model: jupiterModel, runtime: jupiterRuntime });

  function findCompletedFile(jobId) {
    const job = queue.jobs.find(item => item.id === jobId && item.status === 'completed');
    return queue.filePath(job);
  }

  async function addBooks(books, source, options = {}, { redownload = false } = {}) {
    siteTrust.requireVerified(settings.site);
    const existingFiles = redownload ? undefined : await library.findExisting(books);
    return queue.add(books, { ...options, source, existingFiles, ...(redownload ? { redownload: true } : {}) });
  }

  async function withMcpSettings(busyCode, work) {
    if (closing || savingSettings) throw new McpToolError(busyCode, 409);
    settingsDependentRequests++;
    try {
      if (startupSessionTask) await stopStartupSessionCheck();
      if (closing) throw new McpToolError(busyCode, 409);
      return await work();
    }
    finally { settingsDependentRequests--; }
  }

  async function searchSite(query, filters, page, options) {
    try {
      const result = await provider.search(query, filters, page, options);
      if (!options?.signal?.aborted) searchFailed = false;
      return result;
    } catch (error) {
      if (!options?.signal?.aborted) searchFailed = true;
      throw error;
    }
  }

  function json(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(value));
  }
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('请求必须使用 JSON');
    let chunks = [], length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > 1024 * 1024) throw new Error('请求内容不能超过 1 MB'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('JSON 格式错误'); }
  }
  async function runMatching(job) {
    try {
      for (const entry of job.entries) {
        if (job.cancelled) break;
        entry.status = 'searching';
        try {
          const result = await provider.search(entry.query, job.filters);
          entry.candidates = result.books.slice(0, 8);
          entry.status = entry.candidates.length ? 'matched' : 'missing';
        } catch (e) { entry.status = 'failed'; entry.error = e.message; job.error = e.message; break; }
        job.done++;
        if (!demo && !job.cancelled) await new Promise(r => setTimeout(r, 1500));
      }
    } finally { job.running = false; }
  }

  async function importWebsiteBooklist(job, controller) {
    try {
      const result = await provider.importBooklist(job.url, { signal: controller.signal, onProgress: update => {
        Object.assign(job, update, { message: update.message || `已读取 ${update.books.length} 本，正在加载后续书籍…` });
        broadcast('booklist', job);
      } });
      Object.assign(job, result, { complete: true, message: `书单读取完成，共 ${result.books.length} 本` });
    } catch (error) { job.error = error.message; job.message = error.message; }
    finally {
      try { await atomicJson(websiteBooklistFile, { ...job, running: false }); } catch (error) { job.error = `保存书单失败：${error.message}`; }
      job.running = false;
      broadcast('booklist', job);
      if (importController === controller) importController = null;
    }
  }

  // 主题书单（Z-Library 公开专栏）：按主题搜索 → 打开书单 → 一键按书单顺序下载，书库已有的书自动剔除。
  const themedBooklists = new Map();
  const themedBooklistTtl = 10 * 60 * 1000;
  async function annotateThemedBooks(books, { sameFormatOnly = false } = {}) {
    const owned = await library.owned(books, { anyFormat: !sameFormatOnly });
    const queueByUrl = new Map();
    for (const job of queue.jobs) {
      if (['queued', 'running'].includes(job.status)) queueByUrl.set(job.book.url, job.status);
    }
    return books.map((book, index) => {
      const file = owned.get(book.url);
      return {
        ...book, order: index + 1,
        owned: Boolean(file), ownedFormat: file?.format || '',
        ownedBy: file?.matchedBy || '', ownedTitle: file?.matchedTitle || '',
        queueState: queueByUrl.get(book.url) || '',
      };
    });
  }
  async function cachedThemedBooklist(url) {
    const memory = themedBooklists.get(url);
    if (memory && Date.now() - memory.at < themedBooklistTtl) return memory;
    const stored = await booklistCache.getDetail(url, { allowStale: true });
    if (stored) { themedBooklists.set(url, stored); return stored; }
    return memory || null;
  }

  async function readThemedBooklist(value, { force = false } = {}) {
    const target = parseBooklistUrl(value, settings.site);
    const cached = themedBooklists.get(target.url);
    if (!force && cached && Date.now() - cached.at < themedBooklistTtl) return cached;
    let previous = cached || null;
    if (!force) {
      if (!previous) {
        const stored = await booklistCache.getDetail(target.url);
        if (stored) { themedBooklists.set(target.url, stored); return stored; }
      }
    } else if (!previous) {
      previous = await booklistCache.getDetail(target.url, { allowStale: true });
    }
    let lastProgress = 0;
    let result;
    try {
      result = await provider.importBooklist(target.url, {
      signal: new AbortController().signal,
      onProgress(update) {
        const now = Date.now();
        if (now - lastProgress < 200) return;
        lastProgress = now;
        if (!clients.size) return;
        broadcast('booklists-progress', {
          url: target.url, title: update.title || '主题书单',
          loaded: Array.isArray(update.books) ? update.books.length : Number(update.loaded) || 0,
          pages: Number(update.pages) || 0, totalPages: Number(update.totalPages) || null,
        });
        },
      });
    } catch (error) {
      if (previous) {
        const reason = String(error?.message || '网络连接失败').slice(0, 160);
        return { ...previous, warning: [previous.warning, `刷新失败（${reason}），已显示上次缓存的书单。`].filter(Boolean).join(' ') };
      }
      throw error;
    }
    const entry = {
      url: target.url, id: target.id, at: Date.now(),
      title: result.title || '主题书单', author: result.author || '', description: result.description || '',
      books: Array.isArray(result.books) ? result.books : [], pages: result.pages || 0,
      sourceTotal: Number.isInteger(result.sourceTotal) ? result.sourceTotal : null, warning: result.warning || '',
    };
    themedBooklists.set(target.url, entry);
    while (themedBooklists.size > 6) themedBooklists.delete(themedBooklists.keys().next().value);
    await booklistCache.setDetail(target.url, entry);
    return entry;
  }

  async function handleRequest(req, res) {
    let usesSettings = false;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    try {
      if (closing) return json(res, 503, { error: '程序正在退出' });
      // Loopback binding + Host/Origin/JSON checks prevent external websites from controlling this local service.
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return json(res, 403, { error: '不允许的 Host' });
      if (req.headers.origin && ![origin, `http://localhost:${port}`].includes(req.headers.origin)) return json(res, 403, { error: '禁止跨站请求' });
      if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: '禁止跨站请求' });
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/api/browser/session') return json(res, 200, { status: await accountSessionStatus() });
      if (req.method === 'GET' && (url.pathname === '/opds' || url.pathname.startsWith('/opds/'))) { await opds.handle(req, res, url); return; }
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { app: APP_ID, demo, directory, workspace: root, profile, pid: process.pid });
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, { demo, version, appearance: appearanceStore.current(), settings, account: account.snapshot(), directory, downloadNetwork, browserSession: provider.sessionStatus(), siteTrust: { ...siteTrust.inspect(settings.site), registry: siteTrust.summary() }, queue: queueSnapshot(), matching, websiteBooklist });
      if (req.method === 'GET' && url.pathname === '/api/library') return json(res, 200,
        await library.list(Object.fromEntries(url.searchParams), webdav.libraryStatuses(), false, id => readerStore.summary(id)));
      if (req.method === 'GET' && url.pathname === '/api/library/layout') return json(res, 200, { layout: appearanceStore.current().libraryLayout });
      if (req.method === 'GET' && url.pathname === '/api/library/watch') return json(res, 200, libraryWatch.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/library/fulltext') {
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        try {
          const limit = Number(url.searchParams.get('limit')) || 60;
          return json(res, 200, await fulltext.search(url.searchParams.get('q') || '', { limit, signal: controller.signal }));
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          res.off('close', abort);
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/library/shelves') return json(res, 200, libraryShelves.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/library/health') return json(res, 200, await libraryHealth.report());
      if (req.method === 'GET' && url.pathname === '/api/opds') return json(res, 200, opds.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/backup/export') {
        const exported = await backup.buildBackup();
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': exported.buffer.length,
          'Content-Disposition': `attachment; filename="${exported.filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(exported.buffer);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/diagnostics/export') {
        const bundle = await backup.buildDiagnostics();
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': bundle.buffer.length,
          'Content-Disposition': `attachment; filename="${bundle.filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(bundle.buffer);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/reader/state') return json(res, 200, readerStore.snapshot(url.searchParams.get('bookId') || ''));
      if (req.method === 'GET' && url.pathname === '/api/reader/notes') {
        const state = readerStore.exportState();
        const items = [];
        const books = new Map();
        for (const [bookId, book] of Object.entries(state.books)) {
          if (!book.notes.length) continue;
          const brief = await library.brief(bookId);
          if (!brief) continue;
          const summary = { id: brief.id, title: brief.title, author: brief.author, format: brief.format };
          books.set(bookId, summary);
          for (const note of book.notes) items.push({ ...note, bookId, book: summary });
        }
        items.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
        return json(res, 200, { items, books: [...books.values()], total: items.length });
      }
      if (req.method === 'GET' && url.pathname === '/api/reader/export') {
        const format = ['md', 'csv', 'json'].includes(url.searchParams.get('format')) ? url.searchParams.get('format') : 'md';
        const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'book';
        let text, filename;
        if (scope === 'all') {
          const state = readerStore.exportState();
          const entries = [];
          for (const [bookId, book] of Object.entries(state.books)) {
            if (!book.notes.length && !book.bookmarks.length) continue;
            const brief = await library.brief(bookId);
            if (!brief) continue;
            entries.push({ book: { id: brief.id, title: brief.title, author: brief.author, format: brief.format }, notes: book.notes, bookmarks: book.bookmarks });
          }
          text = formatAllNotes(entries, format);
          filename = `booknest-notes-${new Date().toISOString().slice(0, 10)}.${format}`;
        } else {
          const bookId = url.searchParams.get('bookId') || '';
          if (!bookId) return json(res, 400, { error: '缺少书籍编号' });
          const brief = await library.brief(bookId);
          if (!brief) return json(res, 404, { error: '找不到这本书' });
          const snapshot = readerStore.snapshot(bookId);
          const notes = snapshot.book?.notes || [];
          const bookmarks = snapshot.book?.bookmarks || [];
          text = formatBookNotes(brief, notes, bookmarks, format);
          const safe = (brief.title || 'book').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60);
          filename = `${safe}-notes.${format}`;
        }
        const type = format === 'json' ? 'application/json; charset=utf-8' : format === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8';
        res.writeHead(200, {
          'Content-Type': type,
          'Content-Disposition': `attachment; filename="booknest-notes.${format}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
          'Cache-Control': 'no-store',
        });
        res.end(text);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/reader/recent') {
        const limit = Math.min(10, Math.max(1, Number(url.searchParams.get('limit')) || 4));
        const items = [];
        for (const entry of readerStore.recent({ limit: limit * 2 })) {
          if (items.length >= limit) break;
          const book = await library.brief(entry.bookId);
          if (book) items.push({ ...entry, book });
        }
        return json(res, 200, { items });
      }
      if (req.method === 'GET' && url.pathname === '/api/reader/stats') {
        const summary = readingStats.summary({ days: Number(url.searchParams.get('days')) || 30 });
        const topBooks = [];
        for (const entry of summary.topBooks) {
          const book = await library.brief(entry.bookId);
          if (book) topBooks.push({ ...entry, book });
        }
        return json(res, 200, { ...summary, topBooks });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/reader/asset/')) {
        const parts = url.pathname.slice('/api/reader/asset/'.length).split('/');
        if (parts.length !== 2) return json(res, 404, { error: '找不到这张插图' });
        let id, name;
        try { id = decodeURIComponent(parts[0]); name = decodeURIComponent(parts[1]); } catch { return json(res, 404, { error: '找不到这张插图' }); }
        if (!id || !/^[a-z0-9._-]{1,160}$/i.test(name)) return json(res, 404, { error: '找不到这张插图' });
        let asset = readerAsset(id, name);
        if (!asset && !hasReaderAssets(id)) {
          let pending = readerAssetLoads.get(id);
          if (!pending) {
            pending = (async () => {
              const source = await library.readerSource(id);
              if (!source) return;
              await readBookForReader(source);
            })().finally(() => readerAssetLoads.delete(id));
            readerAssetLoads.set(id, pending);
          }
          await pending.catch(() => {});
          asset = readerAsset(id, name);
        }
        if (!asset) return json(res, 404, { error: '找不到这张插图' });
        res.writeHead(200, { 'Content-Type': asset.mime, 'Content-Length': asset.data.length, 'Cache-Control': 'private, max-age=3600' });
        return res.end(asset.data);
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/reader/book/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/reader/book/'.length));
        const source = await library.readerSource(id);
        if (!source) return json(res, 404, { error: '找不到这本书，或本地文件已不可用' });
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const book = await readBookForReader(source, { signal: controller.signal });
        if (controller.signal.aborted) return;
        return json(res, 200, book);
      }
      if (req.method === 'GET' && url.pathname === '/api/search/layout') return json(res, 200, { layout: appearanceStore.current().searchLayout ?? null });
      if (req.method === 'GET' && url.pathname === '/api/search/options') {
        return json(res, 200, { formats: SEARCH_FORMATS, languages: SEARCH_LANGUAGES, types: SEARCH_TYPES });
      }
      if (req.method === 'GET' && url.pathname === '/api/search/categories') {
        if (demo) return json(res, 200, { categories: [], updatedAt: '', demo: true });
        return json(res, 200, await provider.categories({ force: url.searchParams.get('refresh') === '1' }));
      }
      if (req.method === 'GET' && url.pathname === '/api/transfers') return json(res, 200, await transfers.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/webdav') return json(res, 200, webdav.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/calibreno-handoff') {
        const input = Object.fromEntries(url.searchParams);
        const snapshot = await calibreNoHandoff.snapshot(input);
        if (!snapshot.available || (!input.focusId && !input.focusAttemptId)) return json(res, 200, snapshot);
        let handoffId = input.focusId;
        let attempt;
        if (!handoffId && input.focusAttemptId) {
          try { ({ attempt } = await mcpHandoffs.get({ attemptId: input.focusAttemptId })); }
          catch (error) { if (error.code !== 'HANDOFF_ATTEMPT_NOT_FOUND') throw error; }
          handoffId = attempt?.handoffId;
        }
        let item = snapshot.items.find(entry => entry.id === handoffId);
        if (!item && handoffId) {
          item = await calibreNoHandoff.get(handoffId);
          if (item) snapshot.items.push(item);
        }
        return json(res, 200, { ...snapshot, focus: { id: item?.id, state: attempt?.state, error: attempt?.error } });
      }
      if (req.method === 'GET' && url.pathname === '/api/ai') return json(res, 200, await aiSettings.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/ai/preference') return json(res, 200, await conversions.pdfAiPreference());
      if (req.method === 'GET' && url.pathname === '/api/mcp') return json(res, 200, mcp.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/mcp/activity') return json(res, 200, mcp.activitySnapshot());
      if (req.method === 'GET' && url.pathname === '/api/jupiter/model') return json(res, 200, await jupiterModel.snapshot());
      if (req.method === 'GET' && url.pathname === '/api/jupiter/preview') {
        return json(res, 200, await jupiterPreview.status(Object.fromEntries(url.searchParams)));
      }
      if (req.method === 'POST' && url.pathname === '/api/mcp/call') {
        if (!mcp.authorized(req.headers.authorization)) return json(res, 403, { error: '本地 MCP 连接未启用或凭证无效。' });
        const input = await body(req);
        if (!mcp.authorized(req.headers.authorization) || closing) return json(res, 403, { error: '本地 MCP 连接已停止。' });
        const observation = mcp.observeCall(input);
        let result;
        let failure;
        try {
          result = await callMcpTool(input, {
            library, conversions, downloads: mcpDownloads, handoffs: mcpHandoffs, permissions: mcp.permissions, onStart: observation?.start,
          });
        } catch (error) {
          failure = mcpToolFailure(error);
        }
        const outcome = !failure ? 'succeeded' : failure.code === 'PERMISSION_DENIED' ? 'denied' : 'failed';
        observation?.finish(outcome, result);
        return failure ? json(res, failure.status, { code: failure.code }) : json(res, 200, result);
      }
      if (req.method === 'POST' && url.pathname === '/api/library/import-upload') {
        if (req.headers['x-local-client'] !== '1') return json(res, 403, { error: '缺少本地客户端标识' });
        if (closing) return json(res, 503, { error: '程序正在退出' });
        const staged = await uploadImport.stage(url.searchParams.get('batch') || '', url.searchParams.get('name') || '', req);
        return json(res, 200, staged);
      }
      if (req.method === 'GET' && url.pathname === '/api/conversions') {
        return json(res, 200, await conversions.snapshot({ focusJobId: url.searchParams.get('job') }));
      }
      if (req.method === 'GET' && url.pathname === '/api/conversions/corpus-pdfs') return json(res, 200, await conversions.corpusPdfs());
      const pdfPath = /^\/api\/conversions\/pdf\/([a-f0-9-]{36})(?:\/(\d{1,4})(\.jpg)?)?$/i.exec(url.pathname);
      if (req.method === 'GET' && pdfPath) {
        const [, id, page, image] = pdfPath;
        if (image) {
          const bytes = await conversions.pdfPageImage(id, Number(page));
          if (!bytes) return json(res, 404, { error: '原 PDF 页面暂时无法打开。' });
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
          res.end(bytes);
          return;
        }
        const result = page ? await conversions.pdfPage(id, Number(page)) : await conversions.pdfWorkspace(id);
        return result ? json(res, 200, result) : json(res, 404, { error: '找不到该 PDF 工作区或页面。' });
      }
      const previewPath = /^\/api\/conversions\/previews\/([a-f0-9-]{36})(?:\/(\d{1,4})\.jpg)?$/i.exec(url.pathname);
      if (req.method === 'GET' && previewPath) {
        const [, id, page] = previewPath;
        res.setHeader('Cache-Control', 'no-store');
        if (page) {
          const image = await conversions.previewImage(id, Number(page));
          if (!image) return json(res, 404, { error: '找不到该页的原图。' });
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.bytes });
          await pipeline(createReadStream(image.file), res);
          return;
        }
        const preview = await conversions.previewResult(id);
        return preview ? json(res, 200, preview) : json(res, 404, { error: '找不到已完成的 PDF 试转。' });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        res.write(`event: queue\ndata: ${JSON.stringify(queueSnapshot())}\n\n`);
        if (websiteBooklist) res.write(`event: booklist\ndata: ${JSON.stringify(websiteBooklist)}\n\n`);
        clients.set(res, url.searchParams.get('progress') === 'delta');
        const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
        heartbeat.unref();
        res.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/backup/restore') {
        if (req.headers['x-local-client'] !== '1') return json(res, 403, { error: '缺少本地客户端标识' });
        if (closing) return json(res, 503, { error: '程序正在退出' });
        const mode = url.searchParams.get('mode') === 'replace' ? 'replace' : 'merge';
        const result = await backup.restoreStream(req, { mode });
        webdav.scheduleReadingSync();
        if (clients.size) { broadcast('library', {}); broadcast('library-watch', libraryWatch.snapshot()); }
        return json(res, 200, result);
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        if (req.headers['x-local-client'] !== '1') return json(res, 403, { error: '缺少本地客户端标识' });
        const input = await body(req);
        if (closing) return json(res, 503, { error: '程序正在退出' });
        if (settingsDependentActions.has(url.pathname)) {
          if (savingSettings) return json(res, 409, { error: '正在保存站点设置，请稍后重试' });
          usesSettings = true;
          settingsDependentRequests++;
          if (startupSessionTask) await stopStartupSessionCheck();
          if (closing) return json(res, 503, { error: '程序正在退出' });
        }
        switch (url.pathname) {
          case '/api/site/check': return json(res, 200, { ...siteTrust.inspect(input.site), registry: siteTrust.summary() });
          case '/api/site/refresh': {
            try { await siteTrust.refresh(); }
            catch (error) {
              const unavailable = error?.name === 'TypeError' || /fetch failed|HTTP|暂时无法获取|404|410|abort|timeout/i.test(String(error?.message || ''));
              const registry = siteTrust.summary();
              return json(res, 503, {
                error: unavailable
                  ? `暂时无法从官方名单源更新（${String(error?.message || '网络不可用').slice(0, 60)}）。已继续使用内置名单 v${registry.version}（有效期至 ${registry.expiresAt}）；自配站点无需更新名单即可使用。`
                  : '站点名单更新失败。请检查网络或稍后重试。',
                registry,
              });
            }
            const registry = siteTrust.summary();
            const active = { ...siteTrust.inspect(settings.site), registry };
            if (!demo && !active.usable && (provider.context || provider.launching)) await provider.close();
            return json(res, 200, { active, result: { ...siteTrust.inspect(input.site ?? settings.site), registry }, registry });
          }
          case '/api/appearance': {
            const { theme } = input;
            if (theme !== 'light' && theme !== 'dark') throw new Error('请选择明亮或暗色主题');
            return json(res, 200, { theme: (await saveAppearance({ theme })).theme });
          }
          case '/api/reader/state': {
            const saved = await readerStore.save(input);
            webdav.scheduleReadingSync();
            return json(res, 200, saved);
          }
          case '/api/reader/stats': return json(res, 200, await readingStats.add(input));
          case '/api/opds/settings': return json(res, 200, await opds.save(input));
          case '/api/reader/assistant': {
            const controller = new AbortController();
            const abort = () => controller.abort();
            res.once('close', abort);
            try {
              return json(res, 200, await readingAssistant.ask(input, { signal: controller.signal }));
            } finally {
              res.off('close', abort);
            }
          }
          case '/api/translate': {
            const controller = new AbortController();
            const abort = () => controller.abort();
            res.once('close', abort);
            try {
              return json(res, 200, await translate.translate(input, { signal: controller.signal }));
            } finally {
              res.off('close', abort);
            }
          }
          case '/api/library/selection': return json(res, 200, await library.list(input, webdav.libraryStatuses(), true, id => readerStore.summary(id)));
          case '/api/library/health/relink': {
            const result = await libraryHealth.relink(input);
            if (result.updated.length) { libraryChanged(); }
            return json(res, 200, result);
          }
          case '/api/library/health/clear-caches': return json(res, 200, await libraryHealth.clearCaches(input));
          case '/api/library/shelves': {
            const action = input?.action;
            if (action === 'save') { const result = await libraryShelves.save(input); webdav.scheduleReadingSync(); return json(res, 200, result); }
            if (action === 'remove') { const result = await libraryShelves.remove(input); webdav.scheduleReadingSync(); return json(res, 200, result); }
            throw new Error('无效的智能书架操作');
          }
          case '/api/library/tags': {
            const result = await readerStore.updateTags(input);
            webdav.scheduleReadingSync();
            if (clients.size) broadcast('library', {});
            return json(res, 200, result);
          }
          case '/api/library/metadata': {
            if (typeof input?.id !== 'string' || !input.id) throw new Error('缺少书籍编号');
            const result = input.refresh === true
              ? await library.refreshMetadata(input.id)
              : await library.updateMetadata(input.id, input.fields || {});
            const listed = await library.list({ bookId: input.id }, webdav.libraryStatuses(), false, id => readerStore.summary(id));
            const item = listed.items[0];
            if (!item) throw new Error('找不到这本书');
            if (clients.size) broadcast('library', {});
            return json(res, 200, { ...result, item });
          }
          case '/api/library/watch': {
            const action = input?.action;
            if (action === 'add') return json(res, 200, await libraryWatch.add(input));
            if (action === 'remove') return json(res, 200, await libraryWatch.remove(input));
            if (action === 'scan') return json(res, 200, await libraryWatch.scanNow());
            throw new Error('无效的自动入库操作');
          }
          case '/api/library/remove': return json(res, 200, await removeLibraryBooks(input.ids));
          case '/api/library/import-commit': return json(res, 200, await uploadImport.commit(input, update => {
            if (!closing && clients.size) broadcast('library-import', update);
          }));
          case '/api/library/import-cancel': importer.cancel(); return json(res, 200, { cancelled: true });
          case '/api/library/import-discard': await uploadImport.discard(input?.batch); return json(res, 200, { discarded: true });
          case '/api/library/import-paths': {
            if (demo) throw new Error('演示模式不支持导入本地书籍。');
            const roots = Array.isArray(input.roots)
              ? input.roots.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean)
              : [];
            if (!roots.length || roots.length > 200 || !roots.every(item => item.length <= 1024 && path.isAbsolute(item))) {
              throw new Error('请选择要导入的本机文件夹或书籍。');
            }
            const mode = input.mode === 'link' ? 'link' : 'copy';
            const result = await importer.start(roots, mode, update => {
              if (!closing && clients.size) broadcast('library-import', update);
            });
            let watch = false, watchError = '';
            if (input.watch === true && roots.length === 1) {
              try { await libraryWatch.add({ path: roots[0], mode }); watch = true; }
              catch (error) { watchError = String(error?.message || '无法标记为监视目录').slice(0, 300); }
            }
            return json(res, 200, { ...result, watch, watchError });
          }
          case '/api/library/layout': {
            if (!bookLayouts.has(input.layout)) throw new Error('请选择封面、网格或列表');
            const { libraryLayout } = await saveAppearance({ libraryLayout: input.layout });
            return json(res, 200, { layout: libraryLayout });
          }
          case '/api/search/layout': {
            if (!bookLayouts.has(input.layout)) throw new Error('请选择封面、网格或列表');
            const { searchLayout } = await saveAppearance({ searchLayout: input.layout });
            return json(res, 200, { layout: searchLayout });
          }
          case '/api/transfers/settings': return json(res, 200, await transfers.save(input));
          case '/api/transfers/test': return json(res, 200, await transfers.test(input));
          case '/api/transfers/book': return json(res, 200, await transfers.preview(input));
          case '/api/transfers/send': return json(res, 200, await transfers.send(input));
          case '/api/transfers/confirm': return json(res, 200, await transfers.confirmImport(input.id));
          case '/api/webdav/settings': return json(res, 200, await webdav.save(input));
          case '/api/webdav/test': return json(res, 200, await webdav.test(input));
          case '/api/webdav/list': return json(res, 200, await webdav.list(input));
          case '/api/webdav/import': return json(res, 202, await webdav.enqueue('import', input));
          case '/api/webdav/upload': return json(res, 202, await webdav.enqueue('upload', input));
          case '/api/webdav/retry': return json(res, 202, await webdav.enqueue('retry', input));
          case '/api/webdav/control': return json(res, 200, await webdav.control(input));
          case '/api/webdav/policy': return json(res, 200, await webdav.savePolicy(input));
          case '/api/webdav/compare': return json(res, 200, await webdav.compare());
          case '/api/webdav/apply': return json(res, 202, await webdav.apply(input));
          case '/api/webdav/reader-sync': return json(res, 200, await webdav.syncReading());
          case '/api/calibreno-handoff/send': return json(res, 200, await calibreNoHandoff.send(input));
          case '/api/ai/settings': return json(res, 200, await aiSettings.save(input));
          case '/api/ai/preference': return json(res, 200, await conversions.savePdfAiPreference(input));
          case '/api/ai/test': return json(res, 200, await aiSettings.test({ signal: aiRequest.signal, draft: input.draft }));
          case '/api/mcp/settings': return json(res, 200, await mcp.save(input));
          case '/api/mcp/activity/clear': return json(res, 200, mcp.clearActivity());
          case '/api/mcp/test': return json(res, 200, await mcp.test(aiRequest.signal));
          case '/api/jupiter/model/download': return json(res, 202, await jupiterModel.download());
          case '/api/jupiter/model/pause': return json(res, 200, await jupiterModel.pause());
          case '/api/jupiter/model/enabled': return json(res, 200, await jupiterModel.setEnabled(input));
          case '/api/jupiter/model/remove': return json(res, 200, await jupiterModel.remove());
          case '/api/jupiter/preview': return json(res, 202, await jupiterPreview.start(input));
          case '/api/jupiter/preview/cancel': return json(res, 200, await jupiterPreview.cancel(input));
          case '/api/conversions/start': return json(res, 200, await conversions.start(input));
          case '/api/conversions/batch': return json(res, 200, await conversions.startBatch(input));
          case '/api/conversions/corpus': return json(res, 200, await conversions.startCorpus(input));
          case '/api/conversions/cancel': return json(res, 200, await conversions.cancel(input));
          case '/api/conversions/pdf/rerun': return json(res, 200, await conversions.rerunPdfPage(input));
          case '/api/conversions/pdf/rerun-batch': return json(res, 200, await conversions.rerunPdfBatch(input));
          case '/api/conversions/pdf/enhance': return json(res, 200, await conversions.enhancePdfWithApi(input));
          case '/api/conversions/pdf/resume': return json(res, 200, await conversions.resumePdf(input));
          case '/api/conversions/pdf/relink': return json(res, 200, await conversions.relinkPdfSource(input));
          case '/api/search': {
            const query = String(input.query || '').trim();
            const filters = filtersFrom(input.filters);
            if (query.length > 300) throw new Error('请输入 1–300 字的书名、作者或 ISBN');
            if (!query && !filters.category) throw new Error('请输入 1–300 字的书名、作者或 ISBN，或选择一个书籍分类');
            if (matching?.running) throw new Error('书单正在匹配，请完成或停止匹配后搜索');
            const { pageUrl } = input;
            if (pageUrl !== undefined && (typeof pageUrl !== 'string' || !pageUrl || pageUrl.length > 8192)) {
              throw new Error('搜索分页链接无效');
            }
            const page = Number(input.page || 1);
            if (!Number.isSafeInteger(page) || page < 1 || (!pageUrl && page > 1000)) throw new Error('页码无效');
            if (res.destroyed) return;
            const controller = new AbortController();
            const abort = () => controller.abort();
            res.once('close', abort);
            try {
              const result = await searchSite(query, filters, page, { pageUrl, signal: controller.signal });
              if (!controller.signal.aborted) return json(res, 200, result);
            } catch (error) {
              if (controller.signal.aborted) return;
              if (error.needsUser) return json(res, 400, { error: error.message, code: error.code, needsUser: true });
              throw error;
            } finally {
              res.off('close', abort);
            }
            return;
          }
          case '/api/search/book-details': {
            if (res.destroyed) return;
            const controller = new AbortController();
            const abort = () => controller.abort();
            res.once('close', abort);
            try {
              const details = await provider.bookDetails(input.url, { signal: controller.signal });
              if (!controller.signal.aborted) return json(res, 200, { details });
            } catch (error) {
              if (!controller.signal.aborted) throw error;
            } finally {
              res.off('close', abort);
            }
            return;
          }
          case '/api/browser/session': {
            if (demo) return json(res, 200, { status: 'demo' });
            siteTrust.requireVerified(settings.site);
            if (accountCheckBusy() || settingsDependentRequests) return json(res, 200, { status: 'busy' });
            if (!provider.context && await probeSavedAccount() === 'unreachable') {
              return json(res, 200, { status: 'unreachable' });
            }
            return json(res, 200, { status: await accountSessionStatus() });
          }
          case '/api/login':
            siteTrust.requireVerified(settings.site);
            return json(res, 200, await provider.login());
          case '/api/browser/check':
            siteTrust.requireVerified(settings.site);
            return json(res, 200, await provider.inspectSession());
          case '/api/diagnostics': return json(res, 200, await checkEnvironment({
            settings, directory, demo, provider, siteVerified: siteTrust.inspect(settings.site).usable,
            busy: () => queue.busy || matching?.running || websiteBooklist?.running,
            failureStages: [
              ...(searchFailed ? ['search'] : []),
              ...queue.jobs.filter(job => job.status === 'failed').map(job => job.failureStage),
            ],
          }));
          case '/api/quota/check': {
            if (provider.active || provider.launching) throw new Error('浏览器正在处理任务，请稍后检查额度');
            return json(res, 200, await provider.checkDownloadQuota());
          }
          case '/api/quota-recovery': {
            await updateQuotaSettings(() => quotaRecoverySettings(input));
            return json(res, 200, { settings, quotaRecovery: quotaRecovery.snapshot() });
          }
          case '/api/quota-recovery/wait': {
            await updateQuotaSettings(async () => {
              if (!queue.paused || queue.busy || provider.active || provider.launching) throw new Error('请先暂停下载并等待当前操作结束');
              const version = queue.controlVersion;
              const options = quotaRecoverySettings({ quotaAutoResume: true, quotaCheckMinutes: input.quotaCheckMinutes ?? settings.quotaCheckMinutes });
              const result = await provider.checkDownloadQuota();
              if (result.available || !result.quota) throw new Error(result.available ? '网站额度已可用，请确认后直接继续下载' : result.message || '未读到明确额度，保持暂停');
              await queue.waitForQuotaRecovery(result.quota, version);
              return options;
            });
            return json(res, 200, { settings, queue: queue.snapshot() });
          }
          case '/api/account': {
            return json(res, 200, { account: await account.save({ email: input.email, password: input.password }) });
          }
          case '/api/account/clear': {
            return json(res, 200, { account: await account.clear() });
          }
          case '/api/account/login': {
            if (demo) return json(res, 200, { loggedIn: false, status: 'demo', message: '演示模式不需要登录' });
            siteTrust.requireVerified(settings.site);
            if (accountCheckBusy()) throw new Error('浏览器正在处理任务，请稍后再登录');
            const info = await account.loginInfo();
            if (!info.email || !info.password) throw new Error('请先在「账号与站点」保存 z站账号邮箱和密码');
            const result = await provider.signInWithSavedCredentials(info);
            return json(res, 200, { ...result, browserSession: provider.sessionStatus() });
          }
          case '/api/recommendations': {
            siteTrust.requireVerified(settings.site);
            return json(res, 200, await provider.recommendations({ force: input.refresh === true }));
          }
          case '/api/settings': {
            if (savingSettings || settingsDependentRequests) return json(res, 409, { error: '请等待当前操作结束后修改设置' });
            if (queue.busy || provider.active || matching?.running || websiteBooklist?.running || (provider.launching && !startupSessionTask)) throw new Error('请等待当前搜索、书单读取或下载结束后修改设置');
            if (queue.jobs.some(j => j.status === 'queued')) throw new Error('请先完成或取消待下载任务，再修改设置');
            savingSettings = true;
            try {
              const site = input.site === undefined ? settings.site : siteUrl(input.site);
              if (site !== settings.site) siteTrust.requireVerified(input.site);
              const browser = browserPreference(input.browser ?? settings.browser);
              const mode = browserMode(input.browserMode ?? settings.browserMode);
              const concurrency = downloadConcurrency(input.downloadConcurrency ?? settings.downloadConcurrency);
              const restoreSessionOnStart = input.restoreSessionOnStart ?? settings.restoreSessionOnStart;
              if (typeof restoreSessionOnStart !== 'boolean') throw new Error('请选择是否在启动时恢复登录会话');
              const downloadDirectory = await prepareDownloadDirectory(input.downloadDirectory ?? settings.downloadDirectory);
              await stopStartupSessionCheck();
              await provider.close();
              if (site !== settings.site) siteTrust.requireVerified(input.site);
              const updated = { ...settings, site, browser, browserMode: mode, restoreSessionOnStart, downloadDirectory, downloadConcurrency: concurrency };
              await atomicJson(configFile, updated);
              settings = updated; directory = downloadDirectory; queue.setDirectory(directory); queue.setConcurrency(concurrency);
              themedBooklists.clear();
              quotaRecovery.configure();
              return json(res, 200, { settings });
            } finally {
              savingSettings = false;
            }
          }
          case '/api/queue/add': {
            if (!Array.isArray(input.books) || !input.books.length || input.books.length > 200) throw new Error('每次请选择 1–200 本书');
            return json(res, 200, await addBooks(input.books.map(b => validateBook(b, settings.site))));
          }
          case '/api/queue/action': {
            if (!['pause', 'resume', 'clear', 'clear-selected', 'cancel', 'retry', 'batch-pause', 'batch-resume', 'batch-cancel', 'batch-delete', 'batch-delete-selected', 'batch-cancel-delete'].includes(input.action)) throw new Error('无效的队列操作');
            await queue.action(input.action, input.id, input.ids); return json(res, 200, queue.snapshot());
          }
          case '/api/shutdown': {
            res.once('finish', () => void close('api').then(() => onShutdown(), onShutdown));
            json(res, 200, { message: '正在安全退出，任务记录会保留。需要使用时请重新打开 BookNest。' });
            return;
          }
          case '/api/booklist/parse': return json(res, 200, { entries: parseBooklist(input.text || '') });
          case '/api/booklist/completion/read': return json(res, 200, await completions.markRead(input.id));
          case '/api/booklist/completion/settings': return json(res, 200, await completions.setSystemEnabled(input.enabled));
          case '/api/library/known': {
            if (!Array.isArray(input.books) || input.books.length > 200) throw new Error('每次最多查询 200 个版本');
            return json(res, 200, { books: await library.known(input.books) });
          }
          case '/api/booklist/import': {
            if (websiteBooklist?.running) throw new Error('已有网站书单正在读取');
            const url = validateBooklistUrl(input.url, settings.site);
            const job = { id: randomUUID(), url, title: '正在读取网站书单', running: true, complete: false, books: [], pages: 0, message: '正在打开书单页面…', createdAt: new Date().toISOString() };
            websiteBooklist = job;
            importController = new AbortController();
            importTask = importWebsiteBooklist(job, importController).catch(error => { job.running = false; job.error = error.message; broadcast('booklist', job); });
            return json(res, 200, job);
          }
          case '/api/booklist/import-stop': importController?.abort(); return json(res, 200, { message: '正在停止书单读取，已读取的书籍会保留' });
          case '/api/booklist/download': {
            if (!websiteBooklist || websiteBooklist.running) throw new Error('请先读取书单，或停止读取后再下载');
            if (input.booklistId !== websiteBooklist.id) throw new Error('书单已更新，请刷新页面后重试');
            const ids = input.ids;
            if (!Array.isArray(ids) || !ids.length || ids.length > 5000) throw new Error('请选择要下载的书籍');
            const selected = new Set(ids);
            const books = websiteBooklist.books.filter(book => selected.has(book.id)).map(book => validateBook(book, settings.site));
            if (!books.length || books.length !== selected.size) throw new Error('部分书籍不属于当前书单，请重新选择');
            const result = await addBooks(books, { id: websiteBooklist.id, title: websiteBooklist.title, url: websiteBooklist.url, createdAt: websiteBooklist.createdAt });
            return json(res, 200, result);
          }
          case '/api/booklist/match': {
            if (matching?.running) throw new Error('已有书单正在匹配');
            const entries = parseBooklist(input.text || '').map(e => ({ ...e, status: 'pending', candidates: [] }));
            matching = { id: randomUUID(), running: true, cancelled: false, done: 0, filters: filtersFrom(input.filters), entries, createdAt: new Date().toISOString() };
            matchingTask = runMatching(matching).catch(e => { matching.error = e.message; matching.running = false; });
            return json(res, 200, matching);
          }
          case '/api/booklist/match-download': {
            if (!matching || matching.running || matching.id !== input.matchId) throw new Error('请先完成或停止当前书单匹配');
            if (!Array.isArray(input.books) || !input.books.length || input.books.length > 1600) throw new Error('每次请选择 1–1600 个版本');
            const candidates = new Map(matching.entries.flatMap(entry => (entry.candidates || []).map(book => [book.url, book])));
            const selected = [...new Set(input.books.map(book => book?.url))];
            if (selected.some(url => !candidates.has(url))) throw new Error('部分版本不属于当前书单');
            const books = selected.map(url => validateBook(candidates.get(url), settings.site));
            return json(res, 200, await addBooks(books, { id: matching.id, title: '本地导入书单', createdAt: matching.createdAt }));
          }
          case '/api/booklist/stop': if (matching) matching.cancelled = true; return json(res, 200, { message: '当前搜索结束后停止匹配' });
          case '/api/booklists/search': {
            siteTrust.requireVerified(settings.site);
            const params = booklistSearchQuery({ query: input.query, order: input.order, language: input.language, page: input.page });
            const cacheKey = JSON.stringify([params.query, params.order, params.language, params.page]);
            if (input.refresh !== true) {
              const cached = await booklistCache.getSearch(cacheKey);
              if (cached) return json(res, 200, { ...cached, cached: true });
            }
            const result = await provider.searchBooklists(params);
            await booklistCache.setSearch(cacheKey, result);
            return json(res, 200, result);
          }
          case '/api/booklists/books': {
            siteTrust.requireVerified(settings.site);
            const entry = input.statusOnly === true
              ? await cachedThemedBooklist(parseBooklistUrl(input.url, settings.site).url)
              : await readThemedBooklist(input.url, { force: input.refresh === true });
            if (!entry) throw new Error('书单缓存已失效，请重新打开书单');
            const sameFormatOnly = input.sameFormatOnly === true;
            const books = await annotateThemedBooks(entry.books, { sameFormatOnly });
            const owned = books.filter(book => book.owned).length;
            return json(res, 200, {
              booklist: {
                url: entry.url, id: entry.id, title: entry.title, author: entry.author, description: entry.description,
                total: books.length, owned, downloadable: books.length - owned, pages: entry.pages,
                sourceTotal: entry.sourceTotal, warning: entry.warning, sameFormatOnly,
              },
              books,
            });
          }
          case '/api/booklists/download': {
            siteTrust.requireVerified(settings.site);
            const entry = await readThemedBooklist(input.url);
            if (input.ids !== undefined && (!Array.isArray(input.ids) || input.ids.length > 5000)) throw new Error('请选择要下载的书籍');
            const requested = Array.isArray(input.ids) ? new Set(input.ids.filter(id => typeof id === 'string')) : null;
            if (requested && !requested.size) throw new Error('请选择要下载的书籍');
            const selected = entry.books.filter(book => !requested || requested.has(book.id));
            if (!selected.length) throw new Error('所选书籍不在当前书单中，请重新打开书单');
            // 自动判断本书库是否已有：同一版本（/book/<id>）或书名/文件名关键词重合均视为已有；
            // 默认从下载序列剔除，只有用户显式指定 ids 且 force=true 时才允许重新下载。
            const sameFormatOnly = input.sameFormatOnly === true;
            const force = input.force === true;
            if (force && !requested) throw new Error('请指定要重新下载的书籍');
            const owned = await library.owned(selected, { anyFormat: !sameFormatOnly });
            const pending = force ? selected : selected.filter(book => !owned.has(book.url));
            const skippedLibrary = selected.length - pending.length;
            const skippedByName = force ? 0 : selected.filter(book => owned.get(book.url)?.matchedBy === 'name').length;
            if (!pending.length) {
              return json(res, 200, { added: 0, skipped: 0, reused: 0, skippedLibrary, skippedByName, total: selected.length, sameFormatOnly, message: `所选 ${selected.length} 本已全部在书库中${sameFormatOnly ? '（按同格式匹配）' : ''}，已从下载序列中剔除` });
            }
            const books = pending.map(book => validateBook(book, settings.site));
            const result = await addBooks(books, { id: `themed-${entry.id}-${randomUUID().slice(0, 8)}`, title: entry.title, url: entry.url, createdAt: new Date().toISOString() }, {}, { redownload: force });
            return json(res, 200, { ...result, skippedLibrary, skippedByName, total: selected.length, sameFormatOnly, ...(force ? { forced: pending.length } : {}), skippedQueue: Math.max(0, pending.length - result.added - (result.reused || 0)) });
          }
        }
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/library/covers/')) {
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const cover = await library.cover(decodeURIComponent(url.pathname.slice('/api/library/covers/'.length)), controller.signal);
        if (controller.signal.aborted) return;
        if (!cover) return json(res, 404, { error: '暂无书籍封面' });
        if (cover.source) {
          // Let Chromium load the original image under the same rules as search thumbnails.
          res.writeHead(302, { Location: cover.source, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        const cacheControl = url.searchParams.get('v') === cover.version ? 'private, max-age=86400' : 'no-cache';
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': cover.image.length, 'Cache-Control': cacheControl });
        res.end(cover.image);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/vendor/pdfjs/')) {
        // 离线 PDF 阅读运行时（pdfjs-dist）：仅允许读取白名单目录内的静态文件
        let relative = '';
        try { relative = decodeURIComponent(url.pathname.slice('/vendor/pdfjs/'.length)); } catch { relative = ''; }
        if (!relative || relative.includes('..') || relative.includes('\\') || !/^[A-Za-z0-9._/-]+$/.test(relative)) return json(res, 404, { error: '未找到请求的资源' });
        const vendorFile = path.join(root, 'public', 'vendor', 'pdfjs', relative);
        const vendorRoot = path.join(root, 'public', 'vendor', 'pdfjs');
        if (!vendorFile.startsWith(vendorRoot + path.sep)) return json(res, 404, { error: '未找到请求的资源' });
        const extension = path.extname(relative).toLowerCase();
        const vendorTypes = {
          '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
          '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.icc': 'application/octet-stream',
          '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
        };
        const vendorType = vendorTypes[extension] ?? (path.basename(relative).startsWith('LICENSE') ? 'text/plain; charset=utf-8' : '');
        if (!vendorType) return json(res, 404, { error: '未找到请求的资源' });
        try {
          const content = await readFile(vendorFile);
          res.writeHead(200, { 'Content-Type': vendorType, 'Cache-Control': 'public, max-age=86400' });
          res.end(content);
        } catch (error) {
          if (error?.code === 'ENOENT' || error?.code === 'EISDIR') return json(res, 404, { error: '未找到请求的资源' });
          throw error;
        }
        return;
      }
      const comicRoute = /^\/api\/library\/comic\/([^/]+)\/(\d{1,5})$/.exec(url.pathname);
      if (req.method === 'GET' && comicRoute) {
        const comicId = decodeURIComponent(comicRoute[1]);
        const source = await library.readerSource(comicId);
        if (!source || !['CBZ', 'CBR'].includes(source.format)) return json(res, 404, { error: '找不到这本漫画' });
        let page = null;
        try { page = await readComicPage(source, Number(comicRoute[2])); } catch { page = null; }
        if (!page) return json(res, 404, { error: '找不到这一页' });
        res.writeHead(200, { 'Content-Type': page.contentType, 'Content-Length': page.data.length, 'Cache-Control': 'private, max-age=3600' });
        res.end(page.data);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/library/files/')) {
        const fileId = decodeURIComponent(url.pathname.slice('/api/library/files/'.length));
        if (url.searchParams.get('inline') === '1') {
          const source = await library.readerSource(fileId);
          if (!source || source.format !== 'PDF') return json(res, 404, { error: '文件不存在或不支持内嵌查看' });
          const info = await stat(source.path);
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': info.size, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(source.filename)}`, 'Cache-Control': 'no-store' });
          await pipeline(createReadStream(source.path), res);
          return;
        }
        const entry = await library.resolve(fileId);
        if (!entry) return json(res, 404, { error: '本地书籍文件不存在' });
        const info = await stat(entry.file);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': info.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.filename)}` });
        await pipeline(createReadStream(entry.file), res);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/files/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/files/'.length));
        const job = queue.jobs.find(j => j.id === id && j.status === 'completed');
        const file = queue.filePath(job);
        if (!file) return json(res, 404, { error: '文件不存在' });
        const info = await stat(file);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': info.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.filename)}` });
        await pipeline(createReadStream(file), res); return;
      }
      if (req.method === 'GET' && rendererAssets[url.pathname]) {
        const [file, type] = rendererAssets[url.pathname];
        const content = await readFile(path.join(root, 'public', file));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': url.pathname === '/' ? 'no-store' : 'no-cache' });
        res.end(url.pathname === '/' && appearanceStore.current().theme === 'dark'
          ? content.toString('utf8').replace('<html lang="zh-CN" data-theme="light">', '<html lang="zh-CN" data-theme="dark">')
          : content);
        return;
      }
      json(res, 404, { error: '未找到请求的资源' });
    } catch (e) { if (!res.headersSent) json(res, e.code === 'ENOENT' ? 404 : 400, { error: e.message }); else res.destroy(); }
    finally { if (usesSettings) settingsDependentRequests--; }
  }
  const server = http.createServer((req, res) => {
    const request = handleRequest(req, res);
    requests.add(request);
    void request.then(() => requests.delete(request), error => {
      requests.delete(request);
      res.destroy(error);
    });
  });
  server.requestTimeout = 180000;
  // 避免 Node 默认 5 秒空闲回收与浏览器连接池复用发生竞态，导致偶发 Failed to fetch 误判断线。
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  let started;
  try {
    started = await startLocalServer(server, { port, directory, demo, workspace: root, profile });
    port = started.port;
    origin = `http://127.0.0.1:${port}`;
    diagnostics.record(started.reused ? 'reused' : 'ready', { port });
  } catch (error) {
    diagnostics.record('startup_failed', { code: error.code });
    diagnostics.close();
    throw error;
  }
  if (started.reused) diagnostics.close();
  else {
    await mcp.start(origin);
    quotaRecovery.start();
    webdav.trigger('startup');
    if (!demo && settings.restoreSessionOnStart && siteTrust.inspect(settings.site).usable
        && (hasSavedSettings || (await stat(path.join(dataDir, 'browser-profile-chrome')).catch(() => null))?.isDirectory())
        && !accountCheckBusy() && !settingsDependentRequests) {
      probeSavedAccount();
    }
  }

  async function shutdown(reason) {
    if (started.reused) return;
    diagnostics.record('shutdown_requested', { reason });
    try {
      queue.closing = true;
      queue.paused = true;
      if (matching) matching.cancelled = true;
      importController?.abort();
      aiRequest.abort();
      mcpDownloads.close();
      clearTimeout(queueEventTimer);
      for (const client of clients.keys()) client.end();
      const stopped = new Promise(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      // Abort transfers before closing their browser and before joining the requests waiting on it.
      const queueStopped = queue.close();
      const browserStopped = provider.close({ shutdown: true });
      const results = await Promise.allSettled([queueStopped, browserStopped, quotaRecovery.close(), transfers.close(),
        calibreNoHandoff.close(), webdav.close(), importer.close(), libraryWatch.close(), uploadImport.cleanup(), conversions.close(), mcp.close(),
        jupiterPreview.close(), jupiterModel.close(), jupiterRuntime.close(), stopStartupSessionCheck(),
        importTask, matchingTask, ...requests, stopped]);
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (failures.length) throw new AggregateError(failures, '未能安全关闭全部下载服务');
      diagnostics.record('shutdown_complete');
    } catch (error) {
      diagnostics.record('shutdown_failed', { code: error.code });
      throw error;
    } finally {
      diagnostics.close();
    }
  }
  function close(reason = 'host') {
    closing ??= Promise.resolve().then(() => shutdown(reason));
    return closing;
  }
  return {
    origin, reused: started.reused, get directory() { return directory; }, networkMessage: downloadNetwork.message, close, findCompletedFile,
    resolveLibraryFile: id => library.resolve(id),
    importLibraryBooks: importer.start,
    cancelLibraryImport: importer.cancel,
    removeLibraryBooks,
    async markLibraryOpened(id) { await library.markOpened(id); libraryChanged(); },
    getCalibreNoHandoffDirectory: id => calibreNoHandoff.getDirectory(id),
    setCalibreNoHandoffDirectory: directory => calibreNoHandoff.setDirectory(directory),
    selectLocalConversionFile: file => conversions.selectLocalFile(file),
    selectExportDirectory: directory => conversions.selectExportDirectory(directory),
    account: () => account.snapshot(),
    accountLoginInfo: () => account.loginInfo(),
    currentSite: () => settings.site,
    importSiteCookies: cookies => provider.importSiteCookies(cookies),
    resolveExportDirectory: id => conversions.openableExportDirectory(id),
    booxTransferPage: () => transfers.booxPage(),
    async relinkLibraryFile(id, file) {
      const linked = await library.relink(id, file);
      if (linked && clients.size && !closing) broadcast('library', {});
      return linked;
    },
    isWorking: () => Boolean(queue.busy || provider.active || provider.launching || matching?.running || websiteBooklist?.running
      || importer.isWorking() || webdav.isWorking() || conversions.isWorking() || jupiterPreview.isWorking() || jupiterModel.isWorking() || requests.size),
  };
}

async function runCli() {
  const demo = process.argv.includes('--demo');
  const port = Number(process.env.PORT || 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535');
  const exit = error => {
    if (error) console.error('Failed to finish safe shutdown:', error.message);
    process.exit(error ? 1 : 0);
  };
  const service = await startLibrary({ demo, port, onShutdown: exit });
  if (service.reused) console.log(`\n  BookNest 已在运行，直接使用现有服务：${service.origin}\n`);
  else console.log(`\n  BookNest${demo ? ' · 演示模式' : ''}\n  ${service.origin}\n  下载目录: ${service.directory}\n  ${service.networkMessage}\n  按 Ctrl+C 停止\n`);
  if (process.env.OPEN_BROWSER === '1') openBrowser(service.origin);
  if (!service.reused) {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void service.close(signal).then(() => exit(), exit));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await runCli(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
