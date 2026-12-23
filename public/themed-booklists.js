// 主题书单（Z-Library 公开专栏）：搜索他人推荐的书单 → 打开书单 → 按书单顺序一键下载未入库书籍。
// 所有动态文本都经 escapeHtml；不使用内联 style（CSP style-src 'self'）。
import { confirmDialog } from './confirm-dialog.js';
const ORDERS = [
  ['popular', '最受欢迎'],
  ['date_created', '最新创建'],
  ['date_updated', '最近更新'],
  ['bestmatch', '最佳吻合'],
];
const LANGUAGE_LABELS = { chinese: '中文', english: '英文', japanese: '日文', french: '法文', german: '德文', spanish: '西班牙文', russian: '俄语', korean: '韩语' };
const BOOKS_PER_PAGE = 50;

export function installThemedBooklists({ getApp, api, task, toast, escapeHtml, refresh }) {
  const $ = selector => document.querySelector(selector);
  const state = {
    query: '', order: 'popular', language: '', page: 1, hasMore: false, booklists: [],
    loading: false, loaded: false, error: '', optionsLoaded: false, ordersFilled: false, revision: 0,
    detail: null, detailMeta: null, detailLoading: false, detailError: '', detailRevision: 0,
    books: [], selected: new Set(), booksPage: 1, readyText: '', readyVisible: false,
    sameFormatOnly: (() => { try { return localStorage.getItem('booknest.booklists.sameFormat') === '1'; } catch { return false; } })(),
    busyAction: '', booksSignature: '', listScroll: 0, activeUrls: new Set(), ownedReloadTimer: null, activeSignature: '', readProgress: null,
  };

  function orderLabel(value) {
    return (ORDERS.find(([key]) => key === value) || ORDERS[0])[1];
  }

  function queueStateMap() {
    const map = new Map();
    for (const job of getApp()?.queue?.jobs || []) {
      if (['queued', 'running'].includes(job.status)) map.set(job.book.url, job.status);
    }
    return map;
  }

  function applySameFormatUi() {
    const input = document.getElementById('booklist-same-format');
    if (input) input.checked = state.sameFormatOnly;
  }

  function classify(book, queueMap) {
    // 用户主动「仍要下载」的已入库书会进入队列；队列状态优先显示，便于看到重新下载进度。
    const active = queueMap.get(book.url);
    if (active === 'running') return 'running';
    if (active === 'queued') return 'queued';
    if (book.owned) return 'owned';
    return 'pending';
  }

  function bookMeta(book) {
    return [book.author, LANGUAGE_LABELS[book.language] || book.language, book.year, book.format, book.size].filter(Boolean).join(' · ');
  }

  function setBusy(button, busy) {
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  /* ---------- 筛选控件 ---------- */
  function fillOrders() {
    if (state.ordersFilled) return;
    state.ordersFilled = true;
    const select = $('#booklists-order');
    select.replaceChildren(...ORDERS.map(([value, label]) => new Option(label, value)));
    select.value = state.order;
  }

  async function loadLanguages() {
    if (state.optionsLoaded) return;
    state.optionsLoaded = true;
    try {
      const data = await api('search/options', undefined, AbortSignal.timeout(12_000));
      const select = $('#booklists-language');
      const current = select.value;
      const fragment = document.createDocumentFragment();
      fragment.append(new Option('全部语言', ''));
      for (const item of data.languages || []) fragment.append(new Option(item.label, item.value));
      select.replaceChildren(fragment);
      select.value = [...select.options].some(option => option.value === current) ? current : '';
    } catch { state.optionsLoaded = false; }
  }

  /* ---------- 书单列表 ---------- */
  function showPanel() {
    const detailOpen = Boolean(state.detail || state.detailLoading || state.detailError || state.detailMeta);
    $('#booklists-browse').hidden = detailOpen;
    $('#booklists-detail').hidden = !detailOpen;
  }

  function renderListCards() {
    const grid = $('#booklists-grid');
    const signature = JSON.stringify(state.booklists.map(item => [item.url, item.title, item.quantity, item.views, item.description]));
    if (signature === state.listSignature) return;
    state.listSignature = signature;
    grid.innerHTML = state.booklists.map((item, index) => {
      const covers = item.preview.slice(0, 5).map(book => book.cover
        ? `<span class="bl-cover"><img loading="lazy" src="${escapeHtml(book.cover)}" alt="" referrerpolicy="no-referrer"></span>`
        : '<span class="bl-cover is-empty" aria-hidden="true"></span>').join('');
      const coverRow = covers || '<span class="bl-cover is-empty" aria-hidden="true"></span>'.repeat(4);
      const meta = [
        item.author && `整理者 ${item.author}`,
        `${item.quantity} 本`,
        item.views && `${item.views} 浏览`,
        item.comments && `${item.comments} 评论`,
      ].filter(Boolean).join(' · ');
      return `<article class="booklist-card" role="listitem" tabindex="0" data-open-booklist="${index}" aria-label="打开书单：${escapeHtml(item.title)}">
        <div class="bl-covers" aria-hidden="true">${coverRow}</div>
        <div class="bl-body">
          <h3 class="bl-title">${escapeHtml(item.title)}${item.editorsChoice ? '<span class="bl-pick">编辑精选</span>' : ''}</h3>
          <p class="bl-byline">${escapeHtml(meta)}</p>
          <p class="bl-desc">${escapeHtml(item.description || '这个书单还没有简介。')}</p>
          <span class="bl-more">查看书单<svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/icons.svg#arrow-right"></use></svg></span>
        </div>
      </article>`;
    }).join('');
  }

  function renderBrowse() {
    showPanel();
    if (!$('#booklists-browse').hidden) {
      fillOrders();
      const title = state.query ? `“${state.query}”的书单` : `${orderLabel(state.order)}的书单`;
      $('#booklists-title').textContent = title;
      const totalBooks = state.booklists.reduce((sum, item) => sum + (item.quantity || 0), 0);
      const meta = state.loading
        ? '正在读取公开专栏…'
        : state.error ? '读取失败'
        : state.booklists.length
          ? [`第 ${state.page} 页`, `${state.booklists.length} 个书单`, `合计约 ${totalBooks} 本书`, state.hasMore ? '还有下一页' : '已到末页'].join(' · ')
          : '没有书单';
      $('#booklists-meta').textContent = meta;
      const message = $('#booklists-message');
      message.textContent = state.error || '';
      message.hidden = !state.error;
      message.classList.toggle('danger', Boolean(state.error));
      $('#booklists-loading').hidden = !state.loading || state.booklists.length > 0;
      $('#booklists-empty').hidden = !(state.loaded && !state.loading && !state.error && !state.booklists.length);
      if (state.loaded && !state.loading && !state.error && !state.booklists.length) {
        $('#booklists-empty-title').textContent = state.query ? `没有找到与“${state.query}”相关的书单` : '暂时没有读到公开书单';
        $('#booklists-empty-copy').textContent = state.query ? '试试更短的主题词（如「科幻」「哲学」「心理学」），或切换排序查看全部。' : '请检查登录状态后重试。';
      }
      $('#booklists-pagination').hidden = !(state.booklists.length || state.page > 1);
      $('#booklists-page').textContent = `第 ${state.page} 页`;
      $('#booklists-prev').disabled = state.loading || state.page <= 1;
      $('#booklists-next').disabled = state.loading || !state.hasMore;
      renderListCards();
    }
    syncControls();
  }

  async function search(page = 1, { refresh = false } = {}) {
    if (state.loading) return;
    state.loading = true;
    state.error = '';
    state.page = page;
    const revision = ++state.revision;
    state.listSignature = '';
    renderBrowse();
    try {
      const result = await api('booklists/search', { query: state.query, order: state.order, language: state.language, page, ...(refresh ? { refresh: true } : {}) }, AbortSignal.timeout(90_000));
      if (revision !== state.revision) return;
      state.booklists = Array.isArray(result.booklists) ? result.booklists : [];
      state.page = Number.isInteger(result.page) ? result.page : page;
      state.hasMore = Boolean(result.hasMore);
      state.loaded = true;
      state.listSignature = '';
    } catch (error) {
      if (revision !== state.revision) return;
      state.error = error.message || '主题书单读取失败';
      state.booklists = [];
      state.hasMore = false;
      state.loaded = true;
      state.listSignature = '';
    } finally {
      if (revision === state.revision) { state.loading = false; renderBrowse(); }
    }
  }

  function updateReadingIndicator() {
    const reading = $('#booklists-detail-reading');
    if (!reading || reading.hidden) return;
    const textEl = $('#booklists-detail-reading-text'), bar = $('#booklists-detail-read-progress');
    if (!textEl || !bar) return;
    const progress = state.readProgress;
    if (progress && (progress.pages || progress.loaded !== undefined)) {
      const total = Number(progress.totalPages) || 0;
      const pages = Number(progress.pages) || 0;
      const loaded = Number(progress.loaded) || 0;
      textEl.textContent = total
        ? `已读取 ${loaded} 本（${pages} / ${total} 页）…`
        : `已读取 ${loaded} 本${pages ? `（${pages} 页）` : ''}…`;
      if (total > 0) {
        bar.max = total;
        bar.value = Math.min(pages, total);
        bar.hidden = false;
      } else bar.hidden = true;
    } else {
      textEl.textContent = '正在读取书单的全部书籍，书单较长时请稍候…';
      bar.hidden = true;
    }
  }

  /* ---------- 书单详情 ---------- */
  function backToList() {
    state.detailRevision++;
    state.detail = null; state.detailMeta = null; state.detailLoading = false; state.detailError = ''; state.readProgress = null;
    state.books = []; state.selected.clear(); state.booksPage = 1; state.readyText = ''; state.readyVisible = false; state.booksSignature = ''; state.activeSignature = '';
    clearTimeout(state.ownedReloadTimer);
    renderBrowse();
    window.scrollTo(0, state.listScroll || 0);
  }

  async function openDetail(booklist, { refresh = false, keepScroll = false } = {}) {
    if (state.detailLoading) return;
    if (!keepScroll) state.listScroll = window.scrollY;
    state.detailRevision++;
    state.detailMeta = booklist; state.detail = null; state.books = []; state.detailError = '';
    state.selected.clear(); state.booksPage = 1; state.readyText = ''; state.readyVisible = false; state.readProgress = null;
    state.detailLoading = true; state.booksSignature = ''; state.activeSignature = '';
    renderDetail();
    window.scrollTo(0, 0);
    const revision = state.detailRevision;
    try {
      const result = await api('booklists/books', { url: booklist.url, sameFormatOnly: state.sameFormatOnly, ...(refresh ? { refresh: true } : {}) }, AbortSignal.timeout(175_000));
      if (revision !== state.detailRevision) return;
      state.detail = { ...result.booklist, sourceUrl: booklist.url, curator: booklist.author || result.booklist.author || '', views: booklist.views || '' };
      state.books = Array.isArray(result.books) ? result.books : [];
      state.booksSignature = '';
    } catch (error) {
      if (revision !== state.detailRevision) return;
      state.detailError = error.message || '书单读取失败';
    } finally {
      if (revision === state.detailRevision) { state.detailLoading = false; renderDetail(); }
    }
  }

  async function reloadOwnedStatus() {
    const detail = state.detail;
    if (!detail || state.detailLoading) return;
    const revision = state.detailRevision;
    try {
      const result = await api('booklists/books', { url: detail.url, statusOnly: true, sameFormatOnly: state.sameFormatOnly }, AbortSignal.timeout(30_000));
      if (revision !== state.detailRevision || !state.detail) return;
      state.books = Array.isArray(result.books) ? result.books : state.books;
      state.detail = { ...state.detail, ...result.booklist, sourceUrl: detail.sourceUrl, curator: detail.curator, views: detail.views };
      const queueMap = queueStateMap();
      for (const id of [...state.selected]) {
        const book = state.books.find(item => item.id === id);
        if (!book || book.owned || queueMap.has(book.url)) state.selected.delete(id);
      }
      state.booksSignature = '';
      renderDetail();
    } catch { /* 保留现有状态 */ }
  }

  function scheduleOwnedReload() {
    clearTimeout(state.ownedReloadTimer);
    state.ownedReloadTimer = setTimeout(() => { void reloadOwnedStatus(); }, 900);
  }

  function renderDetail() {
    showPanel();
    const detail = state.detail, meta = state.detailMeta;
    const loading = state.detailLoading && !detail, failed = !detail && !state.detailLoading && Boolean(state.detailError);
    const titleEl = $('#booklist-detail-title'), byline = $('#booklist-detail-byline'), desc = $('#booklist-detail-desc');
    const stats = $('#booklist-detail-stats'), reading = $('#booklists-detail-reading'), message = $('#booklist-detail-message');
    const body = $('#booklist-detail-body'), ready = $('#booklist-ready'), source = $('#booklist-source-link');
    const recovery = $('#booklist-detail-recovery');
    if (loading || failed) {
      titleEl.textContent = meta?.title || (loading ? '正在打开书单…' : '无法打开书单');
      byline.textContent = meta?.author ? `整理者 ${meta.author}` : '';
      desc.hidden = true; stats.replaceChildren();
      reading.hidden = !loading;
      if (loading) updateReadingIndicator();
      message.textContent = failed ? state.detailError : '';
      message.hidden = !failed; message.classList.toggle('danger', failed);
      message.setAttribute('role', failed ? 'alert' : 'status');
      if (recovery) recovery.hidden = !failed;
      body.hidden = true; ready.hidden = true;
      source.href = meta?.url || '#';
      source.hidden = !meta?.url;
      $('#booklist-select-all').checked = false; $('#booklist-select-all').indeterminate = false;
      syncControls();
      return;
    }
    if (!detail) { syncControls(); return; }
    const queueMap = queueStateMap();
    const ownedCount = state.books.filter(book => book.owned).length;
    const ownedByName = state.books.filter(book => book.owned && book.ownedBy === 'name').length;
    let pendingCount = 0, activeCount = 0;
    for (const book of state.books) {
      const kind = classify(book, queueMap);
      if (kind === 'pending') pendingCount++;
      else if (kind === 'running' || kind === 'queued') activeCount++;
    }
    titleEl.textContent = detail.title || '主题书单';
    const bylineParts = [
      detail.curator && `整理者 ${detail.curator}`,
      `${state.books.length} 本`,
      detail.views && `${detail.views} 浏览`,
      '来自 Z-Library 公开专栏',
    ].filter(Boolean);
    byline.textContent = bylineParts.join(' · ');
    desc.textContent = detail.description || '';
    desc.title = detail.description || '';
    desc.hidden = !detail.description;
    stats.innerHTML = [
      `<span class="detail-chip">共 ${state.books.length} 本</span>`,
      `<span class="detail-chip is-owned"${ownedByName ? ` title="其中 ${ownedByName} 本按书名或文件名关键词重合认定已入库"` : ''}>书库已有 ${ownedCount} 本</span>`,
      `<span class="detail-chip is-ok">可下载 ${pendingCount} 本</span>`,
      activeCount ? `<span class="detail-chip is-queue">队列中 ${activeCount} 本</span>` : '',
    ].join('');
    const warnings = [];
    if (detail.warning) warnings.push(detail.warning);
    if (Number.isInteger(detail.sourceTotal) && detail.sourceTotal !== state.books.length) {
      warnings.push(`站点标示书单共 ${detail.sourceTotal} 本，实际读取到 ${state.books.length} 本；数量差异来自站点返回结果。`);
    }
    reading.hidden = true;
    message.textContent = warnings.join(' ');
    message.hidden = !warnings.length;
    message.classList.toggle('danger', false);
    body.hidden = false;
    if (recovery) recovery.hidden = true;
    message.setAttribute('role', 'status');
    ready.hidden = !state.readyVisible;
    $('#booklist-ready-text').textContent = state.readyText;
    source.href = detail.sourceUrl || detail.url || '#';
    source.hidden = false;
    renderBooks(queueMap, pendingCount, ownedCount);
    syncControls();
  }

  function renderBooks(queueMap = queueStateMap(), pendingCount = null, ownedCount = null) {
    const pages = Math.max(1, Math.ceil(state.books.length / BOOKS_PER_PAGE));
    state.booksPage = Math.min(Math.max(1, state.booksPage), pages);
    const start = (state.booksPage - 1) * BOOKS_PER_PAGE;
    const visible = state.books.slice(start, start + BOOKS_PER_PAGE);
    const pending = pendingCount ?? state.books.filter(book => classify(book, queueMap) === 'pending').length;
    const owned = ownedCount ?? state.books.filter(book => book.owned).length;
    // 选择集合只保留仍可下载的书
    for (const id of [...state.selected]) {
      const book = state.books.find(item => item.id === id);
      if (!book || classify(book, queueMap) !== 'pending') state.selected.delete(id);
    }
    const visiblePending = visible.filter(book => classify(book, queueMap) === 'pending').length;
    const visibleOwned = visible.filter(book => book.owned).length;
    $('#booklist-books-heading').textContent = '书单书籍（按书单顺序）';
    $('#booklist-books-meta').textContent = [`第 ${state.booksPage} / ${pages} 页`, `本页可下载 ${visiblePending} 本`, visibleOwned ? `本页书库已有 ${visibleOwned} 本` : ''].filter(Boolean).join(' · ');
    const signature = JSON.stringify([
      state.detail?.url, state.booksPage, state.books.length, pending, [...state.selected].sort(),
      visible.map(book => [book.id, book.owned, book.ownedFormat || '', book.ownedBy || '', book.ownedTitle || '', queueMap.get(book.url) || '']),
    ]);
    if (signature !== state.booksSignature) {
      state.booksSignature = signature;
      const container = $('#booklist-books');
      if (!visible.length) {
        container.innerHTML = `<div class="empty-inline empty-with-actions"><p>这个书单里没有可读取的书籍</p><div class="empty-actions"><button type="button" class="button" data-booklist-empty="back">返回书单列表</button><button type="button" class="button" data-booklist-empty="retry">重新读取</button></div></div>`;
      } else {
        container.innerHTML = visible.map((book, offset) => {
          const kind = classify(book, queueMap);
          const selectable = kind === 'pending';
          const checked = selectable && state.selected.has(book.id);
          const badge = kind === 'owned'
            ? `<span class="bb-status bb-owned" title="${book.ownedBy === 'name' && book.ownedTitle ? `与书库《${escapeHtml(book.ownedTitle)}》书名或文件名关键词重合，默认视为已入库` : '书库中已有这本书'}">书库已有${book.ownedFormat && book.ownedFormat !== 'DEMO' ? ` · ${escapeHtml(book.ownedFormat)}` : ''}</span>`
            : kind === 'running' ? '<span class="bb-status bb-running">下载中</span>'
            : kind === 'queued' ? '<span class="bb-status bb-queued">排队中</span>'
            : '<span class="bb-status bb-pending">可下载</span>';
          const side = kind === 'owned'
            ? `<div class="bb-side">${badge}<button type="button" class="button small bb-redownload" data-book-redownload="${escapeHtml(book.id)}" title="忽略书库已有记录，重新下载这本书">仍要下载</button></div>`
            : `<div class="bb-side">${badge}</div>`;
          const cover = book.cover
            ? `<img loading="lazy" src="${escapeHtml(book.cover)}" alt="" referrerpolicy="no-referrer">`
            : '<svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/icons.svg#bookopen"></use></svg>';
          const rowClass = ['booklist-book', `is-${kind}`].join(' ');
          return `<article class="${rowClass}" role="listitem" data-book-row="${escapeHtml(book.id)}">
            <input type="checkbox" data-book-id="${escapeHtml(book.id)}" aria-label="选择《${escapeHtml(book.title)}》" ${checked ? 'checked' : ''} ${selectable ? '' : 'disabled'}>
            <span class="bb-order">${start + offset + 1}</span>
            <span class="bb-cover" aria-hidden="true">${cover}</span>
            <div class="bb-body">
              <h3><a href="${escapeHtml(book.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(book.title)}</a></h3>
              <p>${escapeHtml(bookMeta(book) || '版本信息未标注')}</p>
            </div>
            ${side}
          </article>`;
        }).join('');
      }
    }
    const selectAll = $('#booklist-select-all');
    selectAll.disabled = pending === 0 || Boolean(state.busyAction);
    selectAll.checked = pending > 0 && state.selected.size === pending;
    selectAll.indeterminate = state.selected.size > 0 && state.selected.size < pending;
    $('#booklist-books-pagination').hidden = pages <= 1;
    $('#booklist-books-page').textContent = `第 ${state.booksPage} / ${pages} 页`;
    $('#booklist-books-prev').disabled = state.booksPage <= 1;
    $('#booklist-books-next').disabled = state.booksPage >= pages;
  }

  /* ---------- 一键下载 ---------- */
  async function download(all) {
    const detail = state.detail;
    if (!detail) return;
    let ids = all ? null : [...state.selected];
    if (!all && !ids.length) return;
    if (all) {
      const queueMap = queueStateMap();
      const pendingBooks = state.books.filter(book => classify(book, queueMap) === 'pending');
      if (pendingBooks.length > 20) {
        const days = Math.max(1, Math.ceil(pendingBooks.length / 10));
        const choice = await confirmDialog({
          title: '下载整张书单？',
          message: `将按书单顺序入队 ${pendingBooks.length} 本可下载书籍。按每日约 10 本额度，可能需要约 ${days} 天。\n\n可以只先下载前 10 本，或返回后逐本勾选。`,
          confirmText: `全部入队（${pendingBooks.length} 本）`,
          alternateText: '先下载前 10 本',
          cancelText: '先不下',
        });
        if (choice === 'cancel') return;
        if (choice === 'alternate') ids = pendingBooks.slice(0, 10).map(book => book.id);
      }
    }
    const mode = all && !ids ? 'all' : 'selected';
    state.busyAction = mode;
    const button = all ? $('#booklist-download-all') : $('#booklist-download-selected');
    setBusy(button, true);
    try {
      const result = await api('booklists/download', ids ? { url: detail.url, ids, sameFormatOnly: state.sameFormatOnly } : { url: detail.url, sameFormatOnly: state.sameFormatOnly }, AbortSignal.timeout(175_000));
      const parts = [];
      if (result.added) parts.push(`已按书单顺序加入下载队列 ${result.added} 本`);
      else parts.push('没有新的书籍加入队列');
      if (result.skippedLibrary) parts.push(`书库已有 ${result.skippedLibrary} 本，已自动剔除${result.skippedByName ? `（其中 ${result.skippedByName} 本按名称相近认定）` : ''}`);
      if (result.reused) parts.push(`复用本地已有 ${result.reused} 本`);
      if (result.skippedQueue) parts.push(`已在队列中 ${result.skippedQueue} 本`);
      state.readyText = result.message || parts.join(' · ');
      state.readyVisible = true;
      if (all || result.skippedLibrary) state.selected.clear();
      toast(result.added ? `已按书单顺序入队 ${result.added} 本${result.skippedLibrary ? `，已剔除书库已有的 ${result.skippedLibrary} 本` : ''}` : state.readyText);
      await refresh();
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.busyAction = '';
      if (state.detail) renderDetail();
      else syncControls();
    }
  }

  /* ---------- 已入库书籍主动重新下载 ---------- */
  async function redownload(book) {
    const detail = state.detail;
    if (!detail || state.busyAction) return;
    const matched = book.ownedBy === 'name' && book.ownedTitle
      ? `书库中已有《${book.ownedTitle}》，与本书书名或文件名关键词重合，默认视为已入库`
      : '书库中已有这本书';
    const choice = await confirmDialog({
      title: '重新下载这本书？',
      message: `${matched}，默认不会再次下载。\n\n确认后将忽略书库已有记录，重新加入下载队列；可能再次占用当日下载额度，下载完成后会更新书库中的这一本。`,
      confirmText: '仍要下载',
      cancelText: '取消',
    });
    if (choice !== 'confirm') return;
    state.busyAction = 'redownload';
    state.readyText = '';
    state.readyVisible = false;
    try {
      const result = await api('booklists/download', {
        url: detail.url, ids: [book.id], sameFormatOnly: state.sameFormatOnly, force: true,
      }, AbortSignal.timeout(120_000));
      const message = result.forced
        ? `已按你的要求重新加入下载队列：《${book.title}》`
        : `没有新的下载任务加入队列：《${book.title}》可能已在队列中或正在下载`;
      state.readyText = message;
      state.readyVisible = true;
      toast(message);
      await refresh();
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.busyAction = '';
      if (state.detail) renderDetail();
      else syncControls();
    }
  }

  /* ---------- 控件状态 ---------- */
  function syncControls() {
    const loading = state.loading;
    setBusy($('#booklists-submit'), loading);
    $('#booklists-refresh').disabled = loading;
    $('#booklists-order').disabled = loading;
    $('#booklists-language').disabled = loading;
    const detail = state.detail;
    const busy = Boolean(state.busyAction) || state.detailLoading;
    const queueMap = queueStateMap();
    const pending = detail ? state.books.filter(book => classify(book, queueMap) === 'pending').length : 0;
    const allButton = $('#booklist-download-all'), selectedButton = $('#booklist-download-selected');
    allButton.disabled = busy || !detail || pending === 0;
    $('#booklist-download-all-label').textContent = detail && pending === 0 && state.books.length
      ? '书库已全部收录'
      : `一键下载未入库（${pending}）`;
    selectedButton.disabled = busy || !detail || state.selected.size === 0;
    selectedButton.textContent = `下载所选（${state.selected.size}）`;
    $('#booklist-back').disabled = false;
  }

  /* ---------- 队列事件 ---------- */
  function onQueue() {
    if (!state.detail) return;
    const queueMap = queueStateMap();
    const activeUrls = new Set();
    for (const book of state.books) {
      const kind = classify(book, queueMap);
      if (kind === 'running' || kind === 'queued') activeUrls.add(book.url);
    }
    // 有书从队列中结束（完成/取消/失败）→ 静默刷新书库归属，让刚下载完的书变成「书库已有」
    const finished = [...state.activeUrls].some(url => !activeUrls.has(url));
    state.activeUrls = activeUrls;
    const signature = JSON.stringify([...activeUrls].sort());
    if (signature === state.activeSignature && !finished) return;
    state.activeSignature = signature;
    state.booksSignature = '';
    renderDetail();
    if (finished) scheduleOwnedReload();
  }

  /* ---------- 进入视图 ---------- */
  function enter() {
    fillOrders();
    applySameFormatUi();
    void loadLanguages();
    const detailOpen = Boolean(state.detail || state.detailLoading || state.detailError || state.detailMeta);
    if (!detailOpen && !state.loaded && !state.loading) void search(1);
    else if (detailOpen) renderDetail();
    else renderBrowse();
  }

  /* ---------- 事件绑定 ---------- */
  $('#booklists-form').addEventListener('submit', event => {
    event.preventDefault();
    if (state.loading) return;
    state.query = $('#booklists-query').value.trim();
    state.listScroll = 0;
    void search(1);
  });
  $('#booklists-order').addEventListener('change', event => {
    state.order = event.target.value;
    void search(1);
  });
  $('#booklists-language').addEventListener('change', event => {
    state.language = event.target.value;
    void search(1);
  });
  $('#booklists-refresh').addEventListener('click', event => {
    void task(event.currentTarget, () => search(state.page, { refresh: true }));
  });
  for (const [selector, delta] of [['#booklists-prev', -1], ['#booklists-next', 1]]) {
    $(selector).addEventListener('click', () => {
      const target = state.page + delta;
      if (target < 1) return;
      void search(target);
      window.scrollTo(0, 0);
    });
  }
  const grid = $('#booklists-grid');
  grid.addEventListener('click', event => {
    const card = event.target.closest('[data-open-booklist]');
    if (!card) return;
    const item = state.booklists[Number(card.dataset.openBooklist)];
    if (item) void openDetail(item);
  });
  grid.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-open-booklist]');
    if (!card) return;
    event.preventDefault();
    const item = state.booklists[Number(card.dataset.openBooklist)];
    if (item) void openDetail(item);
  });
  $('#booklist-back').addEventListener('click', backToList);
  $('#booklist-refresh-detail')?.addEventListener('click', event => {
    if (state.detailLoading) return;
    const url = state.detail?.sourceUrl || state.detail?.url || state.detailMeta?.url;
    if (!url) return;
    const meta = { ...(state.detailMeta || {}), ...(state.detail || {}), url, sourceUrl: url };
    void task(event.currentTarget, () => openDetail(meta, { refresh: true, keepScroll: true }));
  });
  $('#booklist-same-format').addEventListener('change', event => {
    state.sameFormatOnly = event.target.checked;
    try { localStorage.setItem('booknest.booklists.sameFormat', state.sameFormatOnly ? '1' : '0'); } catch { /* ignore */ }
    if (state.detail && !state.detailLoading) void reloadOwnedStatus();
  });
  $('#booklist-download-all').addEventListener('click', event => {
    void task(event.currentTarget, () => download(true));
  });
  $('#booklist-download-selected').addEventListener('click', event => {
    void task(event.currentTarget, () => download(false));
  });
  $('#booklist-books').addEventListener('change', event => {
    const id = event.target.dataset.bookId;
    if (!id) return;
    if (event.target.checked) state.selected.add(id); else state.selected.delete(id);
    renderDetail();
  });
  $('#booklist-select-all').addEventListener('change', event => {
    const queueMap = queueStateMap();
    if (event.target.checked) state.selected = new Set(state.books.filter(book => classify(book, queueMap) === 'pending').map(book => book.id));
    else state.selected.clear();
    state.booksSignature = '';
    renderDetail();
  });
  for (const [selector, delta] of [['#booklist-books-prev', -1], ['#booklist-books-next', 1]]) {
    $(selector).addEventListener('click', () => {
      state.booksPage += delta;
      state.booksSignature = '';
      renderDetail();
      $('#booklist-detail-title').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
  $('#booklist-detail-retry')?.addEventListener('click', event => {
    const meta = state.detailMeta;
    if (!meta || state.detailLoading) return;
    void task(event.currentTarget, async () => {
      state.detailError = '';
      await openDetail(meta);
    });
  });
  $('#booklist-detail-back')?.addEventListener('click', () => backToList());
  $('#booklist-books')?.addEventListener('click', event => {
    const redownloadId = event.target.closest?.('[data-book-redownload]')?.dataset.bookRedownload;
    if (redownloadId) {
      const book = state.books.find(item => item.id === redownloadId);
      if (book) void redownload(book);
      return;
    }
    const action = event.target.closest?.('[data-booklist-empty]')?.dataset.booklistEmpty;
    if (!action) return;
    if (action === 'back') { backToList(); return; }
    const meta = state.detailMeta;
    if (!meta || state.detailLoading) return;
    state.detailError = '';
    void openDetail(meta);
  });

  // 服务端读取大书单时通过 SSE 推送读取进度（已读本数 / 页数）。
  window.addEventListener('themed-booklists:progress', event => {
    const detail = event.detail || {};
    if (!state.detailLoading || state.detailMeta?.url !== detail.url) return;
    state.readProgress = { loaded: Number(detail.loaded) || 0, pages: Number(detail.pages) || 0, totalPages: Number(detail.totalPages) || null };
    updateReadingIndicator();
  });

  return { enter, onQueue, syncControls };
}
