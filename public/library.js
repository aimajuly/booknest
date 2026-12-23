import { bindBookMenus, icon, moreButton } from './ui-controls.js';
import { openReader } from './reader.js';
import { conversionOutputFormat, openConversion, supportsBookExport } from './conversion.js';
import { sendToCalibreNo, supportsCalibreNoHandoff } from './calibreno-handoff.js';
import { uploadToWebdav } from './webdav.js';
import { clearSelection, installLibraryTools, libraryFilters, openRemoveDialog, openTagEditor, renderChoices, updateLanguages } from './library-tools.js';
import { confirmAction } from './confirm-dialog.js';

const libraryView = document.querySelector('#view-library');
const searchForm = document.querySelector('#local-library-search');
const queryField = document.querySelector('#local-library-query');
const formatField = document.querySelector('#local-library-format');
const status = document.querySelector('#local-library-notice');
const results = document.querySelector('#local-library-results');
const title = document.querySelector('#local-library-count');
const pagination = document.querySelector('#local-library-pagination');
const pageLabel = document.querySelector('#local-library-page');
const previous = document.querySelector('#local-library-previous');
const next = document.querySelector('#local-library-next');
const refresh = document.querySelector('#local-library-refresh');
const retryButton = document.querySelector('#local-library-retry');
const layoutButtons = [...libraryView.querySelectorAll('[data-library-layout]')];
const bookDialog = document.querySelector('#library-book-dialog');
const bookDetails = document.querySelector('#library-book-details');
const bookNotice = document.querySelector('#library-book-notice');
const showTitlesToggle = document.querySelector('#library-show-titles');
const quickButtons = [...libraryView.querySelectorAll('[data-library-quick]')];
const shelfSelect = document.querySelector('#library-shelf-select');
const shelfSave = document.querySelector('#library-shelf-save');
const shelfDelete = document.querySelector('#library-shelf-delete');
const shelfDialog = document.querySelector('#library-shelf-dialog');
const shelfName = document.querySelector('#library-shelf-name');
const shelfConfirm = document.querySelector('#library-shelf-confirm');
const shelfCancel = document.querySelector('#library-shelf-cancel');
const shelfNoticeEl = document.querySelector('#library-shelf-notice');
const metadataDialog = document.querySelector('#library-metadata-dialog');
const metadataForm = document.querySelector('#library-metadata-form');
const metadataNoticeEl = document.querySelector('#library-metadata-notice');
const metadataInputs = {
  title: document.querySelector('#library-metadata-title-input'),
  author: document.querySelector('#library-metadata-author'),
  series: document.querySelector('#library-metadata-series'),
  seriesIndex: document.querySelector('#library-metadata-series-index'),
  publisher: document.querySelector('#library-metadata-publisher'),
  year: document.querySelector('#library-metadata-year'),
  language: document.querySelector('#library-metadata-language'),
  isbn: document.querySelector('#library-metadata-isbn'),
  description: document.querySelector('#library-metadata-description'),
};
const QUICK_VALUES = new Set(['', 'unread', 'reading', 'done', 'favorite']);
let shelves = [], applyingShelf = false, metadataBook = null;
const READABLE_FORMATS = new Set(['EPUB', 'TXT', 'FB2', 'CBZ', 'CBR', 'DEMO', 'PDF']);
const canRead = item => item?.availability === 'available' && READABLE_FORMATS.has(item.format);
// MOBI / AZW3 可在点击阅读时自动转换为 EPUB 再打开
const AUTO_CONVERT_FORMATS = new Set(['MOBI', 'AZW3']);
const canAutoConvert = item => item?.availability === 'available' && AUTO_CONVERT_FORMATS.has(item.format);
const canOpenReader = item => canRead(item) || canAutoConvert(item);
const autoConverting = new Map();

function randomRequestId() {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto?.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function conversionApi(action = '', body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: JSON.stringify(body),
  };
  const response = await fetch('/api/conversions' + action, options);
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data) throw new Error(data?.error || '转换服务暂时不可用，请稍后重试');
  return data;
}

async function waitForConversionJob(jobId, book, target) {
  const started = Date.now();
  while (Date.now() - started < 180_000) {
    await new Promise(resolve => setTimeout(resolve, 800));
    const snapshot = await conversionApi(`?job=${encodeURIComponent(jobId)}`);
    const job = snapshot.jobs?.find(entry => entry.id === jobId);
    if (!job) throw new Error('找不到转换任务，请稍后重试');
    if (job.status === 'completed') {
      if (job.resultLibraryId) return job.resultLibraryId;
      const listed = await fetch('/api/library?' + new URLSearchParams({ query: book.title, format: 'EPUB' })).then(response => response.json()).catch(() => null);
      const derived = listed?.items?.find(entry => entry.derivedFrom === book.id);
      if (derived) return derived.id;
      throw new Error('转换已完成，但没有找到生成的 EPUB 文件');
    }
    if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error || '转换未完成，请重试');
    if (target && (job.status === 'queued' || job.status === 'running')) {
      notice(`正在把《${book.title}》转换为 EPUB…（${job.status === 'queued' ? '排队中' : '转换中'}）`, false, target);
    }
  }
  throw new Error('转换等待超时，可在「转换与导出」中查看进度');
}

// 统一阅读入口：可直接阅读的格式立即打开；MOBI / AZW3 先自动转换成 EPUB 再打开
async function openBookForReading(book, trigger, { target = status, noteId = '', location = null } = {}) {
  if (canRead(book)) {
    openReader(book.id, { trigger: trigger || null, noteId, location });
    return;
  }
  if (!canAutoConvert(book)) {
    notice('这本书暂不支持应用内阅读，可在详情中打开文件或转换为 EPUB / TXT 后阅读。', true, target);
    return;
  }
  if (autoConverting.has(book.id)) {
    notice(`正在转换《${book.title}》，完成后会自动打开…`, false, target);
    return;
  }
  const task = (async () => {
    try {
      notice(`正在检查《${book.title}》是否已有可用的 EPUB 版本…`, false, target);
      let resultId = '';
      const snapshot = await conversionApi('');
      const finished = snapshot.jobs?.find(job => job.sourceLibraryId === book.id && job.format === 'EPUB' && job.status === 'completed' && job.resultLibraryId);
      if (finished?.resultLibraryId) resultId = finished.resultLibraryId;
      if (!resultId) {
        notice(`正在把《${book.title}》转换为 EPUB，完成后自动打开…`, false, target);
        const started = await conversionApi('/start', { libraryId: book.id, format: 'EPUB', requestId: randomRequestId() });
        resultId = await waitForConversionJob(started.job.id, book, target);
      }
      await loadLibrary(page);
      notice(`《${book.title}》的 EPUB 版本已准备好，正在打开…`, false, target);
      openReader(resultId, { trigger: trigger || null, noteId, location });
    } catch (error) {
      const message = error?.message || '转换失败';
      const hint = /其他阅读器|转换…/.test(message) ? '' : ' 可在书籍详情中点击「转换…」重试，或打开原文件使用其他阅读器。';
      notice(message + hint, true, target);
    } finally {
      autoConverting.delete(book.id);
    }
  })();
  autoConverting.set(book.id, task);
}

