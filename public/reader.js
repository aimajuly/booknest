// BookNest 应用内阅读器：EPUB / TXT / FB2 横向分页排版，PDF 内嵌原版式预览。
// 自动保存并恢复阅读位置；支持翻页（按钮 / 点击区域 / 滑动 / 滚轮 / 键盘）、目录、书签、
// 字体 / 字号 / 行距、背景主题与浮窗模式。
import { splitSpeechText, clampRate, pickVoice, formatCountdown, TTS_TIMER_MINUTES } from './tts.js';
import { createPdfViewer, loadPdfPrefs, parsePageInput } from './pdf-reader.js';

const READER_DEFAULTS = { theme: 'paper', fontSize: 18, fontFamily: 'serif', lineHeight: 1.8, textIndent: 0 };
const READER_HINT_KEY = 'booknest.reader.tapHint';
const readerEl = document.getElementById('reader');
const stage = document.getElementById('reader-stage');
const viewportEl = document.getElementById('reader-viewport');
const contentEl = document.getElementById('reader-content');
const pdfWrap = document.getElementById('reader-pdf');
const pdfViewport = document.getElementById('reader-pdf-viewport');
const pdfStatus = document.getElementById('reader-pdf-status');
const pdfStatusText = document.getElementById('reader-pdf-status-text');
const pdfBar = document.getElementById('reader-pdf-bar');
const pdfPrevButton = document.getElementById('pdf-prev');
const pdfNextButton = document.getElementById('pdf-next');
const pdfPageInput = document.getElementById('pdf-page-input');
const pdfPageTotal = document.getElementById('pdf-page-total');
const pdfZoomOut = document.getElementById('pdf-zoom-out');
const pdfZoomIn = document.getElementById('pdf-zoom-in');
const pdfZoomLevel = document.getElementById('pdf-zoom-level');
const pdfSettingsGroup = document.getElementById('reader-pdf-settings');
const pdfLayoutButtons = [...document.querySelectorAll('[data-pdf-layout]')];
const pdfZoomButtons = [...document.querySelectorAll('[data-pdf-zoom]')];
const pdfRotateButtons = [...document.querySelectorAll('[data-pdf-rotate]')];
const tocPanelSearch = document.querySelector('#reader-toc .reader-panel-search');
const tocTitle = document.getElementById('reader-toc-title');
const notesTabButton = document.getElementById('reader-tab-notes');
const loadingEl = document.getElementById('reader-loading');
const loadingText = document.getElementById('reader-loading-text');
const errorEl = document.getElementById('reader-error');
const errorTitle = document.getElementById('reader-error-title');
const errorText = document.getElementById('reader-error-text');
const titleEl = document.getElementById('reader-title');
const chapterLabel = document.getElementById('reader-chapter-label');
const tocPanel = document.getElementById('reader-toc');
const tocList = document.getElementById('reader-toc-list');
const searchInput = document.getElementById('reader-book-search');
const searchClear = document.getElementById('reader-book-search-clear');
const searchResults = document.getElementById('reader-search-results');
const bookmarksPanel = document.getElementById('reader-bookmarks');
const bookmarkList = document.getElementById('reader-bookmark-list');
const noteList = document.getElementById('reader-note-list');
const notesTools = document.getElementById('reader-notes-tools');
const exportFormat = document.getElementById('reader-export-format');
const exportNotesButton = document.getElementById('reader-export-notes');
const bookmarkTabCount = document.getElementById('reader-bookmark-tab-count');
const noteTabCount = document.getElementById('reader-note-tab-count');
const notesTabs = [...document.querySelectorAll('[data-reader-notes-tab]')];
const bookmarkHint = document.getElementById('reader-bookmark-hint');
const BOOKMARK_HINT_TEXT = bookmarkHint?.textContent || '';
const bookmarkCount = document.getElementById('reader-bookmark-count');
const selectionBar = document.getElementById('reader-selection');
const selectionEditor = document.getElementById('reader-selection-editor');
const selectionText = document.getElementById('reader-selection-text');
const selectionNoteButton = document.getElementById('reader-selection-note');
const selectionTranslateButton = document.getElementById('reader-selection-translate');
const selectionCopyButton = document.getElementById('reader-selection-copy');
const selectionSaveButton = document.getElementById('reader-selection-save');
const selectionCancelButton = document.getElementById('reader-selection-cancel');
const selectionColors = [...document.querySelectorAll('#reader-selection .reader-color-dot')];
const translateCard = document.getElementById('reader-translate-card');
const translateTitle = document.getElementById('reader-translate-title');
const translateSource = document.getElementById('reader-translate-source');
const translateBody = document.getElementById('reader-translate-body');
const translateCopyButton = document.getElementById('reader-translate-copy');
const translateRetryButton = document.getElementById('reader-translate-retry');
const translateCloseButton = document.getElementById('reader-translate-close');
const selectionAskButton = document.getElementById('reader-selection-ask');
const assistantToggle = document.getElementById('reader-assistant-toggle');
const assistantPanel = document.getElementById('reader-assistant');
const assistantMessages = document.getElementById('reader-assistant-messages');
const assistantForm = document.getElementById('reader-assistant-form');
const assistantInput = document.getElementById('reader-assistant-input');
const assistantSendButton = document.getElementById('reader-assistant-send');
const assistantSummaryButton = document.getElementById('reader-assistant-summary');
const assistantExplainButton = document.getElementById('reader-assistant-explain');
const assistantClearButton = document.getElementById('reader-assistant-clear');
const assistantConfig = document.getElementById('reader-assistant-config');
const assistantOpenConfigButton = document.getElementById('reader-assistant-open-config');
const appearancePanel = document.getElementById('reader-appearance');
const toastEl = document.getElementById('reader-toast');
const progressBar = document.getElementById('reader-progress-bar');
const progressText = document.getElementById('reader-progress-text');
const positionText = document.getElementById('reader-position-text');
const prevButton = document.getElementById('reader-prev');
const nextButton = document.getElementById('reader-next');
const tocToggle = document.getElementById('reader-toc-toggle');
const bookmarkToggle = document.getElementById('reader-bookmark-toggle');
const bookmarksToggle = document.getElementById('reader-bookmarks-toggle');
const appearanceToggle = document.getElementById('reader-appearance-toggle');
const fontRange = document.getElementById('reader-font-size');
const fontSizeValue = document.getElementById('reader-font-size-value');
const floatToggle = document.getElementById('reader-float-toggle');
const themeButtons = [...document.querySelectorAll('[data-reader-theme]')];
const fontButtons = [...document.querySelectorAll('[data-reader-font]')];
const lineButtons = [...document.querySelectorAll('[data-reader-line]')];
const indentButtons = [...document.querySelectorAll('[data-reader-indent]')];
const ttsToggle = document.getElementById('reader-tts-toggle');
const ttsPanel = document.getElementById('reader-tts-panel');
const ttsPlayButton = document.getElementById('reader-tts-play');
const ttsStopButton = document.getElementById('reader-tts-stop');
const ttsVoiceSelect = document.getElementById('reader-tts-voice');
const ttsRateSelect = document.getElementById('reader-tts-rate');
const ttsTimerSelect = document.getElementById('reader-tts-timer');
const ttsStatusEl = document.getElementById('reader-tts-status');
const ttsTimerStatus = document.getElementById('reader-tts-timer-status');

const state = {
  open: false, bookId: '', book: null, chapter: 0,
  page: 0, pages: 1, metrics: null,
  chromeHidden: false,
  settings: { ...READER_DEFAULTS }, bookmarks: [], notes: [], progress: null,
  notesTab: 'bookmarks', activeNoteId: '', pendingSelection: null,
  searchQuery: '', searchResults: [], chapterTexts: new Map(),
  token: 0, trigger: null, loading: false, pendingNoteId: '', pendingLocation: null, pageAnchor: null,
  footnoteLink: null,
  activePanel: '',
  progressTimer: null, settingsTimer: null, toastTimer: null,
  layoutTimer: 0, resizeTimer: 0,
  lastFocus: null, previousTitle: 'BookNest',
  pdf: null, pdfReady: false, pdfState: null, pdfOutline: [],
};

const tts = {
  supported: typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function',
  playing: false, paused: false, rate: 1, voiceURI: '', timerMinutes: 0, timerEndsAt: 0,
  chunks: [], index: 0, internalMove: false, timerId: 0, advanceTimer: 0, voicesBound: false,
};

const translateState = { text: '', mode: 'translate', result: null, loading: false, error: '', controller: null };
const footnoteEl = document.getElementById('reader-footnote');
const footnoteTitle = document.getElementById('reader-footnote-title');
const footnoteBody = document.getElementById('reader-footnote-body');
const footnoteClose = document.getElementById('reader-footnote-close');
const statsTracker = { seconds: 0, pages: 0, lastTick: Date.now(), lastActive: Date.now(), timerId: 0 };
const assistantState = { messages: [], history: [], pending: false, controller: null, aiConfigured: null };

function readerToast(message, timeout = 2600) {
  if (!toastEl) return;
  toastEl.textContent = message || '';
  toastEl.hidden = !message;
  clearTimeout(state.toastTimer);
  if (message) state.toastTimer = setTimeout(() => { toastEl.hidden = true; }, timeout);
}

async function readerApi(path, input, signal) {
  const options = input === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: JSON.stringify(input),
  };
  let response;
  try {
    response = await fetch(`/api/${path}`, { ...options, signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    if (error?.name === 'TimeoutError') throw new Error('请求超时，请稍后重试');
    throw new Error('无法连接本地服务，请确认 BookNest 仍在运行，然后重试');
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
  return data;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampSettings(input = {}) {
  const indent = Number(input.textIndent);
  return {
    theme: ['paper', 'sepia', 'green', 'dark', 'black'].includes(input.theme) ? input.theme : READER_DEFAULTS.theme,
    fontSize: Math.round(clamp(input.fontSize, 13, 30, READER_DEFAULTS.fontSize)),
    fontFamily: ['serif', 'sans', 'kai'].includes(input.fontFamily) ? input.fontFamily : READER_DEFAULTS.fontFamily,
    lineHeight: Math.round(clamp(input.lineHeight, 1.5, 2.2, READER_DEFAULTS.lineHeight) * 10) / 10,
    textIndent: [0, 2, 4].includes(indent) ? indent : READER_DEFAULTS.textIndent,
  };
}

function applySettings(input = state.settings) {
  state.settings = clampSettings({ ...state.settings, ...input });
  readerEl.dataset.theme = state.settings.theme;
  readerEl.dataset.font = state.settings.fontFamily;
  readerEl.style.setProperty('--reader-font-size', `${state.settings.fontSize}px`);
  readerEl.style.setProperty('--reader-line-height', String(state.settings.lineHeight));
  readerEl.style.setProperty('--reader-text-indent', state.settings.textIndent ? `${state.settings.textIndent}em` : '0');
  for (const button of themeButtons) button.setAttribute('aria-pressed', String(button.dataset.readerTheme === state.settings.theme));
  for (const button of fontButtons) button.setAttribute('aria-pressed', String(button.dataset.readerFont === state.settings.fontFamily));
  for (const button of lineButtons) button.setAttribute('aria-pressed', String(Number(button.dataset.readerLine) === state.settings.lineHeight));
  for (const button of indentButtons) button.setAttribute('aria-pressed', String(Number(button.dataset.readerIndent) === state.settings.textIndent));
  if (fontRange) fontRange.value = String(state.settings.fontSize);
  if (fontSizeValue) fontSizeValue.textContent = String(state.settings.fontSize);
}

function chapterTitle(chapter) {
  const title = String(chapter?.title || '').trim();
  return /^(cover|cover page|封面|封面页)$/i.test(title) ? '封面' : title;
}

function currentChapter() {
  return state.book?.chapters?.[state.chapter] || null;
}

function chapterCount() {
  return state.book?.chapters?.length || 0;
}

/* ---------------- 分页（多列横向排布） ---------------- */

function measureLayout() {
  if (!viewportEl || !contentEl) return null;
  const width = Math.floor(viewportEl.clientWidth);
  const height = Math.floor(viewportEl.clientHeight);
  if (width < 80 || height < 80) return null;
  const gap = Math.round(Math.min(72, Math.max(28, width * 0.07)));
  const stride = width + gap;
  contentEl.style.setProperty('--reader-page-w', `${width}px`);
  contentEl.style.setProperty('--reader-page-h', `${height}px`);
  contentEl.style.setProperty('--reader-gap', `${gap}px`);
  contentEl.style.setProperty('--reader-stride', `${stride}px`);
  state.metrics = { width, height, gap, stride };
  return state.metrics;
}

function measurePages() {
  const metrics = state.metrics;
  if (!metrics || !contentEl) return 1;
  const total = contentEl.scrollWidth;
  const count = Math.round((total + metrics.gap) / metrics.stride);
  return Number.isFinite(count) && count >= 1 ? count : 1;
}

function chapterFraction() {
  if (!state.pages) return 0;
  return Math.min(1, Math.max(0, (state.page + 1) / state.pages));
}

// 章节内位置比例（0 = 首页，1 = 末页），用于恢复进度、书签与响应尺寸变化
function positionRatio() {
  return state.pages > 1 ? state.page / (state.pages - 1) : 0;
}

function currentPercent() {
  const total = chapterCount();
  if (!total) return 0;
  return Math.min(1, Math.max(0, (state.chapter + chapterFraction()) / total));
}

function chapterTextLength() {
  if (!contentEl) return 0;
  let total = 0;
  const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) total += walker.currentNode.nodeValue.length;
  return total;
}

// 当前页第一段文字的章节内字符偏移：换字号、窗口尺寸或设备后仍能回到同一段内容
function offsetForPage(page = state.page) {
  if (!contentEl || !state.metrics || state.pages <= 1) return 0;
  const length = chapterTextLength();
  if (length <= 1) return 0;
  let low = 0, high = length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (pageForOffset(mid) < page) low = mid + 1;
    else high = mid;
  }
  return low;
}

function offsetForQuote(quote) {
  const needle = String(quote || '').replace(/\s+/g, ' ').trim();
  if (!needle || !contentEl) return -1;
  const text = contentEl.textContent || '';
  let normalized = '', pendingSpace = false;
  const map = [];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (/\s/.test(char)) { if (normalized) pendingSpace = true; continue; }
    if (pendingSpace) { normalized += ' '; map.push(index); pendingSpace = false; }
    normalized += char;
    map.push(index);
  }
  const found = normalized.indexOf(needle);
  return found >= 0 ? map[found] : -1;
}

function currentAnchor() {
  if (!contentEl || !state.book || state.book.kind !== 'chapters') return { offset: 0, anchor: '' };
  const offset = offsetForPage(state.page);
  const text = contentEl.textContent || '';
  return { offset, anchor: text.slice(offset, offset + 48).trim() };
}

function applyPageTransform(instant) {
  if (!contentEl) return;
  closeFootnote();
  if (instant) {
    contentEl.classList.add('no-anim');
    contentEl.style.setProperty('--reader-page', String(state.page));
    void contentEl.offsetWidth;
    contentEl.classList.remove('no-anim');
  } else {
    contentEl.style.setProperty('--reader-page', String(state.page));
  }
}