const labels = {
  missing: '文件未找到',
  unreadable: '暂时无法读取',
  invalid: '文件格式待核对',
};
const languages = { chinese: '中文', english: '英语', japanese: '日语', french: '法语', german: '德语', spanish: '西班牙语' };
const libraryDates = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, mark => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[mark]);
let request, updateTimer, page = 1, pageCount = 1, requestedPage = 1, pendingDetailClick = null;
let quickFilter = '';
let showTitles = false;
try { showTitles = localStorage.getItem('booknest.libraryShowTitles') === '1'; } catch { /* ignore */ }
let criteria = { query: '', format: '' };
let items = [], layout = 'cover', savedLayout, layoutRevision = 0, layoutWrites = Promise.resolve();
let detailBook, detailTrigger;

function notice(message, error = false, target = status) {
  delete target.dataset.webdav;
  target.textContent = message || '';
  target.hidden = !message;
  target.classList.toggle('danger', error);
}

function formatLabel(item) {
  const label = item.format === 'DEMO' ? '演示' : (item.format || '未知');
  if (item.source === 'webdav') return label + ' · WebDAV';
  return item.derivedFrom || item.converted ? label + ' · 转换版' : label;
}

function metadata(item) {
  return [item.author, item.year, item.languageLabel || languages[item.language] || item.language].filter(Boolean).map(escapeHtml).join(' · ');
}

function libraryInfo(item) {
  const origin = { local: item.mode === 'link' ? '本地关联' : '本地导入', download: '网站下载', webdav: 'WebDAV', conversion: '转换生成' };
  const size = item.bytes && (item.bytes < 1024 ? item.bytes + ' B' : item.bytes < 1048576
    ? Math.ceil(item.bytes / 1024) + ' KB' : (item.bytes / 1048576).toFixed(1) + ' MB');
  const state = { synced: '上次核对一致', changed: '本地有变化', pending: '同步队列中', failed: '同步失败' };
  return [origin[item.source], size, state[item.syncStatus]].filter(Boolean).join(' · ');
}

function coverArt(item) {
  const endpoint = '/api/library/covers/' + encodeURIComponent(item.id);
  const cover = typeof item.cover === 'string' && (item.cover === endpoint || item.cover.startsWith(endpoint + '?'))
    ? `<img class="library-cover-image" src="${escapeHtml(item.cover)}" alt="" loading="lazy" decoding="async">` : '';
  const tone = [...item.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4;
  return `<span class="library-cover-art library-cover-tone-${tone}" aria-hidden="true">
    <span class="library-cover-placeholder">${escapeHtml(item.title)}</span>${cover}</span>`;
}

const readingStatusLabels = { unread: '未读', reading: '阅读中', done: '已读' };
const readingStatusValues = ['unread', 'reading', 'done'];
function readingStatusOf(item) {
  const status = item?.reading?.status || 'unread';
  return readingStatusLabels[status] ? status : 'unread';
}
function readingBadge(item, { compact = false } = {}) {
  const info = item?.reading;
  const status = readingStatusOf(item);
  const percent = Math.max(1, Math.round((info?.percent || 0) * 100));
  const text = !compact && status === 'reading' && info?.hasProgress ? `阅读中 ${percent}%` : readingStatusLabels[status];
  return `<span class="reading-badge" data-reading="${status}">${escapeHtml(text)}</span>`;
}
function readingText(item) {
  const info = item?.reading;
  const status = readingStatusOf(item);
  if (!info?.hasProgress) return `${readingStatusLabels[status]} · 尚未开始阅读`;
  return `${readingStatusLabels[status]} · 已读至 ${Math.max(1, Math.round((info.percent || 0) * 100))}%`;
}
function favoriteButton(item) {
  const favorite = item?.reading?.favorite === true;
  const title = escapeHtml(item.title);
  return `<button type="button" class="library-favorite-button icon-button" data-library-action="favorite" aria-pressed="${favorite}" aria-label="${favorite ? '取消收藏' : '收藏'}《${title}》" title="${favorite ? '取消收藏' : '收藏'}">${icon('star')}</button>`;
}
function tagsRow(item) {
  const tags = item?.reading?.tags || [];
  return `<div class="library-tags-row" role="group" aria-label="标签与书架">
    <span class="library-reading-label">标签 / 书架</span>
    ${tags.length ? tags.map(tag => `<button type="button" class="library-tag-chip" data-library-tag="${escapeHtml(tag)}" title="筛选标签「${escapeHtml(tag)}」">${escapeHtml(tag)}</button>`).join('') : '<span class="library-tags-empty">未添加标签</span>'}
    <button type="button" class="text-button" data-library-action="edit-tags">编辑标签</button>
  </div>`;
}

function readingControls(item) {
  const current = readingStatusOf(item);
  const buttons = readingStatusValues.map(value =>
    `<button type="button" class="button small" data-reading-status="${value}" aria-pressed="${current === value}">${readingStatusLabels[value]}</button>`).join('');
  const favorite = item?.reading?.favorite === true;
  return `<div class="library-reading-row" role="group" aria-label="阅读分类与收藏">
    <span class="library-reading-label">阅读分类</span>${buttons}
    <button type="button" class="button small library-favorite-toggle" data-library-action="favorite" aria-pressed="${favorite}">${icon('star')}${favorite ? '已收藏' : '收藏'}</button>
    <span class="library-reading-summary" id="library-reading-summary">${escapeHtml(readingText(item))}</span></div>`;
}

function coverButton(item) {
  const title = escapeHtml(item.title);
  return `<button type="button" class="library-cover-open" data-library-action="details" aria-expanded="false" aria-controls="library-book-dialog"
    aria-label="查看《${title}》" title="${title}">${coverArt(item)}</button>`;
}

function bookActions(item) {
  const bridge = window.desktopLibrary;
  const actions = [{ action: 'details', label: '查看详情', icon: 'bookopen' }];
  if (item.availability === 'available') {
    if (canOpenReader(item)) {
      const label = canRead(item)
        ? (item.reading?.status === 'reading' && item.reading?.hasProgress ? '继续阅读' : '阅读')
        : '转换后阅读';
      actions.push({ action: 'read', label, icon: 'bookopen', compact: true });
    }
    actions.push(bridge?.openLibraryFile
      ? { action: 'open', label: '打开文件', icon: 'bookopen', compact: true }
      : { action: 'save', label: '保存副本', icon: 'download', compact: true });
    actions.push({ action: 'transfer', label: '发送到…', icon: 'send', compact: true });
    if (item.format !== 'DEMO') actions.push({ action: 'webdav', label: '上传到 WebDAV', icon: 'upload' });
    if (supportsCalibreNoHandoff(item.format)) actions.push({ action: 'calibreno', label: '送到 CalibreNo', icon: 'send' });
    if (conversionOutputFormat(item.format)) actions.push({ action: 'convert', label: '转换…', icon: 'replace' });
    if (supportsBookExport(item.format)) actions.push({ action: 'export', label: '导出…', icon: 'upload' });
    if (bridge?.revealLibraryFile) actions.push({ action: 'reveal', label: '打开所在目录', icon: 'folder' });
  } else if (item.canRelink && bridge?.relinkLibraryFile) {
    actions.push({ action: 'relink', label: '重新关联', icon: 'folder', compact: true });
  }
  const favorite = item.reading?.favorite === true;
  actions.push({ action: 'favorite', label: favorite ? '取消收藏' : '收藏', icon: 'star', menuOnly: true });
  for (const value of readingStatusValues) {
    actions.push({ action: 'status:' + value, label: `标为${readingStatusLabels[value]}`, icon: value === 'done' ? 'checkcircle' : 'bookopen', menuOnly: true });
  }
  actions.push({ action: 'edit-tags', label: '编辑标签', icon: 'bookmark', menuOnly: true });
  actions.push({ action: 'edit-metadata', label: '编辑信息', icon: 'file' });
  actions.push({ action: 'remove', label: '移出书库…', icon: 'trash' });
  return actions;
}

function fileActions(item, compact = false) {
  const actions = bookActions(item).filter(entry => compact ? (entry.compact && !entry.menuOnly) : (entry.action !== 'details' && !entry.menuOnly));
  const buttons = actions.map(({ action, label, icon: symbol }) => {
    if (action === 'save') return `<a class="button small" href="/api/library/files/${encodeURIComponent(item.id)}">${label}</a>`;
    const attribute = action === 'transfer' ? `data-transfer-library="${escapeHtml(item.id)}"` : `data-library-action="${action}"`;
    const dialogAttrs = action === 'details' ? ' aria-expanded="false" aria-controls="library-book-dialog"' : '';
    return `<button type="button" class="${action === 'remove' ? 'button small danger-text' : 'button small'}" ${attribute}${dialogAttrs}>${compact ? '' : icon(symbol)}${label}</button>`;
  });
  return buttons.length ? '<div class="library-actions">' + buttons.join('') + '</div>' : '';
}

function bookMenu(item) {
  return moreButton('《' + escapeHtml(item.title) + '》的更多操作');
}

function availability(item) {
  const unavailable = labels[item.availability];
  return unavailable ? `<p class="library-unavailable">${unavailable}</p>` : '';
}

function bookHeading(item) {
  const title = escapeHtml(item.title);
  return `<h3 title="${title}">${title}</h3>`;
}

function bookTime(value, estimated = false) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return '未记录';
  return `<time datetime="${new Date(time).toISOString()}">${libraryDates.format(time)}</time>${estimated ? '（约）' : ''}`;
}

function row(item) {
  const details = metadata(item);
  const filename = escapeHtml(item.filename);
  return `<article class="library-row" data-library-id="${escapeHtml(item.id)}">
    ${coverButton(item)}<div class="library-book">${bookHeading(item)}
    ${details ? `<p title="${details}">${details}</p>` : ''}<p title="${filename}">${filename}</p>
    <p>${escapeHtml(libraryInfo(item))}</p>
    <dl class="library-book-dates">
      <div><dt>添加时间</dt><dd>${bookTime(item.addedAt, item.addedAtEstimated)}</dd></div>
      <div><dt>下载时间</dt><dd>${bookTime(item.downloadedAt)}</dd></div>
    </dl>${availability(item)}</div>
    ${readingBadge(item)}${favoriteButton(item)}<span class="format-tag" data-format="${escapeHtml(item.format)}">${escapeHtml(formatLabel(item))}</span>${fileActions(item, true)}${bookMenu(item)}</article>`;
}

function gridCard(item) {
  const author = escapeHtml(item.author);
  return `<article class="library-grid-card" data-library-id="${escapeHtml(item.id)}">
    <div class="library-cover-wrap">${coverButton(item)}${favoriteButton(item)}</div><div class="library-book">${bookHeading(item)}
    ${author ? `<p title="${author}">${author}</p>` : ''}${availability(item)}</div>
    <div class="library-meta">${readingBadge(item)}<span class="format-tag" data-format="${escapeHtml(item.format)}">${escapeHtml(formatLabel(item))}</span></div>${fileActions(item, true) || '<div class="library-actions"></div>'}${bookMenu(item)}</article>`;
}

function coverTile(item) {
  return `<div class="library-cover-tile" data-library-id="${escapeHtml(item.id)}"><div class="library-cover-wrap">${coverButton(item)}${favoriteButton(item)}</div>${readingBadge(item, { compact: true })}${bookMenu(item)}<p class="library-tile-title">${escapeHtml(item.title)}</p></div>`;
}

const layouts = { cover: coverTile, grid: gridCard, list: row };