function setPage(index, { instant = false, save = true } = {}) {
  const target = Math.min(Math.max(0, state.pages - 1), Math.max(0, Math.trunc(Number(index) || 0)));
  const changed = target !== state.page;
  state.page = target;
  applyPageTransform(instant);
  updateProgressUi();
  state.pageAnchor = currentAnchor();
  if (save && changed) scheduleProgressSave();
  if (changed) {
    statsTracker.pages += 1;
    handleReaderMoved();
  }
  return changed;
}

function resolveAnchorPage(anchor) {
  if (!anchor || !contentEl || !state.metrics) return -1;
  let target = null;
  try { target = contentEl.querySelector(`[id="${CSS.escape(anchor)}"]`); } catch { target = null; }
  if (!target) return -1;
  const rect = target.getBoundingClientRect();
  const base = contentEl.getBoundingClientRect();
  const page = Math.floor((rect.left - base.left + 2) / state.metrics.stride);
  return Math.min(state.pages - 1, Math.max(0, page));
}

function repaginate({ anchor = '', ratio = null, page = null, offset = null, quote = '', instant = true } = {}) {
  if (!contentEl) return;
  const metrics = measureLayout();
  if (!metrics) return;
  state.pages = measurePages();
  let target = 0;
  let anchored = false;
  if (anchor) {
    const found = resolveAnchorPage(anchor);
    if (found >= 0) { target = found; anchored = true; }
  }
  if (!anchored && Number.isInteger(offset) && offset >= 0) {
    const length = chapterTextLength();
    if (offset < length || length === 0) {
      const found = pageForOffset(offset);
      if (found >= 0) { target = found; anchored = true; }
    }
  }
  if (!anchored && quote) {
    const foundOffset = offsetForQuote(quote);
    if (foundOffset >= 0) {
      const found = pageForOffset(foundOffset);
      if (found >= 0) { target = found; anchored = true; }
    }
  }
  if (!anchored) {
    if (page === 'last') target = state.pages - 1;
    else if (Number.isInteger(page)) target = page;
    else if (typeof ratio === 'number' && Number.isFinite(ratio)) target = Math.round(clamp(ratio, 0, 1, 0) * (state.pages - 1));
  }
  state.page = Math.min(state.pages - 1, Math.max(0, target));
  applyPageTransform(instant);
  updateProgressUi();
  state.pageAnchor = currentAnchor();
}

function updateProgressUi() {
  if (!state.book) return;
  if (state.book.kind === 'pdf') {
    const snap = state.pdfState;
    const total = Math.max(1, state.pdf?.total || snap?.total || state.pages || 1);
    const percent = snap ? snap.percent : state.page / total;
    progressBar.style.width = `${(Math.min(1, Math.max(0, percent)) * 100).toFixed(1)}%`;
    progressText.textContent = `${Math.round(Math.min(1, Math.max(0, percent)) * 100)}%`;
    const visible = snap?.spread || [state.page];
    const first = visible[0] ?? 0, last = visible[visible.length - 1] ?? first;
    positionText.textContent = visible.length > 1 ? `第 ${first + 1}–${last + 1} / ${total} 页` : `第 ${first + 1} / ${total} 页`;
    if (prevButton) prevButton.disabled = !state.pdfReady || !snap || Boolean(snap.atStart);
    if (nextButton) nextButton.disabled = !state.pdfReady || !snap || Boolean(snap.atEnd);
    updateBookmarkButton();
    highlightToc();
    syncPdfUi();
    return;
  }
  const total = chapterCount();
  const overall = total ? Math.min(1, (state.chapter + chapterFraction()) / total) : 0;
  progressBar.style.width = `${(overall * 100).toFixed(1)}%`;
  progressText.textContent = `${Math.round(overall * 100)}%`;
  positionText.textContent = `第 ${state.page + 1} / ${Math.max(1, state.pages)} 页`;
  const atStart = state.chapter <= 0 && state.page <= 0;
  const atEnd = state.chapter >= total - 1 && state.page >= state.pages - 1;
  if (prevButton) prevButton.disabled = atStart;
  if (nextButton) nextButton.disabled = atEnd;
  updateBookmarkButton();
  highlightToc();
}

function currentProgress() {
  if (state.book?.kind === 'pdf') {
    const total = Math.max(1, state.pdf?.total || state.pdfState?.total || state.pages || 1);
    const page = Math.min(total - 1, Math.max(0, state.page));
    const visible = state.pdf?.spread?.() || state.pdfState?.spread || [page];
    const last = visible[visible.length - 1] ?? page;
    return {
      chapter: page,
      ratio: total > 1 ? Math.round((page / (total - 1)) * 10000) / 10000 : 0,
      percent: Math.round(((last + 1) / total) * 10000) / 10000,
    };
  }
  const anchor = currentAnchor();
  return {
    chapter: state.chapter,
    ratio: Math.round(positionRatio() * 10000) / 10000,
    percent: Math.round(currentPercent() * 10000) / 10000,
    offset: anchor.offset,
    anchor: anchor.anchor,
  };
}

function sendState(payload, { keepalive = false } = {}) {
  return fetch('/api/reader/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
    body: JSON.stringify(payload),
    keepalive,
  }).then(async response => {
    if (!response.ok) {
      let message = '阅读状态保存失败';
      try { message = (await response.json()).error || message; } catch { /* keep message */ }
      throw new Error(message);
    }
    return response.json();
  });
}

function scheduleProgressSave() {
  if (!state.open || !state.book) return;
  clearTimeout(state.progressTimer);
  state.progressTimer = setTimeout(() => { void flushProgressSave(); }, 650);
}

async function flushProgressSave() {
  if (!state.open || !state.book || !state.bookId) return;
  if (state.book.kind === 'pdf' && !state.pdfReady) return;
  clearTimeout(state.progressTimer);
  const progress = currentProgress();
  state.progress = { ...progress, updatedAt: new Date().toISOString() };
  try {
    await sendState({ bookId: state.bookId, progress });
    window.dispatchEvent(new Event('booknest:reader-progress'));
  } catch {
    readerToast('阅读进度暂时无法同步，稍后会继续尝试保存');
  }
}

function saveBookmarks() {
  if (!state.open || !state.bookId) return;
  sendState({ bookId: state.bookId, bookmarks: state.bookmarks }).catch(() => {
    readerToast('书签暂时无法同步，请稍后重试');
  });
}

function scheduleSettingsSave() {
  clearTimeout(state.settingsTimer);
  state.settingsTimer = setTimeout(() => {
    sendState({ settings: state.settings }).catch(() => {
      readerToast('阅读设置暂时无法保存');
    });
  }, 300);
}

function flushSync() {
  if (!state.open || !state.bookId) return;
  try {
    void flushReadingStats({ keepalive: true });
    if (state.book?.kind !== 'pdf' || state.pdfReady) {
      const progress = currentProgress();
      void sendState({ bookId: state.bookId, progress, bookmarks: state.bookmarks, notes: state.notes }, { keepalive: true });
    }
  } catch { /* 页面关闭时忽略 */ }
}

/* ---------------- 语音朗读（自动翻页 + 定时关闭） ---------------- */

function ttsSavePrefs() {
  try {
    localStorage.setItem('booknest.reader.tts', JSON.stringify({
      rate: tts.rate, voiceURI: tts.voiceURI, timerMinutes: tts.timerMinutes,
    }));
  } catch { /* ignore */ }
}

function ttsLoadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('booknest.reader.tts') || 'null');
    if (saved && typeof saved === 'object') {
      tts.rate = clampRate(saved.rate, 1);
      tts.voiceURI = typeof saved.voiceURI === 'string' ? saved.voiceURI.slice(0, 200) : '';
      const minutes = Number(saved.timerMinutes);
      tts.timerMinutes = TTS_TIMER_MINUTES.includes(minutes) ? minutes : 0;
    }
  } catch { /* ignore */ }
  if (ttsRateSelect) ttsRateSelect.value = String(tts.rate);
  if (ttsTimerSelect) ttsTimerSelect.value = String(tts.timerMinutes);
}

function ttsVoices() {
  if (!tts.supported) return [];
  try { return window.speechSynthesis.getVoices() || []; } catch { return []; }
}

function renderTtsVoices() {
  if (!ttsVoiceSelect) return;
  const voices = ttsVoices();
  const preferred = pickVoice(voices, tts.voiceURI);
  const options = [];
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = preferred ? `自动（${preferred.name}）` : '系统默认语音';
  options.push(auto);
  const sorted = [...voices].sort((a, b) => Number(!/^zh/i.test(String(a.lang || ''))) - Number(!/^zh/i.test(String(b.lang || ''))));
  for (const voice of sorted) {
    if (!voice?.voiceURI) continue;
    const option = document.createElement('option');
    option.value = voice.voiceURI;
    option.textContent = `${voice.name || voice.voiceURI}${voice.lang ? ` · ${voice.lang}` : ''}`;
    options.push(option);
  }
  ttsVoiceSelect.replaceChildren(...options);
  ttsVoiceSelect.value = tts.voiceURI && voices.some(voice => voice.voiceURI === tts.voiceURI) ? tts.voiceURI : '';
}

function bindTtsVoices() {
  if (!tts.supported || tts.voicesBound) return;
  tts.voicesBound = true;
  try {
    window.speechSynthesis.addEventListener?.('voiceschanged', () => {
      renderTtsVoices();
      updateTtsUi();
    });
  } catch { /* 某些环境不支持事件监听 */ }
  renderTtsVoices();
}

function currentPageSpeech() {
  if (!contentEl || !state.book || state.book.kind !== 'chapters') return { text: '', offset: 0 };
  const text = contentEl.textContent || '';
  const offset = offsetForPage(state.page);
  return { text: text.slice(offset), offset };
}

function updateTtsUi() {
  const active = tts.playing;
  if (ttsToggle) ttsToggle.setAttribute('aria-pressed', String(active));
  if (ttsPlayButton) ttsPlayButton.textContent = !active ? '开始朗读' : tts.paused ? '继续' : '暂停';
  if (ttsStopButton) ttsStopButton.disabled = !active;
  if (ttsStatusEl) {
    ttsStatusEl.textContent = !active ? '就绪' : tts.paused ? '已暂停' : `正在朗读 · 第 ${state.page + 1} / ${Math.max(1, state.pages)} 页`;
  }
  if (ttsTimerStatus) {
    if (active && tts.timerEndsAt) {
      const remaining = tts.timerEndsAt - Date.now();
      ttsTimerStatus.textContent = remaining > 0 ? `将在 ${formatCountdown(remaining)} 后自动停止朗读` : '定时即将结束';
    } else {
      ttsTimerStatus.textContent = '朗读到页末会自动翻页；支持系统提供的中文语音。';
    }
  }
}

function ttsArmTimer() {
  clearInterval(tts.timerId);
  tts.timerId = 0;
  if (!tts.playing || !tts.timerMinutes) { tts.timerEndsAt = 0; return; }
  if (!tts.timerEndsAt) tts.timerEndsAt = Date.now() + tts.timerMinutes * 60000;
  tts.timerId = setInterval(() => {
    if (!tts.playing) {
      clearInterval(tts.timerId);
      tts.timerId = 0;
      tts.timerEndsAt = 0;
      updateTtsUi();
      return;
    }
    if (tts.timerEndsAt && Date.now() >= tts.timerEndsAt) {
      ttsStop();
      readerToast('定时朗读已结束');
      return;
    }
    updateTtsUi();
  }, 1000);
}

function ttsSpeakNext() {
  if (!tts.playing || tts.paused) return;
  if (tts.index >= tts.chunks.length) { ttsAdvanceChapter(); return; }
  const chunk = tts.chunks[tts.index++];
  const targetPage = pageForOffset(chunk.offset);
  if (targetPage >= 0 && targetPage !== state.page) {
    tts.internalMove = true;
    try { setPage(targetPage, { instant: false, save: true }); } finally { tts.internalMove = false; }
  }
  let utterance;
  try { utterance = new SpeechSynthesisUtterance(chunk.text); }
  catch {
    ttsStop();
    readerToast('当前环境不支持语音朗读');
    return;
  }
  const voice = pickVoice(ttsVoices(), tts.voiceURI);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || 'zh-CN';
  } else {
    utterance.lang = 'zh-CN';
  }
  utterance.rate = tts.rate;
  utterance.onend = () => { if (tts.playing && !tts.paused) ttsSpeakNext(); };
  utterance.onerror = event => {
    if (!tts.playing) return;
    if (event?.error === 'interrupted' || event?.error === 'canceled') return;
    ttsStop();
    readerToast('朗读中断，请检查系统语音设置');
  };
  try { window.speechSynthesis.speak(utterance); }
  catch {
    ttsStop();
    readerToast('当前环境无法启动语音朗读');
    return;
  }
  updateTtsUi();
}

function ttsSpeakCurrentPage() {
  if (!tts.supported || !tts.playing) return;
  const { text, offset } = currentPageSpeech();
  const chunks = splitSpeechText(text);
  if (!chunks.length) { ttsAdvanceChapter(); return; }
  let cursor = 0;
  tts.chunks = chunks.map(chunk => {
    const found = text.indexOf(chunk, cursor);
    const at = found >= 0 ? found : cursor;
    cursor = at + chunk.length;
    return { text: chunk, offset: offset + at };
  });
  tts.index = 0;
  ttsSpeakNext();
}

function ttsAdvanceChapter() {
  if (!tts.playing) return;
  if (state.chapter >= chapterCount() - 1) {
    ttsStop();
    readerToast('已朗读到全书末尾');
    return;
  }
  tts.internalMove = true;
  try { loadChapter(state.chapter + 1, { page: 0 }); } finally { tts.internalMove = false; }
  clearTimeout(tts.advanceTimer);
  tts.advanceTimer = setTimeout(() => {
    if (tts.playing && !tts.paused) ttsSpeakCurrentPage();
  }, 160);
  updateTtsUi();
}

function ttsStart() {
  if (!tts.supported) { readerToast('当前环境不支持语音朗读'); return; }
  if (!state.open || !state.book || state.book.kind !== 'chapters') return;
  if (state.book.comic) { readerToast('图片/漫画类书籍暂不支持语音朗读'); return; }
  try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  clearTimeout(tts.advanceTimer);
  tts.playing = true;
  tts.paused = false;
  tts.chunks = [];
  tts.index = 0;
  tts.timerEndsAt = 0;
  ttsArmTimer();
  ttsSpeakCurrentPage();
  updateTtsUi();
}

function ttsPause() {
  if (!tts.playing || tts.paused) return;
  tts.paused = true;
  try { window.speechSynthesis.pause(); } catch { /* ignore */ }
  updateTtsUi();
}

function ttsResume() {
  if (!tts.playing || !tts.paused) return;
  tts.paused = false;
  try { window.speechSynthesis.resume(); } catch { /* ignore */ }
  updateTtsUi();
}

function ttsStop() {
  clearTimeout(tts.advanceTimer);
  clearInterval(tts.timerId);
  tts.timerId = 0;
  tts.timerEndsAt = 0;
  const wasPlaying = tts.playing;
  tts.playing = false;
  tts.paused = false;
  tts.chunks = [];
  tts.index = 0;
  if (wasPlaying && tts.supported) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  updateTtsUi();
}

// 用户手动翻页 / 跳转时，从新位置继续朗读（朗读自身的自动翻页会置 internalMove 跳过）
function handleReaderMoved() {
  closeTranslateCard();
  if (!tts.playing || tts.internalMove || tts.paused) return;
  try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  clearTimeout(tts.advanceTimer);
  ttsSpeakCurrentPage();
  updateTtsUi();
}