function renderBooks() {
  const emptyMessage = ['query', 'format', 'source', 'version', 'language', 'availability', 'syncStatus', 'reading', 'favorite', 'tag', 'author', 'series'].some(key => criteria[key])
    ? '没有符合条件的书籍' : '下载或导入的书籍会显示在这里';
  results.dataset.display = layout;
  results.classList.toggle('show-titles', showTitles);
  if (showTitlesToggle) showTitlesToggle.checked = showTitles;
  results.innerHTML = items.length ? items.map(layouts[layout]).join('')
    : `<div class="empty-inline empty-with-actions"><p>${emptyMessage}</p><div class="empty-actions">${
      ['query', 'format', 'source', 'version', 'language', 'availability', 'syncStatus', 'reading', 'favorite', 'tag', 'author', 'series'].some(key => criteria[key])
        ? '<button type="button" class="button" data-library-empty-action="clear">清除全部筛选</button>' : ''
    }<button type="button" class="button" data-library-empty-action="search">去搜索书籍</button><button type="button" class="button" data-library-empty-action="import">导入书籍</button></div></div>`;
  renderChoices(items);
}

function clearLibraryFilters() {
  queryField.value = '';
  formatField.value = '';
  for (const input of libraryView.querySelectorAll('[data-library-filter]')) {
    if (input.dataset.libraryFilter !== 'sort') input.value = '';
  }
  quickFilter = '';
  if (shelfSelect) shelfSelect.value = '';
  syncQuickFilterUi();
  syncShelfUi();
  submitSearch();
}

results.addEventListener('click', event => {
  const action = event.target.closest?.('[data-library-empty-action]')?.dataset.libraryEmptyAction;
  if (!action) return;
  if (action === 'clear') clearLibraryFilters();
  else if (action === 'import') {
    const importButton = document.querySelector('#library-import');
    if (importButton && !importButton.hidden) importButton.click();
    else document.querySelector('.nav[data-view="search"]')?.click();
  } else if (action === 'search') {
    document.querySelector('.nav[data-view="search"]')?.click();
    setTimeout(() => document.querySelector('#query')?.focus(), 0);
  }
});

function renderLayout(nextLayout) {
  layout = nextLayout;
  for (const button of layoutButtons) button.setAttribute('aria-pressed', String(button.dataset.libraryLayout === layout));
  renderBooks();
}

async function readLayout() {
  const revision = layoutRevision;
  try {
    const response = await fetch('/api/library/layout');
    const data = await response.json();
    if (response.ok && Object.hasOwn(layouts, data.layout) && revision === layoutRevision) {
      savedLayout = data.layout;
      renderLayout(data.layout);
    }
  } catch { /* The book view can still use its default layout. */ }
}

function saveLayout(nextLayout) {
  if (layout === nextLayout && savedLayout === nextLayout) return;
  const revision = ++layoutRevision;
  renderLayout(nextLayout);
  layoutWrites = layoutWrites.then(async () => {
    const response = await fetch('/api/library/layout', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' },
      body: JSON.stringify({ layout: nextLayout }),
    });
    if (!response.ok) throw new Error('暂时无法保存书库显示方式');
    savedLayout = nextLayout;
  }).catch(() => {
    if (revision === layoutRevision) notice('暂时无法保存书库显示方式。', true);
  });
}

function renderDetails(item) {
  detailBook = item;
  const details = [item.year, item.languageLabel || languages[item.language] || item.language].filter(Boolean).map(escapeHtml).join(' · ');
  bookDetails.dataset.libraryId = item.id;
  bookDetails.innerHTML = `<div class="library-book-summary">${coverArt(item)}<div class="library-book">
    <h2 id="library-book-title">${escapeHtml(item.title)}</h2>
    ${details ? `<p>${details}</p>` : ''}
    ${(item.author || item.series) ? `<p class="library-detail-facets">${item.author ? `<button type="button" class="text-button" data-library-facet="author" data-facet-value="${escapeHtml(item.author)}">作者：${escapeHtml(item.author)}</button>` : ''}${item.series ? `<button type="button" class="text-button" data-library-facet="series" data-facet-value="${escapeHtml(item.series)}">系列：${escapeHtml(item.series)}${item.seriesIndex ? ' · 第 ' + escapeHtml(item.seriesIndex) + ' 卷' : ''}</button>` : ''}</p>` : ''}
    <p>${escapeHtml(item.filename)}</p>
    <p>${escapeHtml([item.publisher, item.isbn && 'ISBN ' + item.isbn].filter(Boolean).join(' · '))}</p>
    <p>${escapeHtml(libraryInfo(item))}</p>
    ${item.description ? `<p class="library-description">${escapeHtml(item.description)}</p>` : ''}
    <p>添加时间 ${bookTime(item.addedAt, item.addedAtEstimated)}</p>
    ${item.downloadedAt ? '<p>下载时间 ' + bookTime(item.downloadedAt) + '</p>' : ''}
    ${item.openedAt ? '<p>最近打开 ' + bookTime(item.openedAt) + '</p>' : ''}
    ${item.reading?.lastReadAt ? '<p>最近阅读 ' + bookTime(item.reading.lastReadAt) + '</p>' : ''}
    <span class="format-tag" data-format="${escapeHtml(item.format)}">${escapeHtml(formatLabel(item))}</span>${availability(item)}
    ${readingControls(item)}${tagsRow(item)}</div></div>${fileActions(item)}`;
  if (item.editions?.length) {
    const editions = document.createElement('div');
    editions.className = 'library-editions';
    editions.textContent = item.moreEditions ? '关联或相近版本' : '关联或相近版本 · ' + item.editions.length + ' 本';
    const links = item.moreEditions ? [...item.editions, { id: item.id, filename: '查看全部版本…' }] : item.editions;
    for (const edition of links) {
      const button = document.createElement('button');
      button.className = 'text-button';
      button.type = 'button';
      button.textContent = [edition.filename, edition.publisher, edition.year].filter(Boolean).join(' · ');
      button.onclick = async () => {
        try {
          const response = await fetch('/api/library?' + new URLSearchParams({ bookId: edition.id }));
          const result = await response.json();
          if (!response.ok || result.items?.[0]?.id !== edition.id) throw new Error('找不到对应版本。');
          if (detailBook === item && bookDialog.open) renderDetails(result.items[0]);
        } catch (error) { notice(error.message, true, bookNotice); }
      };
      editions.append(button);
    }
    bookDetails.append(editions);
  }
}