/* ---------------- 划词翻译 / 词典 ---------------- */

function closeTranslateCard() {
  if (translateState.controller) {
    try { translateState.controller.abort(); } catch { /* ignore */ }
  }
  translateState.controller = null;
  translateState.text = '';
  translateState.result = null;
  translateState.loading = false;
  translateState.error = '';
  if (translateCard) translateCard.hidden = true;
}

function renderTranslateCard() {
  if (!translateCard) return;
  if (translateSource) translateSource.textContent = translateState.text;
  if (translateTitle) translateTitle.textContent = translateState.mode === 'dict' ? '词典释义' : '划词翻译';
  if (translateCopyButton) translateCopyButton.hidden = !translateState.result;
  if (translateRetryButton) translateRetryButton.hidden = !translateState.error;
  if (!translateBody) return;
  translateBody.replaceChildren();
  if (translateState.loading) {
    const loading = document.createElement('p');
    loading.className = 'reader-translate-loading';
    loading.textContent = '正在翻译…';
    translateBody.append(loading);
    return;
  }
  if (translateState.error) {
    const failed = document.createElement('p');
    failed.className = 'reader-translate-error';
    failed.textContent = translateState.error;
    translateBody.append(failed);
    return;
  }
  const result = translateState.result;
  if (!result) return;
  if (result.phonetic) {
    const phonetic = document.createElement('p');
    phonetic.className = 'reader-translate-phonetic';
    phonetic.textContent = result.phonetic;
    translateBody.append(phonetic);
  }
  const translation = document.createElement('p');
  translation.className = 'reader-translate-result';
  translation.textContent = result.translation || '';
  translateBody.append(translation);
  if (Array.isArray(result.meanings) && result.meanings.length) {
    const list = document.createElement('ul');
    list.className = 'reader-translate-meanings';
    for (const meaning of result.meanings.slice(0, 8)) {
      const item = document.createElement('li');
      if (meaning.pos) {
        const pos = document.createElement('b');
        pos.textContent = meaning.pos;
        item.append(pos);
      }
      item.append((meaning.defs || []).join('；'));
      list.append(item);
    }
    translateBody.append(list);
  }
  const provider = document.createElement('p');
  provider.className = 'reader-translate-provider';
  provider.textContent = `${result.providerLabel || '翻译'}${result.cached ? ' · 缓存结果' : ''} · 仅供参考`;
  translateBody.append(provider);
}

async function translateSelection(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!clean) { readerToast('请先选中要翻译的文字'); return; }
  const mode = /^[A-Za-z][A-Za-z'’-]*$/.test(clean) ? 'dict' : 'translate';
  if (translateState.controller) {
    try { translateState.controller.abort(); } catch { /* ignore */ }
  }
  const controller = new AbortController();
  translateState.controller = controller;
  translateState.text = clean;
  translateState.mode = mode;
  translateState.result = null;
  translateState.error = '';
  translateState.loading = true;
  hideSelectionBar();
  clearTextSelection();
  if (translateCard) translateCard.hidden = false;
  renderTranslateCard();
  try {
    const result = await readerApi('translate', { text: clean, mode }, controller.signal);
    if (controller.signal.aborted) return;
    translateState.result = result;
    translateState.loading = false;
    translateState.controller = null;
    renderTranslateCard();
  } catch (error) {
    if (error?.name === 'AbortError') return;
    translateState.loading = false;
    translateState.error = error?.message || '翻译失败，请稍后重试';
    translateState.controller = null;
    renderTranslateCard();
  }
}

/* ---------------- 阅读统计（活跃阅读时长与翻页数） ---------------- */

function statsTouchActivity() {
  statsTracker.lastActive = Date.now();
}

function statsReset() {
  statsTracker.seconds = 0;
  statsTracker.pages = 0;
  statsTracker.lastTick = Date.now();
  statsTracker.lastActive = Date.now();
}

function flushReadingStats({ keepalive = false } = {}) {
  if (!state.bookId) return Promise.resolve();
  const seconds = Math.round(statsTracker.seconds);
  const pages = statsTracker.pages;
  if (!seconds && !pages) return Promise.resolve();
  statsTracker.seconds = Math.max(0, statsTracker.seconds - seconds);
  statsTracker.pages = 0;
  try {
    return fetch('/api/reader/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify({ bookId: state.bookId, seconds, pages }),
      keepalive,
    }).catch(() => { /* 统计上报失败不影响阅读 */ });
  } catch {
    return Promise.resolve();
  }
}

function statsTick() {
  const now = Date.now();
  const elapsed = Math.min(15, Math.max(0, (now - statsTracker.lastTick) / 1000));
  statsTracker.lastTick = now;
  if (!state.open || !state.book || document.hidden) return;
  if (now - statsTracker.lastActive > 120000) return;
  statsTracker.seconds += elapsed;
  if (statsTracker.seconds >= 30 || statsTracker.pages >= 5) void flushReadingStats();
}

/* ---------------- AI 读书助手 ---------------- */

function renderAssistant() {
  if (!assistantMessages) return;
  if (!assistantState.messages.length && !assistantState.pending) {
    const empty = document.createElement('div');
    empty.className = 'reader-assistant-empty';
    const title = document.createElement('p');
    title.textContent = '可以让我总结本章、解释选中的文字，或直接提问。';
    const tips = document.createElement('ul');
    for (const tip of ['这一章讲了什么？', '解释一下这段文字的意思', '梳理主要人物与线索']) {
      const item = document.createElement('li');
      item.textContent = tip;
      tips.append(item);
    }
    empty.append(title, tips);
    assistantMessages.replaceChildren(empty);
    return;
  }
  const nodes = assistantState.messages.map(message => {
    const item = document.createElement('div');
    item.className = `reader-assistant-msg is-${message.role}` + (message.error ? ' is-error' : '');
    const role = document.createElement('span');
    role.className = 'reader-assistant-role';
    role.textContent = message.role === 'user' ? '你' : '助手';
    const body = document.createElement('div');
    body.className = 'reader-assistant-body';
    body.textContent = message.content;
    item.append(role, body);
    return item;
  });
  if (assistantState.pending) {
    const item = document.createElement('div');
    item.className = 'reader-assistant-msg is-assistant is-pending';
    const role = document.createElement('span');
    role.className = 'reader-assistant-role';
    role.textContent = '助手';
    const body = document.createElement('div');
    body.className = 'reader-assistant-body';
    body.textContent = '正在思考…';
    item.append(role, body);
    nodes.push(item);
  }
  assistantMessages.replaceChildren(...nodes);
  assistantMessages.scrollTop = assistantMessages.scrollHeight;
}

function resetAssistant() {
  if (assistantState.controller) {
    try { assistantState.controller.abort(); } catch { /* ignore */ }
  }
  assistantState.controller = null;
  assistantState.messages = [];
  assistantState.history = [];
  assistantState.pending = false;
  renderAssistant();
}

async function refreshAssistantConfig() {
  try {
    const data = await readerApi('ai');
    assistantState.aiConfigured = Boolean(data?.configured);
  } catch { assistantState.aiConfigured = null; }
  const blocked = assistantState.aiConfigured === false;
  if (assistantPanel) assistantPanel.dataset.aiConfigured = assistantState.aiConfigured === null ? 'unknown' : String(assistantState.aiConfigured);
  if (assistantConfig) assistantConfig.hidden = !blocked;
  for (const button of [assistantSummaryButton, assistantExplainButton, assistantSendButton]) {
    if (button) button.disabled = blocked;
  }
  if (assistantInput) assistantInput.disabled = blocked;
}

async function sendAssistant({ action = 'ask', question = '', text = '' } = {}) {
  if (!state.open || !state.book || state.book.kind !== 'chapters') return;
  if (state.book.comic) { readerToast('图片/漫画类书籍暂不支持读书助手'); return; }
  if (assistantState.pending) return;
  const cleanQuestion = String(question || '').trim().slice(0, 500);
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (action === 'ask' && !cleanQuestion) { readerToast('请输入问题'); return; }
  if (action === 'explain' && !cleanText) { readerToast('请先选中要解释的文字'); return; }
  const display = action === 'summary'
    ? '请总结本章内容'
    : action === 'explain'
      ? `请解释这段文字：“${cleanText.slice(0, 80)}${cleanText.length > 80 ? '…' : ''}”`
      : cleanQuestion;
  const history = assistantState.history.slice(-8);
  assistantState.messages.push({ role: 'user', content: display });
  assistantState.pending = true;
  const controller = new AbortController();
  assistantState.controller = controller;
  renderAssistant();
  try {
    const data = await readerApi('reader/assistant', {
      bookId: state.bookId, chapter: state.chapter, action,
      question: cleanQuestion, text: cleanText,
      excerpt: currentExcerpt().slice(0, 1500), history,
    }, controller.signal);
    if (controller.signal.aborted) return;
    const answer = String(data?.answer || '').trim() || '（AI 没有返回内容）';
    assistantState.messages.push({ role: 'assistant', content: answer });
    assistantState.history.push({ role: 'user', content: display }, { role: 'assistant', content: answer });
    if (assistantState.history.length > 16) assistantState.history = assistantState.history.slice(-16);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    assistantState.messages.push({ role: 'assistant', content: error?.message || 'AI 服务暂时不可用，请稍后重试', error: true });
  } finally {
    if (assistantState.controller === controller) {
      assistantState.controller = null;
      assistantState.pending = false;
      renderAssistant();
    }
  }
}

function showLoading(message = '正在打开书籍…') {
  state.loading = true;
  loadingText.textContent = message;
  loadingEl.hidden = false;
  errorEl.hidden = true;
  pdfWrap.hidden = true;
  pdfViewport?.replaceChildren();
  contentEl.hidden = true;
  contentEl.replaceChildren();
  disableReadingControls(true);
}

function showError(message, { title = '无法打开这本书' } = {}) {
  state.loading = false;
  loadingEl.hidden = true;
  contentEl.hidden = true;
  pdfWrap.hidden = true;
  errorTitle.textContent = title;
  errorText.textContent = message || '请稍后重试。';
  errorEl.hidden = false;
  disableReadingControls(true);
  document.getElementById('reader-retry').hidden = false;
}

function hideError() {
  errorEl.hidden = true;
}

function disableReadingControls(disabled) {
  if (tocToggle) tocToggle.disabled = disabled;
  if (bookmarkToggle) bookmarkToggle.disabled = disabled;
  if (bookmarksToggle) bookmarksToggle.disabled = disabled;
  if (appearanceToggle) appearanceToggle.disabled = disabled;
  if (ttsToggle) ttsToggle.disabled = disabled;
  if (assistantToggle) assistantToggle.disabled = disabled;
  if (prevButton) prevButton.disabled = disabled;
  if (nextButton) nextButton.disabled = disabled;
}

function renderBookMeta() {
  const book = state.book;
  titleEl.textContent = book?.title || '书籍';
  document.title = document.documentElement.dataset.floatWindow === '1'
    ? `${book?.title || '阅读'} · 浮窗阅读`
    : `${book?.title || '阅读'} · BookNest`;
  if (book?.kind === 'pdf') {
    chapterLabel.textContent = 'PDF';
    return;
  }
  const author = book?.author ? `${book.author} · ` : '';
  chapterLabel.textContent = `${author}${book?.format || ''}`.replace(/ · $/, '');
}

function closePanels(except = '') {
  closeFootnote();
  state.activePanel = except || '';
  if (tocPanel) tocPanel.hidden = except !== 'toc';
  if (bookmarksPanel) bookmarksPanel.hidden = except !== 'bookmarks';
  if (appearancePanel) appearancePanel.hidden = except !== 'appearance';
  if (ttsPanel) ttsPanel.hidden = except !== 'tts';
  if (assistantPanel) assistantPanel.hidden = except !== 'assistant';
  tocToggle?.setAttribute('aria-expanded', String(except === 'toc'));
  bookmarksToggle?.setAttribute('aria-expanded', String(except === 'bookmarks'));
  appearanceToggle?.setAttribute('aria-expanded', String(except === 'appearance'));
  ttsToggle?.setAttribute('aria-expanded', String(except === 'tts'));
  assistantToggle?.setAttribute('aria-expanded', String(except === 'assistant'));
}

function togglePanel(panel) {
  if (!state.book) return;
  if (state.book.kind === 'pdf' && panel !== 'toc' && panel !== 'bookmarks' && panel !== 'appearance') return;
  if (panel === 'toc') renderToc();
  if (panel === 'bookmarks') {
    // 从工具栏打开书签与笔记面板时先显示书签页；点击正文高亮则直接定位到笔记页
    if (state.activePanel !== 'bookmarks' || state.book.kind === 'pdf') state.notesTab = 'bookmarks';
    renderNotesPanel();
  }
  if (panel === 'tts') {
    renderTtsVoices();
    updateTtsUi();
  }
  if (panel === 'assistant') renderAssistant();
  closePanels(state.activePanel === panel ? '' : panel);
}

function setChromeHidden(hidden) {
  const next = Boolean(hidden);
  if (state.chromeHidden === next) return;
  state.chromeHidden = next;
  readerEl.dataset.chrome = next ? 'hidden' : 'visible';
  if (next) {
    closePanels();
    const active = document.activeElement;
    if (active && active !== readerEl && (active.closest?.('.reader-bar') || active.closest?.('.reader-foot'))) {
      readerEl.focus({ preventScroll: true });
    }
  }
}

function activeTocEntry() {
  if (state.book?.kind === 'pdf') {
    const outline = state.pdfOutline || [];
    let found = -1;
    for (let index = 0; index < outline.length; index++) {
      if (outline[index].page <= state.page) found = index;
      else break;
    }
    return found;
  }
  const toc = state.book?.toc || [];
  let found = -1;
  for (let index = 0; index < toc.length; index++) {
    if (toc[index].chapter <= state.chapter) found = index;
    else break;
  }
  return found;
}

function renderToc() {
  if (!tocList || !state.book) return;
  if (state.book.kind === 'pdf') { renderPdfToc(); return; }
  const toc = state.book.toc?.length
    ? state.book.toc
    : state.book.chapters.map((chapter, index) => ({ title: chapter.title, depth: 1, chapter: index, anchor: '' }));
  if (!toc.length) {
    const empty = document.createElement('p');
    empty.className = 'reader-toc-empty';
    empty.textContent = '这本书没有可用的目录信息。';
    tocList.replaceChildren(empty);
    return;
  }
  const current = activeTocEntry();
  tocList.replaceChildren(...toc.map((entry, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reader-toc-item' + (index === current ? ' is-current' : '');
    button.dataset.tocIndex = String(index);
    button.textContent = chapterTitle({ title: entry.title }) || entry.title;
    button.style.setProperty('--toc-depth', String(Math.min(6, Math.max(0, (entry.depth || 1) - 1))));
    button.style.paddingInlineStart = `${10 + Math.min(5, Math.max(0, (entry.depth || 1) - 1)) * 14}px`;
    button.setAttribute('aria-current', index === current ? 'true' : 'false');
    button.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 700px)').matches) closePanels();
      jumpToLocation({ chapter: entry.chapter, anchor: entry.anchor });
    });
    return button;
  }));
}

function highlightToc() {
  if (!tocList || tocPanel?.hidden || !state.book) return;
  const current = activeTocEntry();
  for (const item of tocList.querySelectorAll('.reader-toc-item')) {
    const isCurrent = Number(item.dataset.tocIndex) === current;
    item.classList.toggle('is-current', isCurrent);
    item.setAttribute('aria-current', isCurrent ? 'true' : 'false');
  }
}

function currentExcerpt() {
  if (!viewportEl || !contentEl) return '';
  const view = viewportEl.getBoundingClientRect();
  const blocks = contentEl.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, pre, figcaption');
  for (const block of blocks) {
    const rect = block.getBoundingClientRect();
    if (rect.right <= view.left + 1 || rect.left >= view.right - 1) continue;
    if (rect.bottom <= view.top + 1 || rect.top >= view.bottom - 1) continue;
    const text = (block.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 84);
  }
  return currentChapter()?.title || '';
}

function bookmarkPage(bookmark) {
  if (state.pages <= 1) return 0;
  if (Number.isInteger(bookmark.offset) && bookmark.offset >= 0 && state.book?.kind === 'chapters') {
    const length = chapterTextLength();
    if (bookmark.offset < length || length === 0) {
      const page = pageForOffset(bookmark.offset);
      if (page >= 0) return page;
    }
  }
  if (bookmark.anchor && state.book?.kind === 'chapters') {
    const offset = offsetForQuote(bookmark.anchor);
    if (offset >= 0) {
      const page = pageForOffset(offset);
      if (page >= 0) return page;
    }
  }
  return Math.round(clamp(bookmark.ratio, 0, 1, 0) * (state.pages - 1));
}

function currentBookmark() {
  if (state.book?.kind === 'pdf') return state.bookmarks.find(bookmark => bookmark.chapter === state.page) || null;
  return state.bookmarks.find(bookmark => bookmark.chapter === state.chapter && bookmarkPage(bookmark) === state.page) || null;
}

function updateBookmarkButton() {
  if (!bookmarkToggle) return;
  const bookmarked = Boolean(currentBookmark());
  bookmarkToggle.setAttribute('aria-pressed', String(bookmarked));
  bookmarkToggle.setAttribute('aria-label', bookmarked ? '移除当前页书签' : '添加当前页书签');
  bookmarkToggle.title = bookmarked ? '移除当前页书签' : '添加当前页书签';
  if (bookmarkCount) {
    bookmarkCount.hidden = state.bookmarks.length === 0;
    bookmarkCount.textContent = String(state.bookmarks.length);
  }
  updateNotesTabCounts();
  if (bookmarkHint) bookmarkHint.hidden = state.bookmarks.length > 0 || state.notes.length > 0;
}

function toggleBookmark() {
  if (!state.book) return;
  const existing = currentBookmark();
  if (existing) {
    state.bookmarks = state.bookmarks.filter(bookmark => bookmark.id !== existing.id);
    saveBookmarks();
    renderBookmarks();
    updateBookmarkButton();
    readerToast('已移除书签');
    return;
  }
  if (state.book.kind === 'pdf') {
    if (!state.pdf || !state.pdfReady) return;
    const progress = currentProgress();
    const visible = state.pdf.spread();
    const first = visible[0], last = visible[visible.length - 1];
    const range = visible.length > 1 ? `第 ${first + 1}–${last + 1} 页` : `第 ${first + 1} 页`;
    const outlineTitle = state.pdf.outlineTitleFor(state.page);
    state.bookmarks.push({
      id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      chapter: state.page,
      ratio: progress.ratio,
      percent: progress.percent,
      label: outlineTitle || range,
      excerpt: outlineTitle ? `${range} · 共 ${state.pdf.total} 页` : `共 ${state.pdf.total} 页`,
      createdAt: new Date().toISOString(),
    });
    state.bookmarks.sort((a, b) => a.chapter - b.chapter || a.ratio - b.ratio);
    saveBookmarks();
    renderBookmarks();
    updateBookmarkButton();
    readerToast('已添加书签');
    return;
  }
  const chapter = currentChapter();
  const progress = currentProgress();
  state.bookmarks.push({
    id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    chapter: state.chapter,
    ratio: progress.ratio,
    percent: progress.percent,
    offset: progress.offset,
    anchor: progress.anchor,
    label: chapter?.title || `第 ${state.chapter + 1} 章`,
    excerpt: currentExcerpt(),
    createdAt: new Date().toISOString(),
  });
  state.bookmarks.sort((a, b) => a.chapter - b.chapter || a.ratio - b.ratio);
  saveBookmarks();
  renderBookmarks();
  updateBookmarkButton();
  readerToast('已添加书签');
}

/* ---------------- 划线 / 想法批注 ---------------- */
const NOTE_COLOR_LABELS = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色' };

function saveNotes() {
  if (!state.open || !state.bookId) return;
  sendState({ bookId: state.bookId, notes: state.notes }).catch(() => {
    readerToast('笔记暂时无法同步，请稍后重试');
  });
}

function updateNotesTabCounts() {
  const bookmarks = state.bookmarks.length, notes = state.notes.length;
  if (bookmarkTabCount) { bookmarkTabCount.textContent = String(bookmarks); bookmarkTabCount.hidden = bookmarks === 0; }
  if (noteTabCount) { noteTabCount.textContent = String(notes); noteTabCount.hidden = notes === 0; }
}

function setNotesTab(tab) {
  const pdf = state.book?.kind === 'pdf';
  state.notesTab = tab === 'notes' && !pdf ? 'notes' : 'bookmarks';
  for (const button of notesTabs) button.setAttribute('aria-selected', String(button.dataset.readerNotesTab === state.notesTab));
  if (bookmarkList) bookmarkList.hidden = state.notesTab !== 'bookmarks';
  if (noteList) noteList.hidden = state.notesTab !== 'notes';
  if (notesTools) notesTools.hidden = state.notesTab !== 'notes';
}

function offsetToPoint(offset) {
  if (!contentEl) return null;
  let pos = 0, last = null;
  const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length;
    if (offset <= pos + len) return { node, offset: Math.max(0, offset - pos) };
    pos += len;
    last = { node, offset: len };
  }
  return last;
}

// 以章节纯文本字符偏移计算选区（与 Range.toString 的 UTF-16 计数一致）
function rangeOffsets(range) {
  try {
    const pre = document.createRange();
    pre.selectNodeContents(contentEl);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = pre.toString().length;
    pre.setEnd(range.endContainer, range.endOffset);
    const end = pre.toString().length;
    return end > start ? { start, end } : null;
  } catch { return null; }
}

function wrapTextRange(start, end, { className, note = null, skipSelector = '' }) {
  if (!contentEl) return 0;
  const segments = [];
  const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  let node, pos = 0;
  while ((node = walker.nextNode())) {
    const nodeStart = pos, len = node.nodeValue.length;
    pos += len;
    if (skipSelector && node.parentElement?.closest(skipSelector)) continue;
    const from = Math.max(start, nodeStart), to = Math.min(end, nodeStart + len);
    if (to > from) segments.push({ node, from: from - nodeStart, to: to - nodeStart });
  }
  let wrapped = 0;
  for (const segment of segments) {
    const textNode = segment.node;
    if (!textNode.isConnected) continue;
    const value = textNode.nodeValue;
    if (segment.from >= segment.to || segment.to > value.length) continue;
    const mark = document.createElement('mark');
    mark.className = className;
    if (note) {
      mark.dataset.noteId = note.id;
      mark.dataset.color = note.color;
      if (note.note) mark.title = note.note.slice(0, 200);
    }
    mark.textContent = value.slice(segment.from, segment.to);
    const fragment = document.createDocumentFragment();
    const before = value.slice(0, segment.from), after = value.slice(segment.to);
    if (before) fragment.append(before);
    fragment.append(mark);
    if (after) fragment.append(after);
    textNode.replaceWith(fragment);
    wrapped++;
  }
  return wrapped;
}

function unwrapMarks(selector) {
  if (!contentEl) return;
  for (const mark of contentEl.querySelectorAll(selector)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    mark.remove();
  }
}

function clearNoteMarks() {
  unwrapMarks('mark.reader-note-mark');
  contentEl?.normalize();
}

function applyNoteMarks() {
  if (!contentEl || !state.book || state.book.kind === 'pdf') return;
  clearNoteMarks();
  for (const note of state.notes) {
    if (note.chapter !== state.chapter) continue;
    wrapTextRange(note.start, note.end, { className: 'reader-note-mark', note, skipSelector: 'mark.reader-note-mark' });
  }
}

function removeSearchHitMark() {
  unwrapMarks('mark.reader-search-hit');
  contentEl?.normalize();
}

function flashNoteMarks(noteId) {
  if (!contentEl || !noteId) return;
  const marks = contentEl.querySelectorAll(`mark.reader-note-mark[data-note-id="${CSS.escape(noteId)}"]`);
  for (const mark of marks) mark.classList.add('is-flash');
  setTimeout(() => { for (const mark of marks) mark.classList.remove('is-flash'); }, 1400);
}

function pageForOffset(offset) {
  if (!contentEl || !state.metrics) return -1;
  const point = offsetToPoint(offset);
  if (!point) return -1;
  const max = Math.max(0, point.node.nodeValue.length - 1);
  const start = Math.min(point.offset, max);
  let rect = null;
  try {
    const range = document.createRange();
    range.setStart(point.node, start);
    range.setEnd(point.node, Math.min(point.node.nodeValue.length, start + 1));
    rect = range.getBoundingClientRect();
  } catch { rect = null; }
  if (!rect || (!rect.width && !rect.height)) {
    const el = point.node.parentElement;
    if (!el) return -1;
    rect = el.getBoundingClientRect();
  }
  const base = contentEl.getBoundingClientRect();
  return Math.min(state.pages - 1, Math.max(0, Math.floor((rect.left - base.left + 2) / state.metrics.stride)));
}

function clearTextSelection() {
  try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
}

function hideSelectionBar() {
  if (!selectionBar || selectionBar.hidden) return;
  selectionBar.hidden = true;
  if (selectionEditor) selectionEditor.hidden = true;
  state.pendingSelection = null;
  suppressClickUntil = performance.now() + 180;
}

function positionSelectionBar(rect) {
  if (!selectionBar) return;
  selectionBar.hidden = false;
  selectionBar.style.visibility = 'hidden';
  const width = selectionBar.offsetWidth || 280;
  const height = selectionBar.offsetHeight || 44;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.min(Math.max(8, window.innerWidth - width - 8), Math.max(8, left));
  let top = rect.top - height - 10;
  if (top < 58) top = Math.min(window.innerHeight - height - 16, rect.bottom + 10);
  selectionBar.style.left = `${Math.round(left)}px`;
  selectionBar.style.top = `${Math.max(8, Math.round(top))}px`;
  selectionBar.style.visibility = '';
}

let selectionTimer = 0;
function evaluateSelection() {
  if (!state.open || !state.book || state.book.kind !== 'chapters') return hideSelectionBar();
  if (selectionBar && !selectionBar.hidden && selectionBar.contains(document.activeElement)) return;
  if (state.pendingSelection && selectionEditor && !selectionEditor.hidden) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return hideSelectionBar();
  const range = selection.getRangeAt(0);
  if (!contentEl || !contentEl.contains(range.commonAncestorContainer) || range.commonAncestorContainer === contentEl) return hideSelectionBar();
  const raw = range.toString();
  if (!raw.trim()) return hideSelectionBar();
  const offsets = rangeOffsets(range);
  if (!offsets) return hideSelectionBar();
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!text) return hideSelectionBar();
  const rects = range.getClientRects();
  const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
  const same = state.pendingSelection
    && state.pendingSelection.chapter === state.chapter
    && state.pendingSelection.start === offsets.start
    && state.pendingSelection.end === offsets.end;
  if (!same) {
    if (selectionEditor) selectionEditor.hidden = true;
    if (selectionText) selectionText.value = '';
    state.pendingSelection = {
      chapter: state.chapter, start: offsets.start, end: offsets.end, text,
      ratio: positionRatio(), percent: currentPercent(), color: 'yellow',
    };
    syncSelectionColors('yellow');
  }
  positionSelectionBar({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height });
}

function syncSelectionColors(active) {
  for (const dot of selectionColors) {
    const pressed = dot.dataset.noteColor === active;
    dot.setAttribute('aria-pressed', String(pressed));
    dot.classList.toggle('is-active', pressed);
  }
}