async function loadLibrary(target = requestedPage, feedback = '') {
  request?.abort();
  const current = new AbortController();
  request = current;
  requestedPage = target;
  results.setAttribute('aria-busy', 'true');
  refresh.disabled = previous.disabled = next.disabled = true;
  if (retryButton) retryButton.hidden = true;
  try {
    const search = new URLSearchParams({ ...criteria, page: target });
    const timeout = criteria.availability || criteria.syncStatus || criteria.sort === 'bytes' ? 120_000 : 12_000;
    let response;
    try {
      response = await fetch('/api/library?' + search, { signal: AbortSignal.any([current.signal, AbortSignal.timeout(timeout)]) });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      if (error?.name === 'TimeoutError') throw new Error('请求超时，请稍后重试');
      throw new Error('无法连接本地服务，请确认 BookNest 仍在运行，然后重试');
    }
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (request !== current || current.signal.aborted) return;
    if (!response.ok || !data || !Array.isArray(data.items)) {
      throw new Error(data?.error || (response.ok
        ? `本地服务返回异常（HTTP ${response.status}），请稍后重试`
        : `本地服务暂时不可用（HTTP ${response.status}），请稍后重试`));
    }
    page = requestedPage = data.page;
    pageCount = data.pages;
    title.textContent = '· ' + data.total + ' 本';
    items = data.items;
    updateFacets(data);
    renderBooks();
    const openBook = bookDialog.open && items.find(item => item.id === bookDetails.dataset.libraryId);
    if (openBook) renderDetails(openBook);
    pagination.hidden = pageCount <= 1;
    pageLabel.textContent = '第 ' + page + ' / ' + pageCount + ' 页';
    notice([feedback, data.warning].filter(Boolean).join(' '));
    if (retryButton) retryButton.hidden = true;
  } catch (error) {
    if (request === current && !current.signal.aborted) {
      notice(error.message, true);
      if (retryButton) retryButton.hidden = false;
    }
  } finally {
    if (request === current) {
      results.removeAttribute('aria-busy');
      refresh.disabled = false;
      previous.disabled = page <= 1;
      next.disabled = page >= pageCount;
      request = null;
    }
  }
}

function updateFacetSelect(name, values, allLabel) {
  const select = libraryView.querySelector(`[data-library-filter="${name}"]`);
  if (!select) return;
  const current = select.value;
  const list = Array.isArray(values) ? [...values] : [];
  if (current && !list.includes(current)) list.push(current);
  select.replaceChildren(new Option(allLabel, ''), ...list.map(value => new Option(value, value)));
  select.value = current;
}

function updateFacets(data) {
  updateLanguages(data.languages);
  updateFacetSelect('author', data.authors, '全部作者');
  updateFacetSelect('series', data.series, '全部系列');
  updateFacetSelect('tag', data.tags, '全部标签');
}

function currentCriteria() {
  const next = { query: queryField.value.trim(), format: formatField.value, ...libraryFilters() };
  if (readingStatusValues.includes(quickFilter)) next.reading = quickFilter;
  if (quickFilter === 'favorite') next.favorite = '1';
  return next;
}

function submitSearch() {
  const next = currentCriteria();
  if (!applyingShelf && shelfSelect) shelfSelect.value = '';
  syncShelfUi();
  if (Object.keys(next).some(key => !['sort', 'direction'].includes(key) && next[key] !== (criteria[key] || ''))) clearSelection();
  criteria = next;
  void loadLibrary(1);
}

function syncShelfUi() {
  if (shelfDelete) shelfDelete.hidden = !shelfSelect?.value;
}

function shelfNotice(message, error = false) {
  if (!shelfNoticeEl) return;
  shelfNoticeEl.textContent = message || '';
  shelfNoticeEl.hidden = !message;
  shelfNoticeEl.classList.toggle('danger', error);
}

function setShelves(list, selectedId = '') {
  shelves = Array.isArray(list) ? list : [];
  if (!shelfSelect) return;
  shelfSelect.replaceChildren(new Option('智能书架…', ''), ...shelves.map(shelf => new Option(shelf.name, shelf.id)));
  shelfSelect.value = shelves.some(shelf => shelf.id === selectedId) ? selectedId : '';
  syncShelfUi();
}

async function loadShelves(selectedId = '') {
  try {
    const response = await fetch('/api/library/shelves');
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.shelves)) throw new Error(data?.error || '无法读取智能书架');
    setShelves(data.shelves, selectedId);
  } catch { /* 智能书架不可用时保留其他筛选 */ }
}

function applyShelf(shelf) {
  if (!shelf || !shelf.criteria) return;
  applyingShelf = true;
  queryField.value = shelf.criteria.query || '';
  formatField.value = shelf.criteria.format || '';
  for (const input of libraryView.querySelectorAll('[data-library-filter]')) {
    const key = input.dataset.libraryFilter;
    if (key === 'sort') { input.value = shelf.criteria.sort || 'addedAt'; continue; }
    input.value = shelf.criteria[key] || '';
  }
  const direction = document.querySelector('#library-direction');
  if (direction && shelf.criteria.direction) {
    direction.value = shelf.criteria.direction;
    direction.textContent = shelf.criteria.direction === 'asc' ? '↑ 升序' : '↓ 降序';
  }
  quickFilter = shelf.criteria.reading || (shelf.criteria.favorite ? 'favorite' : '');
  syncQuickFilterUi();
  submitSearch();
  applyingShelf = false;
}

function openShelfDialog() {
  if (!shelfDialog) return;
  shelfName.value = '';
  shelfNotice('');
  if (shelfDialog.open) shelfDialog.close();
  shelfDialog.showModal();
  setTimeout(() => shelfName?.focus(), 0);
}