function createNoteFromSelection(color, noteText = '') {
  const pending = state.pendingSelection;
  if (!pending || pending.chapter !== state.chapter) {
    readerToast('请先选中要标记的文字');
    hideSelectionBar();
    return;
  }
  const palette = ['yellow', 'green', 'blue', 'pink'];
  const chosen = palette.includes(color) ? color : 'yellow';
  const cleaned = String(noteText || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const existing = state.notes.find(item => item.chapter === pending.chapter && item.start < pending.end && item.end > pending.start);
  if (existing) {
    if (cleaned && !existing.note) {
      existing.note = cleaned;
      existing.color = chosen;
      existing.updatedAt = new Date().toISOString();
      saveNotes();
      applyNoteMarks();
      renderNotes();
      flashNoteMarks(existing.id);
      readerToast('已为划线补充想法');
    } else {
      readerToast('这段文字已标记，可在笔记面板中编辑或删除');
    }
    clearTextSelection();
    hideSelectionBar();
    return;
  }
  const stamp = new Date().toISOString();
  const entry = {
    id: `nt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    chapter: pending.chapter,
    chapterTitle: chapterTitle(currentChapter()),
    start: pending.start,
    end: pending.end,
    ratio: Math.round(pending.ratio * 10000) / 10000,
    percent: Math.round(pending.percent * 10000) / 10000,
    text: pending.text,
    note: cleaned,
    color: chosen,
    createdAt: stamp,
    updatedAt: stamp,
  };
  state.notes.push(entry);
  state.notes.sort((a, b) => a.chapter - b.chapter || a.start - b.start || a.end - b.end);
  state.activeNoteId = entry.id;
  saveNotes();
  applyNoteMarks();
  renderNotes();
  flashNoteMarks(entry.id);
  clearTextSelection();
  hideSelectionBar();
  readerToast(cleaned ? '已添加想法' : '已添加划线');
}

function updateNote(id, patch = {}) {
  const note = state.notes.find(item => item.id === id);
  if (!note) return;
  if (Object.hasOwn(patch, 'note')) note.note = String(patch.note || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (patch.color && ['yellow', 'green', 'blue', 'pink'].includes(patch.color)) note.color = patch.color;
  note.updatedAt = new Date().toISOString();
  saveNotes();
  applyNoteMarks();
  renderNotes();
  flashNoteMarks(id);
  readerToast(note.note ? '已保存想法' : '已保存划线');
}

function deleteNote(id) {
  const before = state.notes.length;
  state.notes = state.notes.filter(item => item.id !== id);
  if (state.notes.length === before) return;
  if (state.activeNoteId === id) state.activeNoteId = '';
  saveNotes();
  applyNoteMarks();
  renderNotes();
  updateBookmarkButton();
  readerToast('已删除笔记');
}

function noteLocationLabel(note) {
  const total = chapterCount();
  const chapter = state.book?.chapters?.[note.chapter];
  const title = chapter ? chapterTitle(chapter) : '';
  const percent = Math.round((note.percent || 0) * 100);
  const time = formatBookmarkTime(note.createdAt);
  return [`第 ${note.chapter + 1} / ${Math.max(1, total)} 章${title ? ' · ' + title : ''}`, `${percent}%`, time].filter(Boolean).join(' · ');
}

function renderNotes() {
  updateNotesTabCounts();
  if (!noteList) return;
  if (!state.notes.length) {
    const empty = document.createElement('p');
    empty.className = 'reader-note-empty';
    empty.textContent = '还没有划线或想法。阅读时选中文字，在弹出的工具条里可以划线、写想法或复制。';
    noteList.replaceChildren(empty);
    return;
  }
  noteList.replaceChildren(...state.notes.map(note => {
    const item = document.createElement('div');
    item.className = 'reader-note-item' + (state.activeNoteId === note.id ? ' is-active' : '');
    item.dataset.noteId = note.id;
    const swatch = document.createElement('span');
    swatch.className = 'reader-note-swatch';
    swatch.dataset.color = note.color;
    const main = document.createElement('div');
    main.className = 'reader-note-main';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'reader-note-open';
    const meta = document.createElement('strong');
    meta.textContent = noteLocationLabel(note);
    const quote = document.createElement('span');
    quote.className = 'reader-note-quote';
    quote.textContent = `“${note.text}”`;
    const thought = document.createElement('p');
    thought.className = 'reader-note-thought';
    thought.textContent = note.note || '';
    thought.hidden = !note.note;
    open.append(meta, quote, thought);
    open.addEventListener('click', () => jumpToNote(note.id));

    const editor = document.createElement('div');
    editor.className = 'reader-note-editor';
    editor.hidden = true;
    const textarea = document.createElement('textarea');
    textarea.rows = 3;
    textarea.maxLength = 600;
    textarea.placeholder = '写下想法…';
    textarea.setAttribute('aria-label', '编辑想法');
    textarea.value = note.note || '';
    const editorRow = document.createElement('div');
    editorRow.className = 'reader-note-editor-row';
    let color = note.color;
    const dots = ['yellow', 'green', 'blue', 'pink'].map(value => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'reader-color-dot';
      dot.dataset.noteColor = value;
      dot.setAttribute('aria-label', `${NOTE_COLOR_LABELS[value]}划线`);
      dot.setAttribute('aria-pressed', String(value === color));
      dot.addEventListener('click', () => {
        color = value;
        for (const other of dots) other.setAttribute('aria-pressed', String(other.dataset.noteColor === color));
      });
      return dot;
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'reader-note-action';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => { editor.hidden = true; });
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'reader-note-action primary';
    save.textContent = '保存';
    save.addEventListener('click', () => updateNote(note.id, { note: textarea.value, color }));
    editorRow.append(...dots, cancel, save);
    editor.append(textarea, editorRow);
    main.append(open, editor);

    const actions = document.createElement('div');
    actions.className = 'reader-note-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.dataset.noteAction = 'edit';
    edit.textContent = '编辑';
    edit.addEventListener('click', () => {
      const opening = editor.hidden;
      editor.hidden = !opening;
      if (opening) { textarea.value = note.note || ''; textarea.focus(); }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.dataset.noteAction = 'delete';
    remove.textContent = '删除';
    remove.addEventListener('click', () => deleteNote(note.id));
    actions.append(edit, remove);
    item.append(swatch, main, actions);
    return item;
  }));
}

function renderNotesPanel() {
  updateNotesTabCounts();
  setNotesTab(state.notesTab);
  renderBookmarks();
  renderNotes();
}

function jumpToNote(id) {
  const note = state.notes.find(item => item.id === id);
  if (!note || !state.book || state.book.kind !== 'chapters') return;
  state.activeNoteId = id;
  if (window.matchMedia('(max-width: 700px)').matches) closePanels();
  if (note.chapter !== state.chapter) loadChapter(note.chapter);
  removeSearchHitMark();
  const page = pageForOffset(note.start);
  if (page >= 0) setPage(page, { instant: true, save: true });
  flashNoteMarks(note.id);
  if (!bookmarksPanel?.hidden) renderNotes();
}

let selectionChangeTimer = 0;
document.addEventListener('selectionchange', () => {
  if (!state.open) return;
  clearTimeout(selectionChangeTimer);
  selectionChangeTimer = setTimeout(evaluateSelection, 110);
});

/* ---------------- 本书搜索 ---------------- */
let searchTimer = 0;
let searchJumpIndex = -1;

function chapterText(index) {
  if (state.chapterTexts.has(index)) return state.chapterTexts.get(index);
  const chapter = state.book?.chapters?.[index];
  let text = '';
  if (chapter?.html) {
    try {
      const doc = new DOMParser().parseFromString(`<body>${chapter.html}</body>`, 'text/html');
      text = doc.body?.textContent || '';
    } catch { text = ''; }
  }
  state.chapterTexts.set(index, text);
  return text;
}

function searchQueryChanged() {
  const query = (searchInput?.value || '').trim();
  state.searchQuery = query;
  searchJumpIndex = -1;
  if (searchClear) searchClear.hidden = !query;
  if (!query) {
    state.searchResults = [];
    if (searchResults) { searchResults.hidden = true; searchResults.replaceChildren(); }
    if (tocList) tocList.hidden = false;
    return;
  }
  const needle = query.toLowerCase();
  const total = chapterCount();
  const limit = 80;
  const found = [];
  let truncated = false;
  for (let chapter = 0; chapter < total; chapter++) {
    const text = chapterText(chapter);
    const lower = text.toLowerCase();
    let from = 0;
    for (;;) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      if (found.length >= limit) { truncated = true; break; }
      found.push({ chapter, start: index, end: index + needle.length });
      from = index + Math.max(1, needle.length);
    }
    if (truncated) break;
  }
  state.searchResults = found;
  renderSearchResults(query, found, truncated, total);
}

function renderSearchResults(query, results, truncated, chapterTotal) {
  if (!searchResults) return;
  if (tocList) tocList.hidden = true;
  searchResults.hidden = false;
  if (!results.length) {
    const empty = document.createElement('p');
    empty.className = 'reader-search-empty';
    empty.textContent = `没有找到「${query}」`;
    searchResults.replaceChildren(empty);
    return;
  }
  const fragment = document.createDocumentFragment();
  const summary = document.createElement('p');
  summary.className = 'reader-search-summary';
  summary.textContent = `找到 ${results.length} 处${truncated ? `（仅显示前 ${results.length} 处）` : ''} · 点击或用回车跳转`;
  fragment.append(summary);
  results.forEach((result, index) => {
    const text = chapterText(result.chapter);
    const before = text.slice(Math.max(0, result.start - 24), result.start).replace(/\s+/g, ' ').replace(/^\s+/, '');
    const after = text.slice(result.end, result.end + 34).replace(/\s+/g, ' ').replace(/\s+$/, '');
    const matchText = text.slice(result.start, result.end).replace(/\s+/g, ' ');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reader-search-hit';
    button.dataset.searchIndex = String(index);
    const label = document.createElement('strong');
    const chapter = state.book?.chapters?.[result.chapter];
    label.textContent = `第 ${result.chapter + 1} / ${chapterTotal} 章${chapter ? ' · ' + (chapterTitle(chapter) || '') : ''}`;
    const snippet = document.createElement('span');
    if (before) snippet.append('…' + before);
    const mark = document.createElement('mark');
    mark.textContent = matchText;
    snippet.append(mark);
    if (after) snippet.append(after + '…');
    button.append(label, snippet);
    button.addEventListener('click', () => jumpToSearchResult(result, index));
    fragment.append(button);
  });
  searchResults.replaceChildren(fragment);
}

function jumpToSearchResult(result, index = -1) {
  if (!state.book || state.book.kind !== 'chapters' || !result) return;
  searchJumpIndex = index;
  const chapterChanged = result.chapter !== state.chapter;
  if (chapterChanged) loadChapter(result.chapter);
  removeSearchHitMark();
  wrapTextRange(result.start, result.end, { className: 'reader-search-hit' });
  const page = pageForOffset(result.start);
  if (page >= 0) setPage(page, { instant: true, save: true });
  if (window.matchMedia('(max-width: 700px)').matches) { closePanels(); return; }
  for (const button of searchResults?.querySelectorAll('.reader-search-hit') || []) {
    button.classList.toggle('is-current', Number(button.dataset.searchIndex) === index);
  }
  scheduleProgressSave();
}

function resetReaderTransient() {
  clearTimeout(selectionChangeTimer);
  clearTimeout(searchTimer);
  state.pendingSelection = null;
  state.activeNoteId = '';
  state.notesTab = 'bookmarks';
  state.searchQuery = '';
  state.searchResults = [];
  state.chapterTexts = new Map();
  searchJumpIndex = -1;
  if (selectionBar) selectionBar.hidden = true;
  if (selectionEditor) selectionEditor.hidden = true;
  if (selectionText) selectionText.value = '';
  if (searchInput) searchInput.value = '';
  if (searchClear) searchClear.hidden = true;
  if (searchResults) { searchResults.hidden = true; searchResults.replaceChildren(); }
  if (tocList) tocList.hidden = false;
}

function formatBookmarkTime(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
  } catch { return ''; }
}

function renderBookmarks() {
  if (!bookmarkList) return;
  if (!state.bookmarks.length) {
    const empty = document.createElement('p');
    empty.className = 'reader-bookmark-empty';
    empty.textContent = '还没有书签。阅读时点击工具栏的书签图标，即可把当前页加入书签。';
    bookmarkList.replaceChildren(empty);
  } else {
    bookmarkList.replaceChildren(...state.bookmarks.map(bookmark => {
      const item = document.createElement('div');
      item.className = 'reader-bookmark-item';
      item.dataset.bookmarkId = bookmark.id;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'reader-bookmark-open';
      const title = document.createElement('strong');
      const fallbackLabel = state.book?.kind === 'pdf' ? `第 ${bookmark.chapter + 1} 页` : `第 ${bookmark.chapter + 1} 章`;
      title.textContent = bookmark.label || fallbackLabel;
      const excerpt = document.createElement('span');
      excerpt.textContent = bookmark.excerpt || '（未记录摘要）';
      const meta = document.createElement('small');
      meta.textContent = `${Math.round((bookmark.percent || 0) * 100)}% · ${formatBookmarkTime(bookmark.createdAt)}`.trim();
      open.append(title, excerpt, meta);
      open.addEventListener('click', () => {
        if (window.matchMedia('(max-width: 700px)').matches) closePanels();
        jumpToLocation({ chapter: bookmark.chapter, ratio: bookmark.ratio, offset: bookmark.offset ?? null, quote: bookmark.anchor || '' });
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'reader-bookmark-delete';
      remove.setAttribute('aria-label', `删除书签：${bookmark.label || ''}`);
      remove.textContent = '删除';
      remove.addEventListener('click', event => {
        event.stopPropagation();
        state.bookmarks = state.bookmarks.filter(entry => entry.id !== bookmark.id);
        saveBookmarks();
        renderBookmarks();
        updateBookmarkButton();
        readerToast('已删除书签');
      });
      item.append(open, remove);
      return item;
    }));
  }
  updateBookmarkButton();
}

function updateChapterUi() {
  const chapter = currentChapter();
  if (chapterLabel) {
    const author = state.book?.author ? `${state.book.author} · ` : '';
    chapterLabel.textContent = chapter ? `${author}${chapterTitle(chapter) || `第 ${state.chapter + 1} 章`}` : author.replace(/ · $/, '');
  }
  if (tocList && tocPanel && !tocPanel.hidden) highlightToc();
}

function loadChapter(index, { anchor = '', ratio = null, page = null, offset = null, quote = '', restoring = false } = {}) {
  const total = chapterCount();
  if (!total) return;
  const target = Math.min(total - 1, Math.max(0, Number(index) || 0));
  state.chapter = target;
  state.page = 0;
  state.pages = 1;
  clearTimeout(state.layoutTimer);
  hideError();
  loadingEl.hidden = true;
  pdfWrap.hidden = true;
  contentEl.hidden = false;
  hideSelectionBar();
  const chapter = currentChapter();
  contentEl.classList.add('no-anim');
  contentEl.style.setProperty('--reader-page', '0');
  contentEl.innerHTML = chapter?.html || '<p class="reader-empty">本章暂无正文。</p>';
  contentEl.dataset.chapter = String(target);
  state.pageAnchor = null;
  applyNoteMarks();
  updateChapterUi();
  repaginate({ anchor, ratio, page: page ?? null, offset, quote, instant: true });
  contentEl.classList.remove('no-anim');
  if (!restoring) scheduleProgressSave();
  handleReaderMoved();
}

function jumpToLocation({ chapter, anchor = '', ratio = null, page = null, offset = null, quote = '' }) {
  if (!state.book) return false;
  if (state.book.kind === 'pdf') {
    if (!state.pdf || !state.pdfReady) return false;
    const total = state.pdf.total;
    let target = Number.isInteger(chapter) ? chapter : null;
    if (target === null && typeof ratio === 'number' && Number.isFinite(ratio)) target = Math.round(clamp(ratio, 0, 1, 0) * (total - 1));
    if (target === null) return false;
    void state.pdf.goToPage(target).catch(error => readerToast(error.message || '跳转失败', true));
    return true;
  }
  const targetChapter = clamp(chapter, 0, Math.max(0, chapterCount() - 1), state.chapter);
  if (targetChapter === state.chapter) {
    repaginate({ anchor, ratio: anchor ? null : ratio, page, offset, quote, instant: true });
    scheduleProgressSave();
    return true;
  }
  loadChapter(targetChapter, { anchor, ratio, page, offset, quote });
  return true;
}

function atBookStart() {
  return state.chapter <= 0 && state.page <= 0;
}

function atBookEnd() {
  return state.chapter >= chapterCount() - 1 && state.page >= state.pages - 1;
}

function nextPage() {
  if (!state.book) return;
  if (state.book.kind === 'pdf') {
    if (!state.pdf || !state.pdfReady || state.loading) return;
    closePanels();
    void state.pdf.next().then(moved => {
      if (!moved && !state.chromeHidden) readerToast('已经是最后一页了', 1500);
    }).catch(error => readerToast(error.message || '翻页失败', true));
    return;
  }
  closePanels();
  if (state.page < state.pages - 1) {
    setPage(state.page + 1, { instant: false, save: true });
    return;
  }
  if (state.chapter < chapterCount() - 1) {
    loadChapter(state.chapter + 1, { page: 0 });
    return;
  }
  if (!state.chromeHidden) readerToast('已经是最后一页了', 1500);
}

function prevPage() {
  if (!state.book) return;
  if (state.book.kind === 'pdf') {
    if (!state.pdf || !state.pdfReady || state.loading) return;
    closePanels();
    void state.pdf.prev().then(moved => {
      if (!moved && !state.chromeHidden) readerToast('已经是第一页了', 1500);
    }).catch(error => readerToast(error.message || '翻页失败', true));
    return;
  }
  closePanels();
  if (state.page > 0) {
    setPage(state.page - 1, { instant: false, save: true });
    return;
  }
  if (state.chapter > 0) {
    loadChapter(state.chapter - 1, { page: 'last' });
    return;
  }
  if (!state.chromeHidden) readerToast('已经是第一页了', 1500);
}

function activePdfViewer() {
  return state.pdf && state.pdfReady ? state.pdf : null;
}

function runPdfAction(action) {
  const viewer = activePdfViewer();
  if (!viewer) return;
  try {
    void Promise.resolve(action(viewer)).catch(error => readerToast(error.message || 'PDF 操作失败', true));
  } catch (error) {
    readerToast(error.message || 'PDF 操作失败', true);
  }
}

function resetPdfPageInput() {
  if (!pdfPageInput) return;
  const total = state.pdf?.total || state.pdfState?.total || 0;
  pdfPageInput.value = total ? String(Math.min(total, (state.pdfState?.page ?? state.page) + 1)) : '';
  pdfPageInput.removeAttribute('aria-invalid');
}

function commitPdfPageInput() {
  const viewer = activePdfViewer();
  if (!viewer || !pdfPageInput) return;
  const target = parsePageInput(pdfPageInput.value, viewer.total);
  if (target === null) {
    pdfPageInput.setAttribute('aria-invalid', 'true');
    readerToast(`请输入 1–${viewer.total} 之间的页码`, true);
    pdfPageInput.select();
    return;
  }
  pdfPageInput.removeAttribute('aria-invalid');
  pdfPageInput.blur();
  closePanels();
  runPdfAction(() => viewer.goToPage(target));
}

function destroyPdf() {
  if (state.pdf) {
    try { state.pdf.destroy(); } catch { /* ignore */ }
  }
  state.pdf = null;
  state.pdfReady = false;
  state.pdfState = null;
  state.pdfOutline = [];
  pdfViewport?.replaceChildren();
  if (pdfWrap) pdfWrap.hidden = true;
  if (readerEl) readerEl.dataset.pdf = '';
  if (pdfSettingsGroup) pdfSettingsGroup.hidden = true;
  setPdfStatus(false);
  if (tocPanelSearch) tocPanelSearch.hidden = false;
  if (tocTitle) tocTitle.textContent = '目录与搜索';
  if (notesTabButton) notesTabButton.hidden = false;
  if (bookmarkHint && BOOKMARK_HINT_TEXT) bookmarkHint.textContent = BOOKMARK_HINT_TEXT;
}

function setPdfStatus(busy, text = '') {
  if (!pdfStatus) return;
  if (busy) {
    if (pdfStatusText && text) pdfStatusText.textContent = text;
    pdfStatus.hidden = false;
  } else {
    pdfStatus.hidden = true;
  }
}

function applyPdfPrefsUi(prefs) {
  const value = prefs || {};
  for (const button of pdfLayoutButtons) button.setAttribute('aria-pressed', String(button.dataset.pdfLayout === value.layout));
  for (const button of pdfZoomButtons) button.setAttribute('aria-pressed', String(button.dataset.pdfZoom === value.zoomMode));
  for (const button of pdfRotateButtons) button.setAttribute('aria-pressed', String(Number(button.dataset.pdfRotate) === value.rotation));
}

function syncPdfUi() {
  const snap = state.pdfState;
  const total = state.pdf?.total || snap?.total || 0;
  if (pdfPageTotal) pdfPageTotal.textContent = total ? String(total) : '0';
  if (pdfPageInput && document.activeElement !== pdfPageInput) pdfPageInput.value = total ? String(Math.min(total, (snap?.page ?? state.page) + 1)) : '';
  if (pdfPrevButton) pdfPrevButton.disabled = !state.pdfReady || !snap || Boolean(snap.atStart);
  if (pdfNextButton) pdfNextButton.disabled = !state.pdfReady || !snap || Boolean(snap.atEnd);
  if (pdfZoomLevel) pdfZoomLevel.textContent = `${snap?.zoomPercent ?? 100}%`;
  if (pdfZoomOut) pdfZoomOut.disabled = !state.pdfReady;
  if (pdfZoomIn) pdfZoomIn.disabled = !state.pdfReady;
  if (state.pdf) applyPdfPrefsUi(state.pdf.prefs);
}

function updatePdfMeta() {
  if (!state.book || state.book.kind !== 'pdf') return;
  const total = state.pdf?.total || state.pdfState?.total || 0;
  if (chapterLabel) chapterLabel.textContent = ['PDF', state.book.author || '', total ? `共 ${total} 页` : ''].filter(Boolean).join(' · ');
}

function handlePdfState(snapshot) {
  if (!state.book || state.book.kind !== 'pdf' || !snapshot) return;
  const previousPage = state.page;
  state.pdfState = snapshot;
  state.page = snapshot.page;
  state.chapter = snapshot.page;
  state.pages = snapshot.total;
  const changed = previousPage !== snapshot.page;
  if (changed && state.pdfReady) {
    statsTouchActivity();
    statsTracker.pages += 1;
    scheduleProgressSave();
  }
  updatePdfMeta();
  updateProgressUi();
}

function renderPdfToc() {
  if (!tocList || !state.book || state.book.kind !== 'pdf') return;
  const outline = state.pdfOutline || [];
  if (!outline.length) {
    const empty = document.createElement('p');
    empty.className = 'reader-toc-empty';
    empty.textContent = state.pdf ? '这份 PDF 没有内置目录，可使用底部的页码输入框跳转。' : '正在读取目录…';
    tocList.replaceChildren(empty);
    if (state.pdf) void state.pdf.loadOutline().then(entries => {
      if (entries.length && state.book?.kind === 'pdf' && tocPanel && !tocPanel.hidden) renderToc();
    }).catch(() => {});
    return;
  }
  const current = activeTocEntry();
  tocList.replaceChildren(...outline.map((entry, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reader-toc-item reader-pdf-toc-item' + (index === current ? ' is-current' : '');
    button.dataset.tocIndex = String(index);
    const label = document.createElement('span');
    label.className = 'reader-pdf-toc-title';
    label.textContent = entry.title;
    const pageTag = document.createElement('span');
    pageTag.className = 'reader-pdf-toc-page';
    pageTag.textContent = String(entry.page + 1);
    button.append(label, pageTag);
    button.style.paddingInlineStart = `${10 + Math.min(4, Math.max(0, (entry.depth || 1) - 1)) * 14}px`;
    button.setAttribute('aria-current', index === current ? 'true' : 'false');
    button.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 700px)').matches) closePanels();
      jumpToLocation({ chapter: entry.page });
    });
    return button;
  }));
}

async function renderPdf(book, { progress = null } = {}) {
  disableReadingControls(true);
  loadingEl.hidden = true;
  errorEl.hidden = true;
  contentEl.hidden = true;
  contentEl.replaceChildren();
  pdfWrap.hidden = false;
  pdfViewport.replaceChildren();
  setChromeHidden(false);
  readerEl.dataset.pdf = 'true';
  if (pdfSettingsGroup) pdfSettingsGroup.hidden = false;
  if (tocPanelSearch) tocPanelSearch.hidden = true;
  if (tocTitle) tocTitle.textContent = '目录';
  if (notesTabButton) notesTabButton.hidden = true;
  if (bookmarkHint) bookmarkHint.textContent = 'PDF 阅读时点击工具栏的书签图标，把当前页加入书签；可用底部页码输入框或左侧目录跳转。';
  if (chapterLabel) chapterLabel.textContent = 'PDF';
  progressText.textContent = 'PDF';
  positionText.textContent = '正在载入 PDF…';
  progressBar.style.width = '0%';
  if (appearanceToggle) { appearanceToggle.disabled = false; appearanceToggle.title = '背景主题与 PDF 页面设置'; }
  if (ttsToggle) { ttsToggle.disabled = true; ttsToggle.title = 'PDF 保持原版式，暂不支持朗读'; }
  if (assistantToggle) { assistantToggle.disabled = true; assistantToggle.title = 'PDF 保持原版式，暂不支持读书助手'; }
  if (tocToggle) { tocToggle.disabled = false; tocToggle.title = '目录'; }
  if (bookmarkToggle) { bookmarkToggle.disabled = false; bookmarkToggle.title = '添加当前页书签'; }
  if (bookmarksToggle) { bookmarksToggle.disabled = false; bookmarksToggle.title = '书签列表'; }
  setPdfStatus(true, '正在载入 PDF…');
  const token = state.token;
  const initialPage = progress ? Math.max(0, Math.floor(Number(progress.chapter) || 0)) : 0;
  try {
    const viewer = await createPdfViewer({
      viewport: pdfViewport,
      fileUrl: book.fileUrl,
      prefs: loadPdfPrefs(),
      initialPage,
      onState: snapshot => handlePdfState(snapshot),
      onBusy: busy => setPdfStatus(busy, '正在渲染 PDF 页面…'),
      onOutline: outline => {
        state.pdfOutline = outline;
        if (tocPanel && !tocPanel.hidden) renderToc();
      },
    });
    if (!state.open || state.bookId !== book.id || token !== state.token) { viewer.destroy(); return; }
    state.pdf = viewer;
    state.pdfReady = true;
    state.pdfState = viewer.snapshot();
    state.pages = viewer.total;
    state.page = viewer.page;
    state.chapter = viewer.page;
    state.pdfOutline = viewer.outline();
    applyPdfPrefsUi(viewer.prefs);
    updatePdfMeta();
    updateProgressUi();
    const restored = Boolean(progress) && state.page > 0;
    if (restored) {
      readerToast(`已恢复上次阅读位置 · 第 ${state.page + 1} / ${viewer.total} 页`, 3000);
      showFirstOpenHint(3300);
    } else {
      showFirstOpenHint(260);
    }
    if (tocPanel && !tocPanel.hidden) renderToc();
  } catch (error) {
    if (!state.open || token !== state.token) return;
    state.pdfReady = false;
    setPdfStatus(false);
    showError(error.message, { title: '无法打开这份 PDF' });
  }
}

function showFirstOpenHint(delay = 320) {
  try { if (localStorage.getItem(READER_HINT_KEY)) return; localStorage.setItem(READER_HINT_KEY, '1'); } catch { return; }
  setTimeout(() => {
    if (state.open && !state.chromeHidden && !state.activePanel) {
      readerToast('轻点左右两侧翻页，轻点中间隐藏或显示工具栏', 3800);
    }
  }, delay);
}

async function loadBook(bookId, { keepCurrent = false } = {}) {
  const token = ++state.token;
  state.loading = true;
  destroyPdf();
  showLoading('正在打开书籍…');
  closePanels();
  try {
    const [book, saved] = await Promise.all([
      readerApi(`reader/book/${encodeURIComponent(bookId)}`),
      readerApi(`reader/state?bookId=${encodeURIComponent(bookId)}`),
    ]);
    if (!state.open || token !== state.token) return;
    applySettings(saved?.settings || state.settings);
    state.book = book;
    state.bookmarks = Array.isArray(saved?.book?.bookmarks) ? saved.book.bookmarks : [];
    state.notes = Array.isArray(saved?.book?.notes) ? saved.book.notes : [];
    state.progress = saved?.book?.progress || null;
    // 未手动分类过的书在打开时自动进入「阅读中」；手动标记的未读 / 阅读中 / 已读保持不变
    const savedStatus = saved?.book?.status || '';
    if (!savedStatus) {
      void sendState({ bookId: state.bookId, status: 'reading' }).catch(() => {});
    }
    state.chapter = 0;
    state.page = 0;
    state.pages = 1;
    statsReset();
    closeTranslateCard();
    resetAssistant();
    renderBookMeta();
    renderNotesPanel();
    if (book.kind === 'pdf') {
      state.loading = false;
      await renderPdf(book, { progress: state.progress });
      return;
    }
    state.loading = false;
    disableReadingControls(false);
    if (tocToggle) tocToggle.title = '目录';
    if (bookmarkToggle) bookmarkToggle.title = '添加当前页书签';
    if (bookmarksToggle) bookmarksToggle.title = '书签列表';
    if (appearanceToggle) appearanceToggle.title = '字体、字号与背景';
    if (ttsToggle) ttsToggle.title = '语音朗读（自动翻页）';
    if (assistantToggle) assistantToggle.title = 'AI 读书助手';
    if (book.comic) {
      if (ttsToggle) { ttsToggle.disabled = true; ttsToggle.title = '图片/漫画类书籍暂不支持语音朗读'; }
      if (assistantToggle) { assistantToggle.disabled = true; assistantToggle.title = '图片/漫画类书籍暂不支持读书助手'; }
    }
    const savedChapter = clamp(state.progress?.chapter, 0, Math.max(0, chapterCount() - 1), 0);
    const savedRatio = clamp(state.progress?.ratio, 0, 1, 0);
    const savedOffset = Number.isInteger(state.progress?.offset) ? state.progress.offset : null;
    const savedAnchor = state.progress?.anchor || '';
    const hasProgress = Boolean(state.progress) && (savedChapter > 0 || savedRatio > 0.005
      || (savedOffset !== null && savedOffset > 0) || Boolean(savedAnchor));
    loadChapter(savedChapter, {
      ratio: hasProgress ? savedRatio : null,
      offset: hasProgress ? savedOffset : null,
      quote: hasProgress ? savedAnchor : '',
      restoring: hasProgress,
    });
    const pendingLocation = state.pendingLocation;
    state.pendingLocation = null;
    if (pendingLocation && Number.isInteger(pendingLocation.chapter)) {
      const targetChapter = clamp(pendingLocation.chapter, 0, Math.max(0, chapterCount() - 1), 0);
      jumpToLocation({
        chapter: targetChapter,
        offset: Number.isInteger(pendingLocation.offset) ? pendingLocation.offset : null,
        quote: pendingLocation.quote || '',
      });
      readerToast(`已定位到第 ${targetChapter + 1} 章 · 搜索结果`, 2600);
      showFirstOpenHint(3000);
    } else if (hasProgress) {
      const percent = Math.round(currentPercent() * 100);
      readerToast(`已恢复上次阅读位置 · 第 ${savedChapter + 1} 章 · ${percent}%`, 3000);
      showFirstOpenHint(3300);
    } else {
      showFirstOpenHint(260);
    }
    const pendingNote = state.pendingNoteId;
    state.pendingNoteId = '';
    if (pendingNote) requestAnimationFrame(() => { jumpToNote(pendingNote); });
  } catch (error) {
    if (!state.open || token !== state.token) return;
    state.loading = false;
    const unsupported = /暂不支持应用内阅读/.test(error.message || '');
    showError(error.message, { title: unsupported ? '暂不支持该格式' : '无法打开这本书' });
  }
}

export async function openReader(bookId, { trigger = null, noteId = '', location = null } = {}) {
  if (!readerEl || !bookId) return;
  if (state.open) {
    if (state.bookId === String(bookId)) {
      if (noteId) jumpToNote(noteId);
      else if (location && Number.isInteger(location.chapter)) {
        closePanels();
        jumpToLocation({
          chapter: location.chapter,
          offset: Number.isInteger(location.offset) ? location.offset : null,
          quote: location.quote || '',
        });
      }
      return;
    }
    closeReader({ silent: true });
  }
  state.previousTitle = document.title || 'BookNest';
  state.open = true;
  state.bookId = String(bookId);
  state.book = null;
  state.bookmarks = [];
  state.notes = [];
  state.progress = null;
  state.chapter = 0;
  state.page = 0;
  state.pages = 1;
  state.pageAnchor = null;
  state.pendingNoteId = noteId || '';
  state.pendingLocation = location && Number.isInteger(location.chapter) ? location : null;
  state.notes = [];
  state.chromeHidden = false;
  readerEl.dataset.chrome = 'visible';
  resetReaderTransient();
  state.trigger = trigger || document.activeElement;
  state.lastFocus = state.trigger;
  document.body.classList.add('reader-open');
  document.body.dataset.readerBook = state.bookId;
  try { localStorage.setItem('booknest.reader.lastBook', state.bookId); } catch { /* ignore */ }
  readerEl.hidden = false;
  readerEl.focus({ preventScroll: true });
  closePanels();
  applySettings(state.settings);
  document.getElementById('reader-close')?.focus({ preventScroll: true });
  await loadBook(state.bookId);
}

export async function closeReader({ silent = false } = {}) {
  if (!state.open) return;
  // 浮窗窗口中关闭阅读 = 关闭浮窗窗口本身（先保存进度，再由浮窗逻辑关闭窗口）
  if (document.documentElement.dataset.floatWindow === '1') {
    ttsStop();
    void flushReadingStats({ keepalive: true });
    try { await flushReaderForFloat(); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('booknest:close-float-window'));
    return;
  }
  clearTimeout(state.progressTimer);
  clearTimeout(state.settingsTimer);
  clearTimeout(state.layoutTimer);
  clearTimeout(state.resizeTimer);
  clearTimeout(state.toastTimer);
  ttsStop();
  resetAssistant();
  void flushReadingStats({ keepalive: true });
  statsReset();
  closeTranslateCard();
  closeFootnote();
  if (toastEl) toastEl.hidden = true;
  if (state.book && (state.book.kind !== 'pdf' || state.pdfReady)) {
    try {
      const progress = currentProgress();
      void sendState({ bookId: state.bookId, progress, bookmarks: state.bookmarks, notes: state.notes }, { keepalive: true });
    } catch { /* ignore */ }
  }
  state.open = false;
  state.token++;
  state.loading = false;
  state.chromeHidden = false;
  state.activePanel = '';
  state.metrics = null;
  state.page = 0;
  state.pages = 1;
  state.pageAnchor = null;
  document.body.classList.remove('reader-open');
  delete document.body.dataset.readerBook;
  readerEl.hidden = true;
  readerEl.dataset.chrome = 'visible';
  readerEl.dataset.readerBook = '';
  closePanels();
  contentEl.replaceChildren();
  contentEl.classList.remove('no-anim');
  contentEl.style.setProperty('--reader-page', '0');
  destroyPdf();
  state.book = null;
  state.bookId = '';
  state.notes = [];
  state.pendingNoteId = '';
  state.pendingLocation = null;
  resetReaderTransient();
  const trigger = state.trigger;
  state.trigger = null;
  if (!silent) document.title = state.previousTitle || 'BookNest';
  if (!state.open && trigger?.isConnected) trigger.focus({ preventScroll: true });
  window.dispatchEvent(new Event('booknest:reader-progress'));
}

export function isReaderOpen() {
  return state.open;
}

export async function flushReaderForFloat() {
  if (!state.open || !state.book || !state.bookId) return;
  if (state.book.kind === 'pdf' && !state.pdfReady) return;
  clearTimeout(state.progressTimer);
  clearTimeout(state.settingsTimer);
  const progress = currentProgress();
  state.progress = { ...progress, updatedAt: new Date().toISOString() };
  await sendState({ bookId: state.bookId, progress, bookmarks: state.bookmarks, notes: state.notes }).catch(() => {});
}

export function readerBookId() {
  return state.open ? state.bookId : '';
}

function readerFocusable() {
  if (!readerEl) return [];
  return [...readerEl.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.disabled && !el.hidden && el.getClientRects().length && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden');
}

function zoneFor(clientX) {
  const rect = stage?.getBoundingClientRect();
  if (!rect || !rect.width) return 'menu';
  const ratio = (clientX - rect.left) / rect.width;
  if (ratio < 0.3) return 'prev';
  if (ratio > 0.7) return 'next';
  return 'menu';
}

function applySettingsKeepingPosition(input) {
  const ratio = positionRatio();
  const anchor = state.pageAnchor || currentAnchor();
  applySettings(input);
  repaginate({ ratio, offset: anchor?.offset ?? null, quote: anchor?.anchor || '', instant: true });
  scheduleSettingsSave();
}

/* ---------------- 脚注 / 尾注浮框（不离开当前阅读位置） ---------------- */

const FOOTNOTE_MARKER = /^(?:[\(\（\[【]\s*(?:\d{1,4}|[ivxlcdm]{1,8}|[a-z])\s*[\)\）\]】]|(?:\d{1,4}|[ivxlcdm]{1,8}|[*†‡§¶]+|[①-⑳]+|注\s*\d{1,3}|注释\s*\d{1,3}))$/i;

function footnoteMarkerOf(element) {
  const text = String(element?.textContent || '').replace(/\s+/g, '');
  return text && FOOTNOTE_MARKER.test(text) ? text : '';
}

function resolveInternalTarget(anchor) {
  if (!anchor || !contentEl) return null;
  let selector = '';
  try { selector = `#${CSS.escape(anchor)}`; } catch { return null; }
  const local = contentEl.querySelector(selector);
  if (local) return { target: local, chapter: state.chapter };
  for (const chapter of state.book?.chapters || []) {
    if (!chapter || chapter.index === state.chapter || typeof chapter.html !== 'string') continue;
    if (!chapter.html.includes(anchor)) continue;
    const holder = document.createElement('div');
    holder.innerHTML = chapter.html;
    const found = holder.querySelector(selector);
    if (found) return { target: found, chapter: chapter.index };
  }
  return null;
}

function noteTextKey(marker) {
  const cleaned = String(marker || '').replace(/[()（）\[\]【】\s.]/g, '').replace(/^注(?:释)?/u, '');
  return /^(?:\d+|[ivxlcdm]+|[a-z])$/i.test(cleaned) ? cleaned : '';
}

function leadingNoteNumber(text) {
  const match = /^[\(（\[【]?\s*0*(\d{1,4}|[ivxlcdm]{1,8}|[a-z])(?=\s*[\)）\]】.、．:：]|[^\dA-Za-z]|$)/i.exec(String(text || '').trim());
  return match ? match[1].toLowerCase() : '';
}

function noteBlockStartsWithMarker(blockText, marker) {
  const text = String(blockText || '').trim();
  const compact = String(marker || '').replace(/\s+/g, '');
  if (compact && text.replace(/\s+/g, '').startsWith(compact)) return true;
  const key = noteTextKey(compact);
  if (!key) return false;
  return leadingNoteNumber(text) === key.toLowerCase();
}

function resolveFootnote(link) {
  if (!link || !contentEl || link.closest?.('.reader-footnote')) return null;
  const href = link.getAttribute('href') || '';
  if (!href.startsWith('#') || href.length < 2) return null;
  const marker = footnoteMarkerOf(link);
  const isSup = Boolean(link.closest('sup')) || Boolean(link.querySelector('sup'));
  if (!marker && !isSup) return null;
  let anchor = href.slice(1);
  try { anchor = decodeURIComponent(anchor); } catch { /* keep raw */ }
  if (!anchor) return null;
  const found = resolveInternalTarget(anchor);
  if (!found) return null;
  const { target } = found;
  if (target === link || target.contains(link) || link.contains(target)) return null;
  const block = target.closest?.('p, li, dd, aside, blockquote, div') || target;
  if (!block || /^(?:SECTION|ARTICLE|MAIN|BODY|HTML)$/.test(block.tagName)) return null;
  const linkBlock = link.closest?.('p, li, dd, aside, blockquote, div');
  if (block === linkBlock) return null;
  const blockText = (block.textContent || '').replace(/\s+/g, ' ').trim();
  if (!blockText || blockText.length > 2000) return null;
  const noteMeta = `${block.id || ''} ${typeof block.className === 'string' ? block.className : ''}`;
  const noteish = /(?:footnote|endnote|noteref|fnote|\bfn\d*)/i.test(noteMeta);
  const isNoteContainer = target.matches?.('aside, li, dd') || block.matches?.('aside, li, dd');
  const startsWithMarker = noteBlockStartsWithMarker(blockText, marker);
  if (!startsWithMarker && !isNoteContainer && !noteish) return null;
  return { link, target, block, marker: marker || footnoteMarkerOf(target) || '' };
}

function footnoteContentHtml(block, target, marker) {
  const clone = block.cloneNode(true);
  const compactMarker = String(marker || '').replace(/\s+/g, '');
  for (const anchor of clone.querySelectorAll('a[href^="#"]')) {
    const text = (anchor.textContent || '').replace(/\s+/g, '');
    const label = Boolean(compactMarker) && text === compactMarker;
    if ((target?.id && anchor.id === target.id) || label || FOOTNOTE_MARKER.test(text)
      || /^[↩↤↑⌃⇧⇡⏎]+$/u.test(text) || /^(?:返回|回到原文|返回正文|回到正文|back)$/i.test(text)) {
      anchor.remove();
    }
  }
  clone.querySelectorAll('script, style, iframe, object, embed, form, input, button').forEach(node => node.remove());
  const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
  return text ? clone.innerHTML.trim() : '';
}

function positionFootnote(link) {
  if (!footnoteEl || footnoteEl.hidden || !link) return;
  const margin = 10;
  const gap = 10;
  const rect = link.getBoundingClientRect();
  const width = Math.max(200, Math.min(360, window.innerWidth - margin * 2));
  footnoteEl.style.width = `${width}px`;
  footnoteEl.style.left = '0px';
  footnoteEl.style.top = '0px';
  const box = footnoteEl.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.min(Math.max(margin, left), Math.max(margin, window.innerWidth - width - margin));
  const bar = document.querySelector('.reader-bar')?.getBoundingClientRect();
  const minTop = (bar ? bar.bottom : 0) + margin;
  const maxTop = window.innerHeight - margin;
  let placement = 'above';
  let top = rect.top - box.height - gap;
  if (top < minTop) {
    placement = 'below';
    top = rect.bottom + gap;
    if (top + box.height > maxTop) top = Math.max(minTop, maxTop - box.height);
  }
  footnoteEl.dataset.placement = placement;
  const arrowX = Math.min(Math.max(14, rect.left + rect.width / 2 - left), width - 14);
  footnoteEl.style.setProperty('--footnote-arrow-x', `${Math.round(arrowX)}px`);
  footnoteEl.style.left = `${Math.round(left)}px`;
  footnoteEl.style.top = `${Math.round(top)}px`;
}

function closeFootnote({ restoreFocus = false } = {}) {
  if (!footnoteEl || footnoteEl.hidden) return;
  const link = state.footnoteLink;
  footnoteEl.hidden = true;
  footnoteEl.removeAttribute('data-placement');
  if (footnoteBody) footnoteBody.innerHTML = '';
  state.footnoteLink = null;
  if (restoreFocus && link && link.isConnected) {
    try { link.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
}

function showFootnote(link, info) {
  if (!footnoteEl || !footnoteBody) return false;
  const html = footnoteContentHtml(info.block, info.target, info.marker);
  if (!html) return false;
  if (footnoteTitle) footnoteTitle.textContent = info.marker ? `注释 ${info.marker}` : '注释';
  footnoteBody.innerHTML = html;
  footnoteBody.scrollTop = 0;
  state.footnoteLink = link;
  footnoteEl.hidden = false;
  positionFootnote(link);
  return true;
}

let suppressClickUntil = 0;
let gesture = null;
let wheelLockedUntil = 0;

function bindReaderEvents() {
  if (!readerEl) return;
  document.getElementById('reader-close')?.addEventListener('click', () => closeReader());
  document.getElementById('reader-error-close')?.addEventListener('click', () => closeReader());
  document.getElementById('reader-retry')?.addEventListener('click', () => { if (state.bookId) void loadBook(state.bookId); });
  tocToggle?.addEventListener('click', () => togglePanel('toc'));
  bookmarksToggle?.addEventListener('click', () => togglePanel('bookmarks'));
  appearanceToggle?.addEventListener('click', () => togglePanel('appearance'));
  ttsToggle?.addEventListener('click', () => {
    if (!tts.supported) { readerToast('当前环境不支持语音朗读'); return; }
    togglePanel('tts');
  });
  ttsPlayButton?.addEventListener('click', () => {
    if (!tts.supported) { readerToast('当前环境不支持语音朗读'); return; }
    if (!tts.playing) ttsStart();
    else if (tts.paused) ttsResume();
    else ttsPause();
  });
  ttsStopButton?.addEventListener('click', () => ttsStop());
  ttsRateSelect?.addEventListener('change', () => {
    tts.rate = clampRate(ttsRateSelect.value, tts.rate);
    ttsRateSelect.value = String(tts.rate);
    ttsSavePrefs();
    if (tts.playing && !tts.paused) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
      clearTimeout(tts.advanceTimer);
      ttsSpeakCurrentPage();
    }
  });
  ttsVoiceSelect?.addEventListener('change', () => {
    tts.voiceURI = ttsVoiceSelect.value || '';
    ttsSavePrefs();
    if (tts.playing && !tts.paused) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
      clearTimeout(tts.advanceTimer);
      ttsSpeakCurrentPage();
    }
  });
  ttsTimerSelect?.addEventListener('change', () => {
    const minutes = Number(ttsTimerSelect.value);
    tts.timerMinutes = TTS_TIMER_MINUTES.includes(minutes) ? minutes : 0;
    tts.timerEndsAt = 0;
    ttsSavePrefs();
    if (tts.playing) ttsArmTimer();
    updateTtsUi();
  });
  footnoteClose?.addEventListener('click', event => {
    event.stopPropagation();
    closeFootnote({ restoreFocus: true });
  });
  footnoteEl?.addEventListener('pointerdown', event => event.stopPropagation());
  footnoteEl?.addEventListener('click', event => {
    event.stopPropagation();
    if (event.target.closest?.('a')) event.preventDefault();
  });
  for (const button of document.querySelectorAll('[data-reader-panel-close]')) button.addEventListener('click', () => closePanels());
  bookmarkToggle?.addEventListener('click', toggleBookmark);
  prevButton?.addEventListener('click', () => prevPage());
  nextButton?.addEventListener('click', () => nextPage());
  floatToggle?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('booknest:toggle-floating')));

  // PDF 工具条：页码跳转、缩放与页面设置
  pdfPrevButton?.addEventListener('click', () => prevPage());
  pdfNextButton?.addEventListener('click', () => nextPage());
  pdfZoomOut?.addEventListener('click', () => runPdfAction(viewer => viewer.zoomStep(-1)));
  pdfZoomIn?.addEventListener('click', () => runPdfAction(viewer => viewer.zoomStep(1)));
  pdfZoomLevel?.addEventListener('click', () => runPdfAction(viewer => viewer.resetFit()));
  pdfPageInput?.addEventListener('focus', () => pdfPageInput.select());
  pdfPageInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); commitPdfPageInput(); }
  });
  pdfPageInput?.addEventListener('blur', () => {
    setTimeout(() => { if (document.activeElement !== pdfPageInput) resetPdfPageInput(); }, 0);
  });
  for (const button of pdfLayoutButtons) button.addEventListener('click', () => runPdfAction(viewer => viewer.setLayout(button.dataset.pdfLayout)));
  for (const button of pdfZoomButtons) button.addEventListener('click', () => runPdfAction(viewer => viewer.setZoomMode(button.dataset.pdfZoom)));
  for (const button of pdfRotateButtons) button.addEventListener('click', () => runPdfAction(viewer => viewer.setRotation(Number(button.dataset.pdfRotate))));

  for (const button of themeButtons) button.addEventListener('click', () => {
    applySettings({ ...state.settings, theme: button.dataset.readerTheme });
    scheduleSettingsSave();
  });
  for (const button of fontButtons) button.addEventListener('click', () => {
    applySettingsKeepingPosition({ ...state.settings, fontFamily: button.dataset.readerFont });
  });
  for (const button of lineButtons) button.addEventListener('click', () => {
    applySettingsKeepingPosition({ ...state.settings, lineHeight: Number(button.dataset.readerLine) });
  });
  for (const button of indentButtons) button.addEventListener('click', () => {
    applySettingsKeepingPosition({ ...state.settings, textIndent: Number(button.dataset.readerIndent) });
  });
  const setFontSize = value => {
    const next = Math.round(clamp(value, 13, 30, state.settings.fontSize));
    if (next === state.settings.fontSize) return;
    applySettingsKeepingPosition({ ...state.settings, fontSize: next });
  };
  fontRange?.addEventListener('input', () => setFontSize(fontRange.value));
  document.getElementById('reader-font-decrease')?.addEventListener('click', () => setFontSize(state.settings.fontSize - 1));
  document.getElementById('reader-font-increase')?.addEventListener('click', () => setFontSize(state.settings.fontSize + 1));

  for (const button of notesTabs) button.addEventListener('click', () => {
    setNotesTab(button.dataset.readerNotesTab);
    if (button.dataset.readerNotesTab === 'notes') renderNotes();
    else renderBookmarks();
  });
  exportNotesButton?.addEventListener('click', () => {
    if (!state.bookId) return;
    if (!state.notes.length && !state.bookmarks.length) {
      readerToast('还没有可导出的笔记或书签');
      return;
    }
    const format = exportFormat?.value || 'md';
    const link = document.createElement('a');
    link.href = `/api/reader/export?bookId=${encodeURIComponent(state.bookId)}&format=${encodeURIComponent(format)}`;
    link.download = '';
    document.body.append(link);
    link.click();
    link.remove();
    readerToast('已开始导出笔记');
  });

  // 划线批注工具条
  for (const dot of selectionColors) {
    dot.addEventListener('pointerdown', event => event.preventDefault());
    dot.addEventListener('click', () => {
      const color = dot.dataset.noteColor || 'yellow';
      // 想法编辑框打开时，颜色点只切换待保存划线的颜色
      if (selectionEditor && !selectionEditor.hidden) {
        if (state.pendingSelection) state.pendingSelection.color = color;
        syncSelectionColors(color);
        selectionText?.focus();
        return;
      }
      createNoteFromSelection(color);
    });
  }
  selectionNoteButton?.addEventListener('pointerdown', event => event.preventDefault());
  selectionNoteButton?.addEventListener('click', () => {
    if (!selectionEditor) return;
    selectionEditor.hidden = false;
    syncSelectionColors(state.pendingSelection?.color || 'yellow');
    selectionText?.focus();
  });
  selectionSaveButton?.addEventListener('click', () => {
    createNoteFromSelection(state.pendingSelection?.color || 'yellow', selectionText?.value || '');
  });
  selectionCancelButton?.addEventListener('click', () => {
    if (selectionEditor) selectionEditor.hidden = true;
    if (selectionText) selectionText.value = '';
  });
  selectionCopyButton?.addEventListener('pointerdown', event => event.preventDefault());
  selectionCopyButton?.addEventListener('click', async () => {
    const text = window.getSelection()?.toString() || state.pendingSelection?.text || '';
    if (!text) { hideSelectionBar(); return; }
    try {
      await navigator.clipboard.writeText(text);
      readerToast('已复制选中文字');
    } catch { readerToast('复制失败，请重试'); }
    hideSelectionBar();
  });

  // 划词翻译 / 词典
  selectionTranslateButton?.addEventListener('pointerdown', event => event.preventDefault());
  selectionTranslateButton?.addEventListener('click', () => {
    const text = window.getSelection()?.toString() || state.pendingSelection?.text || '';
    if (!text.trim()) { readerToast('请先选中要翻译的文字'); return; }
    void translateSelection(text);
  });
  translateCloseButton?.addEventListener('click', closeTranslateCard);
  translateCopyButton?.addEventListener('click', async () => {
    const text = translateState.result?.translation || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      readerToast('已复制译文');
    } catch { readerToast('复制失败，请重试'); }
  });
  translateRetryButton?.addEventListener('click', () => {
    if (translateState.text) void translateSelection(translateState.text);
  });

  // AI 读书助手
  assistantToggle?.addEventListener('click', () => {
    if (!state.book || state.book.kind === 'pdf') { readerToast('PDF 暂不支持读书助手'); return; }
    const opening = state.activePanel !== 'assistant';
    if (opening) void refreshAssistantConfig();
    togglePanel('assistant');
  });
  assistantSummaryButton?.addEventListener('click', () => { void sendAssistant({ action: 'summary' }); });
  assistantExplainButton?.addEventListener('click', () => {
    const text = currentPageSpeech().text.replace(/\s+/g, ' ').trim().slice(0, 800);
    if (!text) { readerToast('当前页没有可解释的文字'); return; }
    void sendAssistant({ action: 'explain', text });
  });
  assistantClearButton?.addEventListener('click', () => {
    resetAssistant();
    readerToast('已清空对话');
  });
  assistantForm?.addEventListener('submit', event => {
    event.preventDefault();
    const question = (assistantInput?.value || '').trim();
    if (!question) { readerToast('请输入问题'); assistantInput?.focus(); return; }
    if (assistantInput) assistantInput.value = '';
    void sendAssistant({ action: 'ask', question });
  });
  assistantInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      assistantForm?.requestSubmit();
    }
  });
  assistantOpenConfigButton?.addEventListener('click', () => {
    void closeReader().then(() => document.dispatchEvent(new CustomEvent('zlib:open-ai-settings')));
  });
  selectionAskButton?.addEventListener('pointerdown', event => event.preventDefault());
  selectionAskButton?.addEventListener('click', () => {
    const text = (window.getSelection()?.toString() || state.pendingSelection?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) { readerToast('请先选中要解释的文字'); return; }
    hideSelectionBar();
    clearTextSelection();
    void refreshAssistantConfig();
    closePanels('assistant');
    renderAssistant();
    void sendAssistant({ action: 'explain', text: text.slice(0, 1200) });
  });
  // 记录阅读活跃时间（用于阅读统计）
  readerEl.addEventListener('pointerdown', statsTouchActivity, true);
  readerEl.addEventListener('keydown', statsTouchActivity, true);
  readerEl.addEventListener('wheel', statsTouchActivity, { passive: true });
  readerEl.addEventListener('touchstart', statsTouchActivity, { passive: true });

  // 本书搜索（目录面板顶部）
  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(searchQueryChanged, 140);
  });
  searchInput?.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const query = (searchInput.value || '').trim();
    if (query !== state.searchQuery) {
      clearTimeout(searchTimer);
      searchQueryChanged();
    }
    if (!state.searchResults.length) return;
    searchJumpIndex = (searchJumpIndex + 1) % state.searchResults.length;
    jumpToSearchResult(state.searchResults[searchJumpIndex], searchJumpIndex);
  });
  searchClear?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    searchQueryChanged();
    searchInput.focus();
  });

  // 正文内点击：笔记高亮 → 打开笔记面板；脚注链接 → 原地浮框；其它锚点链接 → 跳到对应页
  contentEl?.addEventListener('click', event => {
    const noteMark = event.target.closest?.('mark.reader-note-mark');
    if (noteMark) {
      event.preventDefault();
      event.stopPropagation();
      const noteId = noteMark.dataset.noteId || '';
      if (!noteId) return;
      state.activeNoteId = noteId;
      state.notesTab = 'notes';
      renderNotesPanel();
      closePanels('bookmarks');
      const item = noteList?.querySelector(`.reader-note-item[data-note-id="${CSS.escape(noteId)}"]`);
      item?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const link = event.target.closest?.('a[href^="#"]');
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    const footnote = resolveFootnote(link);
    if (footnote && showFootnote(link, footnote)) return;
    let anchor = link.getAttribute('href').slice(1);
    try { anchor = decodeURIComponent(anchor); } catch { /* keep raw */ }
    if (anchor) jumpToLocation({ chapter: state.chapter, anchor });
  });

  // 图片等媒体加载完成后重新分页，并保持当前章节内的相对位置
  const onMediaSettled = () => {
    if (!state.open || !state.book || state.book.kind === 'pdf' || state.loading) return;
    if (!contentEl.childElementCount) return;
    clearTimeout(state.layoutTimer);
    state.layoutTimer = setTimeout(() => {
      if (!state.open || !state.book || state.book.kind === 'pdf') return;
      const anchor = state.pageAnchor || currentAnchor();
      repaginate({ ratio: positionRatio(), offset: anchor?.offset ?? null, quote: anchor?.anchor || '', instant: true });
      scheduleProgressSave();
    }, 70);
  };
  contentEl?.addEventListener('load', onMediaSettled, true);
  contentEl?.addEventListener('error', onMediaSettled, true);

  // 点击区域翻页：左 30% 上一页，右 30% 下一页，中间 40% 显示/隐藏工具栏（PDF 同样生效）
  stage?.addEventListener('click', event => {
    if (!state.open || !state.book) return;
    if (footnoteEl && !footnoteEl.hidden) {
      event.preventDefault();
      closeFootnote();
      return;
    }
    if (selectionBar && !selectionBar.hidden) { event.preventDefault(); hideSelectionBar(); return; }
    if (performance.now() < suppressClickUntil) { event.preventDefault(); return; }
    if (event.detail === 0) return;
    if (event.target.closest?.('a, button, input, select, textarea, summary, label, .reader-panel, .reader-appearance, .reader-pdf-bar, .reader-pdf-status')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    if (state.activePanel) { closePanels(); return; }
    const zone = zoneFor(event.clientX);
    if (zone === 'prev') prevPage();
    else if (zone === 'next') nextPage();
    else setChromeHidden(!state.chromeHidden);
  });

  // 左右滑动翻页（触摸 / 触控笔；鼠标拖动保留为选中文字）
  stage?.addEventListener('pointerdown', event => {
    if (!state.open || !state.book) return;
    if (event.pointerType === 'mouse') return;
    if (event.target.closest?.('a, button, input, select, textarea, .reader-panel, .reader-appearance, .reader-pdf-bar')) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() };
  });
  stage?.addEventListener('pointerup', event => {
    if (!gesture || gesture.id !== event.pointerId) { gesture = null; return; }
    const { x, y, time } = gesture;
    gesture = null;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    const elapsed = performance.now() - time;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.3 || elapsed > 800) return;
    suppressClickUntil = performance.now() + 380;
    if (dx < 0) nextPage(); else prevPage();
  });
  stage?.addEventListener('pointercancel', () => { gesture = null; });

  // 滚轮 / 触控板翻页
  stage?.addEventListener('wheel', event => {
    if (!state.open || !state.book || state.book.kind === 'pdf') return;
    if (event.ctrlKey || event.metaKey) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    event.preventDefault();
    const now = performance.now();
    if (now < wheelLockedUntil) return;
    wheelLockedUntil = now + 320;
    if (delta > 0) nextPage(); else prevPage();
  }, { passive: false });

  // 窗口尺寸变化（含浮窗切换、窗口缩放）后重新分页
  if (viewportEl && typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => {
      if (!state.open || state.loading || !state.book || state.book.kind === 'pdf') return;
      if (!contentEl.childElementCount) return;
      clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(() => {
        if (!state.open || state.loading || !state.book || state.book.kind === 'pdf') return;
        const anchor = state.pageAnchor || currentAnchor();
        repaginate({ ratio: positionRatio(), offset: anchor?.offset ?? null, quote: anchor?.anchor || '', instant: true });
      }, 70);
    });
    observer.observe(viewportEl);
  }

  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('pagehide', flushSync);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushSync(); });
  window.addEventListener('booknest:float-state', event => {
    if (!floatToggle) return;
    const floating = Boolean(event.detail?.floating);
    floatToggle.setAttribute('aria-pressed', String(floating));
    floatToggle.title = floating ? '退出浮窗' : '浮窗阅读';
    floatToggle.setAttribute('aria-label', floating ? '退出浮窗模式' : '切换浮窗模式');
  });
}