async function saveShelf() {
  if (!shelfName || !shelfConfirm) return;
  const name = shelfName.value.trim();
  if (!name) {
    shelfNotice('请填写智能书架名称', true);
    shelfName.focus();
    return;
  }
  shelfConfirm.disabled = true;
  try {
    const response = await fetch('/api/library/shelves', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify({ action: 'save', name, criteria: currentCriteria() }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.shelves) throw new Error(data?.error || '无法保存智能书架');
    const saved = data.shelves.find(shelf => shelf.name === name);
    setShelves(data.shelves, saved?.id || '');
    shelfDialog.close();
    notice(`已保存智能书架「${name}」`, false, status);
  } catch (error) {
    shelfNotice(error.message || '无法保存智能书架', true);
  } finally {
    shelfConfirm.disabled = false;
  }
}

function syncQuickFilterUi() {
  for (const button of quickButtons) {
    const value = button.dataset.libraryQuick || '';
    button.setAttribute('aria-pressed', String(value === quickFilter));
  }
}

function setQuickFilter(value) {
  const next = QUICK_VALUES.has(value) ? value : '';
  if (next === quickFilter) return;
  quickFilter = next;
  syncQuickFilterUi();
  submitSearch();
}

installLibraryTools({
  books: () => items, criteria: () => criteria, search: submitSearch, reload: loadLibrary,
  render: renderBooks, closeDetails: () => bookDialog.close(),
  reset() {
    queryField.value = formatField.value = '';
    quickFilter = '';
    if (shelfSelect) shelfSelect.value = '';
    syncQuickFilterUi();
    syncShelfUi();
    submitSearch();
  },
});

searchForm.addEventListener('submit', event => { event.preventDefault(); submitSearch(); });
formatField.addEventListener('change', submitSearch);
for (const button of quickButtons) button.addEventListener('click', () => setQuickFilter(button.dataset.libraryQuick || ''));
shelfSelect?.addEventListener('change', () => {
  const shelf = shelves.find(item => item.id === shelfSelect.value);
  if (shelf) applyShelf(shelf);
  else syncShelfUi();
});
shelfSave?.addEventListener('click', openShelfDialog);
shelfCancel?.addEventListener('click', () => shelfDialog?.close());
shelfConfirm?.addEventListener('click', () => { void saveShelf(); });
shelfName?.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  void saveShelf();
});
shelfDelete?.addEventListener('click', async () => {
  const shelf = shelves.find(item => item.id === shelfSelect?.value);
  if (!shelf) return;
  if (!await confirmAction({
    title: `删除智能书架「${shelf.name}」？`,
    message: '只删除保存的筛选条件，不会移除任何书籍。',
    confirmText: '删除书架',
  })) return;
  try {
    const response = await fetch('/api/library/shelves', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify({ action: 'remove', id: shelf.id }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.shelves) throw new Error(data?.error || '无法删除智能书架');
    setShelves(data.shelves);
    notice(`已删除智能书架「${shelf.name}」`, false, status);
  } catch (error) { notice(error.message || '无法删除智能书架', true, status); }
});
refresh.addEventListener('click', () => void loadLibrary());
retryButton?.addEventListener('click', () => void loadLibrary(requestedPage));
previous.addEventListener('click', () => void loadLibrary(page - 1));
next.addEventListener('click', () => void loadLibrary(page + 1));
for (const button of layoutButtons) button.addEventListener('click', () => saveLayout(button.dataset.libraryLayout));
if (showTitlesToggle) {
  showTitlesToggle.checked = showTitles;
  showTitlesToggle.addEventListener('change', () => {
    showTitles = showTitlesToggle.checked;
    results.classList.toggle('show-titles', showTitles);
    try { localStorage.setItem('booknest.libraryShowTitles', showTitles ? '1' : '0'); } catch { /* ignore */ }
  });
}
async function postReaderState(bookId, patch) {
  const response = await fetch('/api/reader/state', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
    body: JSON.stringify({ bookId, ...patch }),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) throw new Error(data?.error || '无法更新阅读信息');
  return data;
}

function setMetadataNotice(message, error = false) {
  if (!metadataNoticeEl) return;
  metadataNoticeEl.textContent = message || '';
  metadataNoticeEl.hidden = !message;
  metadataNoticeEl.classList.toggle('danger', error);
}

function fillMetadataForm(book) {
  for (const [key, input] of Object.entries(metadataInputs)) {
    if (input) input.value = book?.[key] || '';
  }
}

function openMetadataDialog(book) {
  if (!metadataDialog || !metadataForm) return;
  metadataBook = book;
  fillMetadataForm(book);
  setMetadataNotice('');
  if (metadataDialog.open) metadataDialog.close();
  metadataDialog.showModal();
  setTimeout(() => metadataInputs.title?.focus(), 0);
}

function metadataFields() {
  return Object.fromEntries(Object.entries(metadataInputs).map(([key, input]) => [key, (input?.value || '').trim()]));
}

async function saveMetadata(event) {
  event.preventDefault();
  if (!metadataBook) return;
  const fields = metadataFields();
  if (!fields.title) {
    setMetadataNotice('书名不能为空', true);
    metadataInputs.title?.focus();
    return;
  }
  const button = metadataForm.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  setMetadataNotice('');
  try {
    const response = await fetch('/api/library/metadata', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify({ id: metadataBook.id, fields }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.item) throw new Error(data?.error || '无法保存书籍信息');
    metadataDialog.close();
    await loadLibrary();
    const fresh = items.find(item => item.id === metadataBook?.id || item.id === data.item.id) || data.item;
    if (bookDialog.open) {
      renderDetails(fresh);
      notice(`已保存《${fields.title}》的书籍信息`, false, bookNotice);
    } else {
      notice(`已保存《${fields.title}》的书籍信息`, false, status);
    }
  } catch (error) {
    setMetadataNotice(error.message || '无法保存书籍信息', true);
  } finally {
    if (button) button.disabled = false;
  }
}

async function refreshMetadataFromFile() {
  if (!metadataBook) return;
  const button = document.querySelector('#library-metadata-refresh');
  if (button) button.disabled = true;
  setMetadataNotice('');
  try {
    const response = await fetch('/api/library/metadata', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify({ id: metadataBook.id, refresh: true }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.item) throw new Error(data?.error || '无法读取文件元数据');
    metadataBook = data.item;
    fillMetadataForm(data.item);
    setMetadataNotice('已从文件重新读取书籍信息，确认后点击保存生效。');
    await loadLibrary();
    if (bookDialog.open) {
      const fresh = items.find(item => item.id === data.item.id);
      if (fresh) renderDetails(fresh);
    }
  } catch (error) {
    setMetadataNotice(error.message || '无法读取文件元数据', true);
  } finally {
    if (button) button.disabled = false;
  }
}

async function updateReadingStatus(book, nextStatus, button, target = status) {
  if (!readingStatusLabels[nextStatus]) return;
  if (button) button.disabled = true;
  try {
    await postReaderState(book.id, { status: nextStatus });
    window.dispatchEvent(new Event('booknest:reader-progress'));
    const updated = { ...book, reading: { ...(book.reading || {}), status: nextStatus } };
    await loadLibrary();
    const fresh = items.find(item => item.id === book.id);
    const message = `已将《${book.title}》标为「${readingStatusLabels[nextStatus]}」`;
    if (bookDialog.open) {
      renderDetails(fresh || updated);
      notice(message, false, bookNotice);
    } else {
      notice(message, false, target);
    }
  } catch (error) {
    notice(error.message || '无法更新阅读分类', true, target);
    if (button) button.disabled = false;
  }
}

async function toggleFavorite(book, button, target = status) {
  const next = !(book.reading?.favorite === true);
  if (button) button.disabled = true;
  try {
    await postReaderState(book.id, { favorite: next });
    const updated = { ...book, reading: { ...(book.reading || {}), favorite: next } };
    await loadLibrary();
    const fresh = items.find(item => item.id === book.id);
    const message = next ? `已收藏《${book.title}》` : `已取消收藏《${book.title}》`;
    if (bookDialog.open) {
      renderDetails(fresh || updated);
      notice(message, false, bookNotice);
    } else {
      notice(message, false, target);
    }
  } catch (error) {
    notice(error.message || '无法更新收藏', true, target);
    if (button) button.disabled = false;
  }
}

window.addEventListener('booknest:open-reader', event => {
  const id = event.detail?.bookId;
  if (!id) return;
  const noteId = event.detail?.noteId || '';
  const location = event.detail?.location && Number.isInteger(event.detail.location.chapter) ? event.detail.location : null;
  const book = items.find(item => item.id === id);
  if (book && !canOpenReader(book)) {
    notice('这本书暂不支持应用内阅读，可在详情中打开文件或转换为 EPUB / TXT 后阅读。', true, status);
    return;
  }
  if (book) void openBookForReading(book, event.detail?.trigger || null, { target: status, noteId, location });
  else openReader(id, { trigger: event.detail?.trigger || null, noteId, location });
});

let readingRefreshTimer;
window.addEventListener('booknest:reader-progress', () => {
  if (libraryView.hidden || document.body.classList.contains('reader-open')) return;
  clearTimeout(readingRefreshTimer);
  readingRefreshTimer = setTimeout(() => {
    if (!libraryView.hidden && !document.body.classList.contains('reader-open')) void loadLibrary();
  }, 220);
});

bookDialog.addEventListener('click', event => {
  const tagButton = event.target.closest('[data-library-tag]');
  if (tagButton) {
    const select = libraryView.querySelector('[data-library-filter="tag"]');
    if (select) select.value = tagButton.dataset.libraryTag || '';
    bookDialog.close();
    submitSearch();
    return;
  }
  const button = event.target.closest('[data-reading-status]');
  if (!button || !detailBook) return;
  event.preventDefault();
  void updateReadingStatus(detailBook, button.dataset.readingStatus || '', button, bookNotice);
});

bookDetails.addEventListener('click', event => {
  const facet = event.target.closest('[data-library-facet]');
  if (!facet) return;
  const name = facet.dataset.libraryFacet;
  const select = libraryView.querySelector(`[data-library-filter="${name}"]`);
  if (!select) return;
  const value = facet.dataset.facetValue || '';
  if (![...select.options].some(option => option.value === value)) select.append(new Option(value, value));
  select.value = value;
  bookDialog.close();
  submitSearch();
});

metadataForm?.addEventListener('submit', event => { void saveMetadata(event); });
document.querySelector('#library-metadata-cancel')?.addEventListener('click', () => metadataDialog?.close());
document.querySelector('#library-metadata-refresh')?.addEventListener('click', () => { void refreshMetadataFromFile(); });
metadataDialog?.addEventListener('close', () => { metadataBook = null; });

bookDialog.addEventListener('close', () => {
  if (bookDialog.open) return;
  detailTrigger?.setAttribute('aria-expanded', 'false');
  detailBook = undefined;
  if (!libraryView.hidden && !document.querySelector('dialog:modal')) detailTrigger?.focus({ preventScroll: true });
});
void readLayout();
void loadShelves();

async function handleBookAction(event) {
  const button = event.target.closest('[data-library-action]');
  if (!button) return;
  const card = button.closest('[data-library-id]');
  const id = card?.dataset.libraryId;
  if (!id) return;
  const action = button.dataset.libraryAction;
  const insideDialog = bookDialog.contains(button);
  const book = insideDialog ? detailBook : items.find(item => item.id === id);
  if (!book) return;
  // 双击书籍封面/卡片打开阅读器：单击「查看」短暂延迟，避免双击时先弹出详情对话框。
  if (action === 'details' && !insideDialog && canOpenReader(book) && !results.hasAttribute('data-selecting')) {
    if (event.detail > 1) { event.preventDefault(); return; }
    if (pendingDetailClick) {
      clearTimeout(pendingDetailClick.timer);
      pendingDetailClick = null;
      return;
    }
    pendingDetailClick = {
      timer: setTimeout(() => {
        pendingDetailClick = null;
        if (!results.hasAttribute('data-selecting')) void runBookAction(action, book, button, insideDialog);
      }, 200),
    };
    return;
  }
  await runBookAction(action, book, button, insideDialog);
}

results.addEventListener('dblclick', event => {
  if (results.hasAttribute('data-selecting')) return;
  if (event.target.closest('.book-menu-trigger, .library-actions, .library-favorite-button, [data-library-action="favorite"], [data-library-action="read"]')) return;
  const card = event.target.closest('[data-library-id]');
  if (!card) return;
  const book = items.find(item => item.id === card.dataset.libraryId);
  if (!book) return;
  if (pendingDetailClick) {
    clearTimeout(pendingDetailClick.timer);
    pendingDetailClick = null;
  }
  if (!canOpenReader(book)) {
    notice('这本书暂不支持应用内阅读，可在详情中打开文件或转换为 EPUB / TXT 后阅读。', true, status);
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  void openBookForReading(book, card.querySelector('.library-cover-open') || card, { target: status });
});

async function runBookAction(action, book, button, insideDialog = false) {
  const id = book.id;
  if (action === 'favorite') {
    await toggleFavorite(book, button, insideDialog ? bookNotice : status);
    return;
  }
  if (action === 'edit-metadata') {
    openMetadataDialog(book);
    return;
  }
  if (action === 'edit-tags') {
    openTagEditor([book], { onDone: async message => {
      await loadLibrary();
      const fresh = items.find(item => item.id === id);
      if (bookDialog.open && fresh) renderDetails(fresh);
      notice(message, false, insideDialog && bookDialog.open ? bookNotice : status);
    } });
    return;
  }
  if (action === 'remove') {
    if (insideDialog && bookDialog.open) bookDialog.close();
    openRemoveDialog([book], { onDone: message => { notice(message, false, status); } });
    return;
  }
  if (action.startsWith('status:')) {
    await updateReadingStatus(book, action.slice('status:'.length), button, insideDialog ? bookNotice : status);
    return;
  }
  if (action === 'read') {
    if (!canOpenReader(book)) {
      notice('这本书暂不支持应用内阅读，可在详情中打开文件或转换为 EPUB / TXT 后阅读。', true, insideDialog ? bookNotice : status);
      return;
    }
    if (insideDialog && bookDialog.open) bookDialog.close();
    void openBookForReading(book, button, { target: status });
    return;
  }
  if (action === 'webdav') {
    const target = insideDialog ? bookNotice : status;
    button.disabled = true;
    notice('正在提交 WebDAV 上传任务…', false, target);
    target.dataset.webdav = id;
    try {
      await uploadToWebdav(id);
      if (target.dataset.webdav === id) target.textContent = '已加入 WebDAV 上传队列，可在「设置 → 同步」查看进度。';
    } catch (error) {
      if (target.dataset.webdav === id) notice(error.message, true, target);
    }
    finally { button.disabled = false; }
    return;
  }
  if (action === 'calibreno') {
    if (insideDialog && bookDialog.matches(':modal')) bookDialog.close();
    await sendToCalibreNo({ libraryId: id }, book.title);
    return;
  }
  if (action === 'details' || action === 'convert' || action === 'export') {
    if (action !== 'details') {
      if (book?.availability === 'available') {
        if (insideDialog && layout === 'list') bookDialog.close();
        openConversion(book, action);
      }
      return;
    }
    notice('', false, bookNotice);
    detailTrigger?.setAttribute('aria-expanded', 'false');
    detailTrigger = button;
    detailTrigger.setAttribute('aria-expanded', 'true');
    renderDetails(book);
    if (!bookDialog.open) bookDialog.showModal();
    bookDialog.querySelector('form button').focus({ preventScroll: true });
    return;
  }
  const bridge = window.desktopLibrary;
  const messageTarget = insideDialog ? bookNotice : status;
  button.disabled = true;
  try {
    if (action === 'relink') {
      if (await bridge.relinkLibraryFile(id)) {
        await loadLibrary(undefined, insideDialog ? '' : '已重新关联文件');
        if (insideDialog && bookDialog.open) {
          notice('已重新关联文件', false, bookNotice);
          bookDetails.querySelector('button')?.focus();
        } else {
          results.querySelector('[data-library-id="' + CSS.escape(id) + '"] button')?.focus();
        }
      }
      return;
    }
    const opened = action === 'open'
      ? await bridge.openLibraryFile(id) : await bridge.revealLibraryFile(id);
    if (!opened) {
      await loadLibrary();
      notice('无法打开此文件，请确认文件仍在原位置。', true, messageTarget);
    }
  } catch (error) {
    notice(error.message || '无法完成文件操作', true, messageTarget);
  } finally {
    button.disabled = false;
  }
}

bindBookMenus(results, '[data-library-id]', card => {
  if (results.hasAttribute('data-selecting')) return [];
  const book = items.find(item => item.id === card.dataset.libraryId);
  if (!book) return [];
  const trigger = card.querySelector('.book-menu-trigger');
  return bookActions(book).map(entry => ({ ...entry, run: async () => {
    if (entry.action === 'transfer') {
      const { openTransfer } = await import('./transfer.js');
      return openTransfer({ libraryId: book.id });
    }
    if (entry.action === 'save') {
      const link = document.createElement('a');
      link.href = '/api/library/files/' + encodeURIComponent(book.id);
      link.click();
      return;
    }
    return runBookAction(entry.action, book, trigger);
  } }));
});

for (const container of [results, bookDetails]) {
  container.addEventListener('click', handleBookAction);
  container.addEventListener('load', event => {
    if (event.target.matches('.library-cover-image')) event.target.classList.add('loaded');
  }, true);
  container.addEventListener('error', event => {
    if (event.target.matches('.library-cover-image')) event.target.remove();
  }, true);
}

new MutationObserver(() => {
  if (!libraryView.hidden) void loadLibrary();
  else {
    if (bookDialog.open) bookDialog.close();
    request?.abort();
  }
}).observe(libraryView, { attributes: true, attributeFilter: ['hidden'] });

window.addEventListener('library:update', () => {
  if (libraryView.hidden) return;
  clearTimeout(updateTimer);
  updateTimer = setTimeout(() => {
    if (!libraryView.hidden) void loadLibrary();
  }, 150);
});

window.addEventListener('calibreno:availability', () => {
  if (bookDialog.open && detailBook) renderDetails(detailBook);
});

window.addEventListener('webdav:update', ({ detail: job }) => {
  if (criteria.syncStatus || layout === 'list' || bookDialog.open) window.dispatchEvent(new Event('library:update'));
  if (job.direction !== 'upload') return;
  for (const target of [status, bookNotice]) {
    if (target.dataset.webdav !== job.libraryId) continue;
    if (job.status === 'failed') notice(job.message, true, target);
    else if (job.status === 'paused' || job.status === 'cancelled') notice(job.status === 'paused' ? '已暂停上传。' : '已取消上传。', false, target);
    else if (target === bookNotice) notice((job.status === 'skipped' ? 'WebDAV 已有相同文件。' : '已上传到 WebDAV。') + (job.message || ''), false, target);
    else notice('');
  }
});