function onKeydown(event) {
  if (!state.open) return;
  if (event.key === 'Escape' && pdfPageInput && document.activeElement === pdfPageInput) {
    resetPdfPageInput();
    pdfPageInput.blur();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (footnoteEl && !footnoteEl.hidden) {
      closeFootnote({ restoreFocus: true });
    } else if (state.activePanel === 'toc' && searchInput && searchInput.value) {
      searchInput.value = '';
      searchQueryChanged();
      searchInput.focus();
    } else if (selectionBar && !selectionBar.hidden) {
      clearTextSelection();
      hideSelectionBar();
    } else if (translateCard && !translateCard.hidden) {
      closeTranslateCard();
    } else if (state.activePanel) closePanels();
    else if (state.chromeHidden) setChromeHidden(false);
    else void closeReader();
    return;
  }
  if (event.key === 'Tab') {
    const focusable = readerFocusable();
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !readerEl.contains(active)) { event.preventDefault(); last.focus(); }
    } else if (active === last) {
      event.preventDefault(); first.focus();
    }
    return;
  }
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (!state.book) return;
  const pdfMode = state.book.kind === 'pdf';
  if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); prevPage(); }
  else if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); nextPage(); }
  else if (event.key === ' ' || event.key === 'Spacebar') {
    if (event.target.closest?.('button, a, summary')) return;
    event.preventDefault();
    if (event.shiftKey) prevPage(); else nextPage();
  } else if (event.key === 'Home') {
    event.preventDefault();
    if (pdfMode) { if (state.pdf && state.pdfReady) void state.pdf.goToPage(0); }
    else if (state.chapter > 0) loadChapter(0, { page: 0 });
    else setPage(0, { instant: false });
  } else if (event.key === 'End') {
    event.preventDefault();
    if (pdfMode) { if (state.pdf && state.pdfReady) void state.pdf.goToPage(state.pdf.total - 1); }
    else if (state.chapter < chapterCount() - 1) loadChapter(chapterCount() - 1, { page: 'last' });
    else setPage(state.pages - 1, { instant: false });
  } else if (pdfMode && state.pdf && state.pdfReady && (event.key === '+' || event.key === '=')) {
    event.preventDefault();
    void state.pdf.zoomStep(1);
  } else if (pdfMode && state.pdf && state.pdfReady && event.key === '-') {
    event.preventDefault();
    void state.pdf.zoomStep(-1);
  } else if (pdfMode && state.pdf && state.pdfReady && event.key === '0') {
    event.preventDefault();
    void state.pdf.resetFit();
  }
}

ttsLoadPrefs();
bindTtsVoices();
statsTracker.timerId = setInterval(statsTick, 10000);
bindReaderEvents();

// 在浮窗 iframe 中通过 ?openBook=<id> 直接打开指定书籍
const initialParams = new URLSearchParams(location.search);
if (initialParams.get('float') === '1' && initialParams.get('openBook')) {
  const openBookId = initialParams.get('openBook');
  setTimeout(() => { void openReader(openBookId); }, 0);
}
