import { installTextBooklist } from './text-booklist.js';
import { installThemedBooklists } from './themed-booklists.js';
import { confirmAction } from './confirm-dialog.js';
import { installFloating } from './floating.js';
import { queueStatusCount, queueControlState, batchStatus, queueResumeState, batchResumeLabel, queuedJobMessage } from './queue-view.js';

import { bindBookMenus, icon, moreButton, openMenu } from './ui-controls.js';
import { sendToCalibreNo, supportsCalibreNoHandoff } from './calibreno-handoff.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 账号在界面与提示中只展示中间打码后的形式（保留本地部分前 3 位、后 2 位）。
function maskEmail(value) {
  const text = String(value ?? '').trim();
  const at = text.lastIndexOf('@');
  if (at <= 0) return text ? '***' : '';
  const local = text.slice(0, at), domain = text.slice(at);
  const head = local.slice(0, Math.min(3, Math.max(1, local.length - 2)));
  const tail = local.length > 5 ? local.slice(-2) : '';
  return `${head}***${tail}${domain}`;
}
let nextSearchTabId = 0;
function makeSearchTab() {
  return {
    id: String(++nextSearchTabId), draft: { query: '', filters: {} }, filtersOpen: false, scrollY: 0,
    revision: 0, requestController: null, lastAttempt: null, searching: false,
    search: null, books: [], selected: new Map(), page: 1, hasNext: false, pageUrls: new Map(),
    editionGroups: new Map(), comparedEdition: null, warning: '', error: '', needsUser: false, ready: null,
    addingSelection: false,
  };
}
const searchTabs = [makeSearchTab()];
let currentSearchTab = searchTabs[0];
function activeSearchTab() { return currentSearchTab; }
const state = {
  get books() { return activeSearchTab().books; },
  get selected() { return activeSearchTab().selected; },
  get editionGroups() { return activeSearchTab().editionGroups; },
  get comparedEdition() { return activeSearchTab().comparedEdition; },
  queueSelected: new Set(), batchSelected: new Set(), batchExpanded: new Set(),
  app: null,
};
Object.assign(state, { websiteId: null, websiteSelected: new Set(), websiteKnown: new Set(), websitePage: 1 });
let websiteSignature = '', eventsConnected = false;
let linkRevision = 0, linkStale = false;
let queueRevision = 0, websiteRevision = 0, matchingRevision = 0;
const pendingButtons = new WeakSet();
const pendingQueueActions = new Set();
const searchLayouts = ['cover', 'grid', 'list'];
const searchLayoutButtons = $$('#results-toolbar [data-layout]');
const searchLayoutKey = 'booknest.resultLayout';
let legacySearchLayout;
try {
  const saved = localStorage.getItem(searchLayoutKey);
  if (searchLayouts.includes(saved)) legacySearchLayout = saved;
  else if (saved === 'cards') legacySearchLayout = 'grid';
} catch {}
state.layout = legacySearchLayout || 'grid';
let searchLayoutRevision = 0, searchLayoutWrites = Promise.resolve();
let queueSignature = '';
const languages = { chinese: '中文', english: '英文', japanese: '日文', french: '法文', german: '德文', spanish: '西班牙文' };
const statuses = { queued: '等待下载', running: '下载中', completed: '已完成', failed: '失败', cancelled: '已取消', pending: '等待匹配', searching: '匹配中', matched: '待确认', missing: '未找到' };

const toastItems = [];
let toastSeq = 0;
function syncToastHost() {
  const host = $('#toast');
  if (!host) return;
  const hasError = toastItems.some(item => item.error);
  host.hidden = toastItems.length === 0;
  host.setAttribute('role', hasError ? 'alert' : 'status');
  host.setAttribute('aria-live', hasError ? 'assertive' : 'polite');
  host.classList.toggle('has-error', hasError);
}
function scheduleToastDismiss(item, delay) {
  clearTimeout(item.timer);
  item.timer = setTimeout(() => dismissToast(item.id), delay);
}
function dismissToast(id, { restoreFocus = false } = {}) {
  const index = toastItems.findIndex(item => item.id === id);
  if (index < 0) return;
  const [item] = toastItems.splice(index, 1);
  clearTimeout(item.timer);
  const hadFocus = Boolean(item.el && item.el.contains(document.activeElement));
  item.el?.remove();
  syncToastHost();
  if (restoreFocus && hadFocus && item.returnFocus?.isConnected) item.returnFocus.focus({ preventScroll: true });
}
function toast(message, error = false, returnFocus = null) {
  const host = $('#toast');
  const text = String(message ?? '').trim();
  if (!host || !text) return;
  if (!error) {
    for (const item of [...toastItems]) if (!item.error) dismissToast(item.id);
  } else {
    const duplicate = toastItems.find(item => item.error && item.message === text);
    if (duplicate) { scheduleToastDismiss(duplicate, 20000); return; }
    const errors = toastItems.filter(item => item.error);
    if (errors.length >= 3) dismissToast(errors[0].id);
  }
  const focused = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const item = {
    id: ++toastSeq, message: text, error, timer: null, el: null,
    returnFocus: returnFocus || focused,
  };
  const el = document.createElement('div');
  el.className = error ? 'toast-item error' : 'toast-item';
  el.dataset.toastId = String(item.id);
  const body = document.createElement('span');
  body.className = 'toast-text';
  body.textContent = text;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  close.addEventListener('click', () => dismissToast(item.id, { restoreFocus: true }));
  el.append(body, close);
  item.el = el;
  toastItems.push(item);
  host.append(el);
  if (error) {
    const pause = () => clearTimeout(item.timer);
    const resume = () => scheduleToastDismiss(item, 12000);
    el.addEventListener('mouseenter', pause);
    el.addEventListener('mouseleave', resume);
    el.addEventListener('focusin', pause);
    el.addEventListener('focusout', resume);
    scheduleToastDismiss(item, 20000);
  } else {
    scheduleToastDismiss(item, 5000);
  }
  syncToastHost();
}
function notice(id, message, error = false) { const el = $(id); el.textContent = message || ''; el.hidden = !message; el.classList.toggle('danger', error); }
function ensureFieldError(input) {
  if (!input) return null;
  if (!input.id) input.id = `field-${Math.random().toString(36).slice(2, 8)}`;
  const errorId = `${input.id}-error`;
  let error = document.getElementById(errorId);
  if (!error) {
    error = document.createElement('p');
    error.id = errorId;
    error.className = 'field-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const anchor = input.closest('.setting-control') || input.parentElement;
    anchor?.append(error);
  }
  return error;
}
function setFieldError(input, message) {
  const error = ensureFieldError(input);
  if (!error) return;
  if (message) {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    const described = new Set((input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    described.add(error.id);
    input.setAttribute('aria-describedby', [...described].join(' '));
  } else {
    error.textContent = '';
    error.hidden = true;
    input.removeAttribute('aria-invalid');
    const described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== error.id);
    if (described.length) input.setAttribute('aria-describedby', described.join(' '));
    else input.removeAttribute('aria-describedby');
  }
}
function apiHttpMessage(status) {
  if (status === 401 || status === 403) return '没有权限执行该操作，请检查账号或站点设置';
  if (status === 404) return '请求的本地接口不存在，请确认应用版本一致';
  if (status === 429) return '操作过于频繁，请稍后重试';
  if (status >= 500) return `本地服务暂时不可用（HTTP ${status}），请稍后重试`;
  return `请求失败（HTTP ${status}），请稍后重试`;
}
async function api(route, input, signal) {
  const options = input === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: JSON.stringify(input) };
  const deadline = signal ?? AbortSignal.timeout(input === undefined || route === 'library/known' ? 12_000 : 120_000);
  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(`/api/${route}`, { ...options, signal: deadline });
      break;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      if (error?.name === 'TimeoutError') throw Object.assign(new Error('请求超时，请稍后重试'), { kind: 'timeout', status: 0 });
      // 连接池复用到刚被回收的 keep-alive 套接字时可能瞬时失败，GET 请求自动重试一次再判断断线。
      if (attempt === 0 && options.method === undefined && !deadline?.aborted) {
        await new Promise(resolve => setTimeout(resolve, 140));
        if (deadline?.aborted) {
          if (deadline.reason?.name === 'TimeoutError') throw Object.assign(new Error('请求超时，请稍后重试'), { kind: 'timeout', status: 0 });
          throw error;
        }
        continue;
      }
      throw Object.assign(new Error('无法连接本地服务，请确认 BookNest 仍在运行，然后重试'), { kind: 'network', status: 0 });
    }
  }
  let raw = '';
  try { raw = await response.text(); } catch { raw = ''; }
  let data = null;
  if (raw) { try { data = JSON.parse(raw); } catch { data = null; } }
  if (!response.ok) {
    const serverMessage = data && typeof data.error === 'string' && data.error.trim() ? data.error.trim() : '';
    throw Object.assign(new Error(serverMessage || apiHttpMessage(response.status)), {
      status: response.status, kind: serverMessage ? 'server' : 'http', needsUser: data?.needsUser === true,
    });
  }
  if (!data || typeof data !== 'object') {
    throw Object.assign(new Error(`本地服务返回异常（HTTP ${response.status}），请稍后重试`), { status: response.status, kind: 'server' });
  }
  return data;
}
async function task(button, fn, options = {}) {
  if (button && pendingButtons.has(button)) return;
  if (serviceConnected === false && button?.id !== 'connection-retry') {
    toast('本地服务未连接，请先点击页面顶部的「重新连接」', true);
    return;
  }
  const busyText = typeof options === 'string' ? options : options?.busyText;
  const originalHtml = button ? button.innerHTML : '';
  const widthBefore = button ? button.getBoundingClientRect().width : 0;
  if (button) pendingButtons.add(button);
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (busyText && button.textContent.trim() !== busyText) {
      if (widthBefore > 0) button.style.minWidth = `${Math.ceil(widthBefore)}px`;
      button.dataset.busyText = busyText;
      button.textContent = busyText;
    }
  }
  try { await fn(); } catch (e) { toast(e.message, true, button); } finally {
    if (button) pendingButtons.delete(button);
    if (button) {
      if (button.dataset.busyText) {
        if (button.textContent === button.dataset.busyText) button.innerHTML = originalHtml;
        delete button.dataset.busyText;
        button.style.minWidth = '';
      }
      button.removeAttribute('aria-busy');
      if (button.hasAttribute('data-dirty-submit') && button.form && formDirtyGuards.has(button.form)) syncFormDirty(button.form);
      else button.disabled = false;
    }
    syncControls();
  }
}

/* ---------- 设置表单 dirty 状态与保存反馈 ---------- */
const formDirtyGuards = new WeakMap();
const formDirtyTimers = new WeakMap();

function formValueSignature(form) {
  const controls = [...form.querySelectorAll('input, select, textarea')].filter(el => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    return !el.disabled && !['hidden', 'file', 'submit', 'button', 'reset'].includes(type);
  });
  return controls.map(el => {
    let value;
    if (el.type === 'checkbox' || el.type === 'radio') value = el.checked ? '1' : '0';
    else if (el.id === 'account-email' && el.dataset.masked === '1' && state.app?.account?.email) value = state.app.account.email;
    else value = el.value;
    return `${el.id || el.name || ''}=${value}`;
  }).join('\u0001');
}

function guardFormDirty(form) {
  if (!form || formDirtyGuards.has(form)) return formDirtyGuards.get(form) || null;
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.dataset.dirtySubmit = '1';
  const actions = form.querySelector('.settings-actions, .setting-form-actions') || form;
  const note = document.createElement('span');
  note.className = 'form-dirty-note';
  note.dataset.formDirtyNote = '1';
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  note.hidden = true;
  actions.insertBefore(note, actions.firstChild);
  const guard = { form, submit, note, baseline: undefined };
  formDirtyGuards.set(form, guard);
  if (submit) submit.disabled = true;
  form.addEventListener('focusin', () => {
    if (guard.baseline === undefined) {
      guard.baseline = formValueSignature(form);
      syncFormDirty(form);
    }
  }, true);
  form.addEventListener('input', () => syncFormDirty(form), true);
  form.addEventListener('change', () => syncFormDirty(form), true);
  form.addEventListener('reset', () => setTimeout(() => refreshFormBaselineIfClean(form), 0));
  return guard;
}

function syncFormDirty(form) {
  const guard = formDirtyGuards.get(form);
  if (!guard || guard.baseline === undefined) return;
  const dirty = formValueSignature(form) !== guard.baseline;
  const wasDirty = form.dataset.dirty === '1';
  if (dirty) {
    clearTimeout(formDirtyTimers.get(form));
    form.dataset.dirty = '1';
  } else {
    delete form.dataset.dirty;
  }
  if (guard.note) {
    if (dirty) {
      guard.note.textContent = '有未保存更改';
      guard.note.dataset.tone = 'dirty';
      guard.note.hidden = false;
    } else if (wasDirty) {
      guard.note.textContent = '';
      guard.note.hidden = true;
    }
  }
  if (guard.submit) guard.submit.disabled = pendingButtons.has(guard.submit) || !dirty;
}

function refreshFormBaselineIfClean(form) {
  const guard = formDirtyGuards.get(form);
  if (!guard) return;
  if (form.dataset.dirty === '1' && guard.baseline !== undefined) return;
  guard.baseline = formValueSignature(form);
  syncFormDirty(form);
}

function refreshAllFormBaselinesIfClean() {
  for (const form of document.querySelectorAll('form')) {
    if (formDirtyGuards.has(form)) refreshFormBaselineIfClean(form);
  }
}

function markFormSaved(form) {
  const guard = formDirtyGuards.get(form);
  if (!guard) return;
  clearTimeout(formDirtyTimers.get(form));
  guard.baseline = formValueSignature(form);
  delete form.dataset.dirty;
  if (guard.submit) guard.submit.disabled = true;
  if (guard.note) {
    guard.note.textContent = '已保存';
    guard.note.dataset.tone = 'saved';
    guard.note.hidden = false;
    formDirtyTimers.set(form, setTimeout(() => {
      if (form.dataset.dirty !== '1' && guard.note?.dataset.tone === 'saved') {
        guard.note.textContent = '';
        guard.note.hidden = true;
      }
    }, 1600));
  }
}
function setDisabled(selector, disabled) {
  const button = $(selector);
  button.disabled = disabled || pendingButtons.has(button);
}
function syncControls() {
  textBooklist.syncControls();
  themedBooklists.syncControls();
  setDisabled('#delete-selected-batches', !state.batchSelected.size);
  setDisabled('#clear-selected-queue', !state.queueSelected.size);
  if (state.app) { setDisabled('#pause-queue', state.app.queue.paused && !queueStatusCount(state.app.queue, 'running') && !(state.app.queue.autoPause?.kind === 'quota' && !state.app.queue.autoPause.manual && state.app.queue.quotaRecovery?.enabled)); setDisabled('#resume-queue', queueResumeState(state.app.queue).disabled); }
  selection();
  websiteControls();
}
const aiSettingsGroup = $('#group-ai-settings-title');
const aiSettingsButtons = $$('#group-ai-settings-title [data-ai-settings]');
const aiQuickEntry = $('#ai-quick-entry');

function activeAiSection() {
  if (!$('#view-settings') || $('#view-settings').hidden || !aiSettingsGroup || aiSettingsGroup.hidden) return null;
  return aiSettingsButtons.find(button => button.getAttribute('aria-pressed') === 'true')?.dataset.aiSettings ?? null;
}

function notifyAiSettings() {
  const section = activeAiSection();
  if (aiQuickEntry) {
    aiQuickEntry.classList.toggle('is-active', Boolean(section));
    if (section) aiQuickEntry.setAttribute('aria-current', 'page');
    else aiQuickEntry.removeAttribute('aria-current');
  }
  document.dispatchEvent(new CustomEvent('zlib:ai-settings-change', { detail: { section } }));
}

function view(name) {
  if (name === 'ai') { openAiSettings(); return; }
  const settingsWasVisible = !$('#view-settings').hidden;
  const searchWasVisible = !$('#view-search').hidden;
  if (searchWasVisible && name !== 'search') saveSearchTabView();
  for (const el of $$('.view')) {
    const hidden = el.id !== `view-${name}`;
    if (el.hidden !== hidden) el.hidden = hidden;
  }
  $$('.nav').forEach(el => {
    const current = el.classList.toggle('active', el.dataset.view === name);
    if (current) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  if (name === 'queue' && state.app) renderQueue(state.app.queue);
  if (name === 'search' && !searchWasVisible) window.scrollTo(0, activeSearchTab().scrollY);
  if (name === 'booklist' && state.app) {
    textBooklist.renderMatching(state.app.matching);
    renderWebsiteBooklist(state.app.websiteBooklist);
  }
  if (name === 'booklist') { void loadSearchOptions(); void loadSearchCategories(); }
  if (name === 'booklists') themedBooklists.enter();
  if (name === 'recommend') ensureRecommendations();
  if (name === 'settings' || settingsWasVisible) notifyAiSettings();
  shellOnViewChange(name);
  window.dispatchEvent(new CustomEvent('booknest:view', { detail: { name } }));
}
$$('[data-view]').forEach(button => button.addEventListener('click', () => view(button.dataset.view)));

function selectSection(buttons, current) {
  for (const button of buttons) {
    const active = current === button;
    document.getElementById(button.getAttribute('aria-controls')).hidden = !active;
    button.setAttribute('aria-pressed', String(active));
  }
}
const sourceButtons = $$('[data-source]');
for (const button of sourceButtons) button.onclick = () => selectSection(sourceButtons, button);

/* ---------- 设置中心：分区切换 / 记忆 / 快速检索 ---------- */
const settingsButtons = $$('#view-settings [data-settings]');
const settingsContentPane = $('#view-settings .settings-content');
const settingsSearchInput = $('#settings-search');
const settingsSearchResults = $('#settings-search-results');
const settingsSearchClear = $('#settings-search-clear');
const SETTINGS_SECTION_KEY = 'booknest.settingsSection';
let settingsSearchItems = null;

function syncSettingsSearchClear() {
  if (settingsSearchClear) settingsSearchClear.hidden = !settingsSearchInput?.value;
}
function setSettingsSearchExpanded(open) {
  if (settingsSearchInput) settingsSearchInput.setAttribute('aria-expanded', open ? 'true' : 'false');
  syncSettingsSearchClear();
}
function hideSettingsSearchResults() {
  if (settingsSearchResults) {
    settingsSearchResults.hidden = true;
    settingsSearchResults.replaceChildren();
  }
  setSettingsSearchExpanded(false);
}

function clearSettingsSearch() {
  if (settingsSearchInput) settingsSearchInput.value = '';
  hideSettingsSearchResults();
}

function selectSettingsSection(button, { scroll = true, remember = true } = {}) {
  if (!button) return;
  selectSection(settingsButtons, button);
  if (scroll) settingsContentPane?.scrollTo(0, 0);
  if (remember) {
    try { localStorage.setItem(SETTINGS_SECTION_KEY, button.dataset.settings); } catch {}
  }
  notifyAiSettings();
}

for (const button of settingsButtons) {
  button.onclick = () => {
    clearSettingsSearch();
    selectSettingsSection(button);
  };
}

try {
  const savedSection = localStorage.getItem(SETTINGS_SECTION_KEY);
  const savedButton = savedSection && settingsButtons.find(button => button.dataset.settings === savedSection);
  if (savedButton) selectSection(settingsButtons, savedButton);
} catch {}

function buildSettingsSearchItems() {
  const items = [];
  const seen = new Set();
  const hiddenWithinGroup = (el, group) => {
    for (let node = el; node && node !== group; node = node.parentElement) if (node.hidden) return true;
    return false;
  };
  for (const button of settingsButtons) {
    const group = document.getElementById(button.getAttribute('aria-controls'));
    if (!group) continue;
    const section = button.querySelector('.settings-nav-text')?.textContent?.trim() || button.textContent.trim();
    const add = (el, title, description = '') => {
      if (!el || seen.has(el)) return;
      const label = String(title || '').replace(/\s+/g, ' ').trim();
      if (!label) return;
      seen.add(el);
      items.push({ el, label, section, text: `${section} ${label} ${description}`.toLowerCase() });
    };
    for (const el of group.querySelectorAll('.setting-row')) {
      if (hiddenWithinGroup(el, group)) continue;
      const titleEl = el.querySelector('.setting-title');
      const descEl = el.querySelector('.setting-description');
      add(el, titleEl?.textContent || descEl?.textContent || el.textContent.slice(0, 36), descEl?.textContent || '');
    }
    for (const el of group.querySelectorAll('.settings-card-head')) {
      if (hiddenWithinGroup(el, group)) continue;
      const heading = el.querySelector('h3');
      if (heading) add(el.closest('.settings-panel') || el, heading.textContent, el.querySelector('.setting-description')?.textContent || '');
    }
    for (const summary of group.querySelectorAll('details > summary')) {
      if (summary.closest('.settings-card-head') || hiddenWithinGroup(summary, group)) continue;
      add(summary, summary.textContent, '');
    }
    if (group.id === 'group-ai-settings-title') {
      for (const button of group.querySelectorAll('[data-ai-settings]')) {
        const pane = document.getElementById(button.getAttribute('aria-controls'));
        if (!pane) continue;
        const heading = pane.querySelector('.ai-pane-title, h2');
        add(pane, heading?.textContent || button.textContent, button.textContent);
      }
    }
  }
  return items;
}

function jumpToSettingsItem(item) {
  if (!item) return;
  const aiPane = item.el.closest('.ai-pane');
  if (aiPane) {
    const tab = aiSettingsButtons.find(button => button.getAttribute('aria-controls') === aiPane.id);
    if (tab) { selectSection(aiSettingsButtons, tab); notifyAiSettings(); }
  }
  for (let details = item.el.closest('details'); details; details = details.parentElement?.closest('details')) details.open = true;
  const group = item.el.closest('.settings-group');
  const sectionButton = group && settingsButtons.find(button => button.getAttribute('aria-controls') === group.id);
  if (sectionButton) selectSettingsSection(sectionButton, { scroll: false });
  const target = item.el.classList.contains('setting-row') ? item.el : (item.el.closest('.setting-row') || item.el);
  clearSettingsSearch();
  requestAnimationFrame(() => {
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    target.classList.remove('settings-jump-target');
    void target.offsetWidth;
    target.classList.add('settings-jump-target');
    window.setTimeout(() => target.classList.remove('settings-jump-target'), 1200);
  });
}

function highlightSettingsText(text, terms) {
  const fragment = document.createDocumentFragment();
  const lower = text.toLowerCase();
  let cursor = 0;
  while (cursor < text.length) {
    let bestIndex = -1, bestTerm = '';
    for (const term of terms) {
      if (!term) continue;
      const found = lower.indexOf(term, cursor);
      if (found >= 0 && (bestIndex < 0 || found < bestIndex || (found === bestIndex && term.length > bestTerm.length))) {
        bestIndex = found;
        bestTerm = term;
      }
    }
    if (bestIndex < 0) { fragment.append(text.slice(cursor)); break; }
    if (bestIndex > cursor) fragment.append(text.slice(cursor, bestIndex));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(bestIndex, bestIndex + bestTerm.length);
    fragment.append(mark);
    cursor = bestIndex + bestTerm.length;
  }
  return fragment;
}
function renderSettingsSearch(query) {
  if (!settingsSearchResults) return;
  syncSettingsSearchClear();
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    hideSettingsSearchResults();
    return;
  }
  settingsSearchItems ??= buildSettingsSearchItems();
  const matches = settingsSearchItems.filter(item => terms.every(term => item.text.includes(term))).slice(0, 8);
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'settings-search-empty';
    empty.setAttribute('role', 'status');
    empty.textContent = '没有找到相关设置，试试「站点」「额度」「主题」等关键词。';
    settingsSearchResults.replaceChildren(empty);
    settingsSearchResults.hidden = false;
    setSettingsSearchExpanded(true);
    return;
  }
  settingsSearchResults.replaceChildren(...matches.map((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `settings-search-hit-${index}`;
    button.className = 'settings-search-hit';
    button.setAttribute('role', 'option');
    const title = document.createElement('strong');
    title.append(highlightSettingsText(item.label, terms));
    const section = document.createElement('small');
    section.textContent = item.section;
    button.append(title, section);
    button.addEventListener('click', () => jumpToSettingsItem(item));
    return button;
  }));
  settingsSearchResults.hidden = false;
  setSettingsSearchExpanded(true);
}

if (settingsSearchInput) {
  settingsSearchInput.addEventListener('input', () => renderSettingsSearch(settingsSearchInput.value));
  settingsSearchInput.addEventListener('focus', () => { if (settingsSearchInput.value.trim()) renderSettingsSearch(settingsSearchInput.value); });
  settingsSearchInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      const first = settingsSearchResults?.querySelector('.settings-search-hit');
      if (first) { event.preventDefault(); first.click(); }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      clearSettingsSearch();
      settingsSearchInput.blur();
    } else if (event.key === 'ArrowDown') {
      const first = settingsSearchResults?.querySelector('.settings-search-hit');
      if (first) { event.preventDefault(); first.focus(); }
    }
  });
  settingsSearchClear?.addEventListener('click', () => { clearSettingsSearch(); settingsSearchInput.focus(); });
  settingsSearchResults?.addEventListener('keydown', event => {
    const hits = [...settingsSearchResults.querySelectorAll('.settings-search-hit')];
    const index = hits.indexOf(document.activeElement);
    if (index < 0) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); hits[Math.min(hits.length - 1, index + 1)]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (index === 0) settingsSearchInput.focus(); else hits[index - 1]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); hits[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); hits.at(-1)?.focus(); }
    else if (event.key === 'Escape') { event.preventDefault(); settingsSearchInput.focus(); }
  });
  document.addEventListener('pointerdown', event => {
    if (!settingsSearchResults || settingsSearchResults.hidden) return;
    if (!event.target.closest('.settings-nav-head')) hideSettingsSearchResults();
  });
}
function openAiSettings(section) {
  if (!settingsButtons.length) return;
  view('settings');
  const settingsButton = settingsButtons.find(button => button.dataset.settings === 'ai-settings-title');
  if (settingsButton) selectSettingsSection(settingsButton);
  const target = (section && aiSettingsButtons.find(button => button.dataset.aiSettings === section))
    || aiSettingsButtons.find(button => button.getAttribute('aria-pressed') === 'true')
    || aiSettingsButtons[0];
  if (target) selectSection(aiSettingsButtons, target);
  settingsContentPane?.scrollTo(0, 0);
  notifyAiSettings();
  target?.focus({ preventScroll: true });
}

for (const button of aiSettingsButtons) button.addEventListener('click', () => {
  selectSection(aiSettingsButtons, button);
  settingsContentPane?.scrollTo(0, 0);
  notifyAiSettings();
});
document.addEventListener('zlib:open-ai-settings', event => openAiSettings(event.detail?.section));
aiQuickEntry?.addEventListener('click', () => openAiSettings());

const desktop = window.desktopLibrary;
$('.brand').addEventListener('click', event => {
  event.preventDefault();
  view('search');
});
const windowControls = desktop?.windowControls;
if (desktop && windowControls && document.documentElement.dataset.floatWindow !== '1') {
  const controls = $('#window-controls');
  const maximizeButton = $('#window-maximize');
  if (controls && maximizeButton) {
    controls.hidden = false;
    document.documentElement.dataset.desktopWindow = '1';
    const applyMaximized = maximized => {
      controls.classList.toggle('is-maximized', Boolean(maximized));
      maximizeButton.setAttribute('aria-label', maximized ? '还原' : '最大化');
      maximizeButton.title = maximized ? '还原' : '最大化';
    };
    windowControls.isMaximized().then(applyMaximized).catch(() => {});
    windowControls.onMaximizedChange(applyMaximized);
    $('#window-minimize').addEventListener('click', () => windowControls.minimize());
    maximizeButton.addEventListener('click', () => windowControls.toggleMaximize());
    $('#window-close').addEventListener('click', () => windowControls.close());
    $('#topbar')?.addEventListener('dblclick', event => {
      if (event.target.closest('button, a, input, select, textarea, [role="button"], .topbar-search, .window-controls')) return;
      windowControls.toggleMaximize();
    });
  }
}

if (desktop?.menuItems) {
  const trigger = $('#app-menu');
  const icons = { booklist: 'upload', convert: 'replace', folder: 'folder', settings: 'settings', quit: 'logout' };
  desktop.menuItems().then(items => {
    if (!items.length) return;
    trigger.hidden = false;
    trigger.onclick = () => openMenu(trigger, items.map(item => item && { ...item, icon: icons[item.id],
      run: () => desktop.runMenuItem(item.id).catch(error => toast(error.message, true)) }));
  }).catch(error => toast(error.message, true));
}
if (desktop?.importLegacy) $('#import-legacy').onclick = () => desktop.importLegacy();
desktop?.onMenuCommand?.(async command => {
  if (document.querySelector('dialog:modal')) return;
  if (command === 'settings') {
    view('settings');
    $('[data-settings][aria-pressed="true"]').focus();
  }
  if (command === 'booklist') {
    view('booklist');
    $('[data-source="text"]').click();
    const text = $('#booklist-text');
    text.focus();
    try {
      const contents = await desktop.chooseBooklistText();
      if (typeof contents === 'string') textBooklist.replaceBooklistText(contents);
    } catch (error) { toast(error.message, true); }
  }
  if (command === 'convert') {
    try {
      const file = await desktop.chooseConversionFile();
      if (!file) return;
      view('library');
      const { openConversion } = await import('./conversion.js');
      openConversion(file);
    } catch (error) { toast(error.message, true); }
  }
});

const themeOptions = $$('input[name="appearance-theme"]');
let savedTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
let themeWrite = Promise.resolve();
let themeRevision = 0;

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  for (const option of themeOptions) option.checked = option.value === theme;
  try { localStorage.setItem('booknest.theme', theme); } catch {}
}

applyTheme(savedTheme);
$('#appearance-options').addEventListener('change', event => {
  if (!themeOptions.includes(event.target)) return;
  const { value: theme } = event.target;
  const revision = ++themeRevision;
  applyTheme(theme);
  themeWrite = themeWrite.then(async () => {
    try {
      const saved = await api('appearance', { theme });
      savedTheme = saved.theme;
      if (themeRevision === revision) { applyTheme(savedTheme); updateSettingsHubMeta(); }
    } catch (error) {
      if (themeRevision === revision) {
        applyTheme(savedTheme);
        updateSettingsHubMeta();
        toast(`外观设置未保存：${error.message}`, true);
      }
    }
  });
  updateSettingsHubMeta();
});

const listFilters = $('#search-filters').cloneNode(true);
listFilters.querySelector('#reset-filters').remove();
$('#list-filters').replaceChildren(...listFilters.children);
function filters(container) { return Object.fromEntries([...$(container).querySelectorAll('[name]')].map(el => [el.name, el.value])); }
const searchFilters = $('#search-filters');
const filterToggle = $('#toggle-filters');
const searchFilterContainers = ['#search-filters', '#list-filters'];
let searchOptionsLoaded = false;
let searchCategoriesLoaded = false;
let searchCategoriesRequest = null;
function fillFilterSelect(name, options, placeholder) {
  for (const container of searchFilterContainers) {
    const select = document.querySelector(`${container} select[name="${name}"]`);
    if (!select) continue;
    const current = select.value;
    const fragment = document.createDocumentFragment();
    fragment.append(new Option(placeholder, ''));
    for (const item of options) fragment.append(new Option(item.label, item.value));
    select.replaceChildren(fragment);
    select.value = options.some(item => item.value === current) ? current : '';
  }
}
async function loadSearchOptions() {
  if (searchOptionsLoaded) return;
  try {
    const data = await api('search/options');
    if (data.formats?.length) fillFilterSelect('format', data.formats, '全部格式');
    if (data.languages?.length) fillFilterSelect('language', data.languages, '全部语言');
    if (data.types?.length) fillFilterSelect('type', data.types, '全部类型');
    searchOptionsLoaded = true;
  } catch { /* 保留静态兜底选项 */ }
}
async function loadSearchCategories(force = false) {
  if (searchCategoriesLoaded && !force) return;
  if (searchCategoriesRequest && !force) return searchCategoriesRequest;
  searchCategoriesRequest = (async () => {
    try {
      const data = await api(`search/categories${force ? '?refresh=1' : ''}`, undefined, AbortSignal.timeout(90_000));
      const categories = Array.isArray(data.categories) ? data.categories : [];
      if (!categories.length) return;
      for (const container of searchFilterContainers) {
        const select = document.querySelector(`${container} select[name="category"]`);
        if (!select) continue;
        const current = select.value;
        const fragment = document.createDocumentFragment();
        fragment.append(new Option('全部分类', ''));
        for (const top of categories) {
          const group = document.createElement('optgroup');
          group.label = top.name;
          group.append(new Option(`${top.name}（全部）`, top.path));
          for (const child of top.children || []) group.append(new Option(child.name, child.path));
          fragment.append(group);
        }
        select.replaceChildren(fragment);
        select.value = [...select.options].some(option => option.value === current) ? current : '';
      }
      searchCategoriesLoaded = true;
      summarizeFilters();
    } catch { /* 分类列表读取失败时保留“全部分类”，不影响普通搜索 */ }
    finally { searchCategoriesRequest = null; }
  })();
  return searchCategoriesRequest;
}
filterToggle.onclick = () => {
  searchFilters.hidden = !searchFilters.hidden;
  filterToggle.setAttribute('aria-expanded', String(!searchFilters.hidden));
  if (!searchFilters.hidden) { void loadSearchOptions(); void loadSearchCategories(); }
};
function summarizeFilters() {
  const summary = $('#filter-summary');
  const buttons = [...searchFilters.querySelectorAll('[name]')].filter(el => el.value).map(el => {
    const button = document.createElement('button');
    const prefix = { yearFrom: '从 ', yearTo: '至 ' }[el.name] || '';
    const label = prefix + (el.selectedOptions?.[0]?.text || el.value);
    button.type = 'button';
    button.textContent = label + ' ×';
    button.setAttribute('aria-label', '清除筛选 ' + label);
    button.onclick = () => { el.value = ''; summarizeFilters(); filterToggle.focus(); };
    return button;
  });
  summary.replaceChildren(...buttons);
  summary.hidden = !buttons.length;
}
searchFilters.addEventListener('input', summarizeFilters);
searchFilters.addEventListener('change', summarizeFilters);
searchFilters.addEventListener('invalid', () => {
  searchFilters.hidden = false;
  filterToggle.setAttribute('aria-expanded', 'true');
}, true);
$('#reset-filters').onclick = () => {
  for (const field of searchFilters.querySelectorAll('[name]')) field.value = '';
  summarizeFilters();
};

const knownLibraryBooks = new Map();
const pendingKnownBooks = new Map();
let checkingKnownBooks = false;
let knownCheckRetryAt = 0;
const editionKey = book => JSON.stringify([book.url, book.format || '']);
const isKnownEdition = book => Boolean(book && knownLibraryBooks.get(editionKey(book))?.known);

function localEditionBadge(book) {
  return `<span class="local-edition" data-known-edition="${escapeHtml(editionKey(book))}" title="书库中已有这本书（同一版本或书名 / 文件名关键词重合）" ${isKnownEdition(book) ? '' : 'hidden'}>本地已有</span>`;
}

async function checkKnownEditions(books) {
  if (Date.now() < knownCheckRetryAt) return;
  for (const book of books) {
    if (typeof book?.url !== 'string') continue;
    const key = editionKey(book);
    if ((knownLibraryBooks.get(key)?.expires || 0) <= Date.now()) {
      pendingKnownBooks.set(key, { url: book.url, format: book.format || '' });
    }
  }
  if (checkingKnownBooks) return;
  checkingKnownBooks = true;
  try {
    while (pendingKnownBooks.size) {
      const batch = [...pendingKnownBooks].slice(0, 200);
      const result = await api('library/known', { books: batch.map(([, book]) => book) });
      const known = new Set((result.books || []).map(editionKey));
      for (const [key] of batch) {
        knownLibraryBooks.set(key, { known: known.has(key), expires: Date.now() + 30000 });
        pendingKnownBooks.delete(key);
      }
      $$('[data-known-edition]').forEach(badge => {
        badge.hidden = !knownLibraryBooks.get(badge.dataset.knownEdition)?.known;
      });
      textBooklist.updateKnown();
      if (state.app?.websiteBooklist) updateWebsiteSummary(state.app.websiteBooklist);
      if (knownLibraryBooks.size > 4000) {
        for (const [key, value] of knownLibraryBooks) if (value.expires < Date.now()) knownLibraryBooks.delete(key);
      }
    }
  } catch {
    // Searching and importing remain usable while the local copy check is unavailable.
    pendingKnownBooks.clear();
    knownCheckRetryAt = Date.now() + 10000;
  } finally {
    checkingKnownBooks = false;
  }
}

function workflowResultText(target, { added, reused = 0, skipped = 0 }) {
  const duplicates = Math.max(0, skipped - reused);
  const addedMessage = target === 'search-ready'
    ? added && `已加入下载队列 · ${added} 本`
    : `已加入 ${added} 本`;
  const message = [addedMessage, reused && `本地已有 ${reused} 本，已复用`, duplicates && `${duplicates} 本已有任务或记录`].filter(Boolean).join(' · ');
  return added && state.app?.queue?.paused ? message + ' · 总队列已暂停' : message;
}

function showWorkflowResult(target, result) {
  $(`#${target}-text`).textContent = workflowResultText(target, result);
  $(`#${target}`).hidden = false;
}

function editionMetadata(book) {
  return [book.format, languages[book.language] || book.language, book.year, book.edition, book.size].filter(Boolean).join(' · ') || '版本信息未标注';
}

const unknownAuthor = /^(?:作者未知|未知作者|作者不详|未知|佚名|不详|匿名|unknown(?: author)?|anonymous|n\/a|[—–-])$/i;

function authorSearchButton(value) {
  const author = String(value || '').trim();
  const label = escapeHtml(author || '作者未知');
  if (!author || author.length > 300 || unknownAuthor.test(author.normalize('NFKC'))) return label;
  return `<button class="search-author-link" type="button" data-author-query="${label}" title="搜索作者 ${label}">${label}</button>`;
}

function titleAuthorKey(book) {
  const normalize = value => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const title = normalize(book.title);
  const author = normalize(book.author);
  return title && author && !unknownAuthor.test(author) ? JSON.stringify([title, author]) : '';
}

function selection() {
  $('#download-selected').hidden = !state.selected.size;
  $('#selected-count').textContent = state.selected.size;
  setDisabled('#download-selected', !state.selected.size || activeSearchTab().addingSelection);
  const checked = state.books.filter(b => state.selected.has(b.id)).length;
  $('#select-all').checked = !!state.books.length && checked === state.books.length;
  $('#select-all').indeterminate = checked > 0 && checked < state.books.length;
  $('#select-all').disabled = !state.books.length;
  $$('#edition-comparison [data-edition-index]').forEach(input => {
    input.checked = state.selected.has(state.books[Number(input.dataset.editionIndex)]?.id);
  });
}
function coverUrl(value) {
  try { const url = new URL(value, location.origin); return value && !url.username && !url.password && (url.protocol === 'https:' || url.origin === location.origin) ? url.href : ''; } catch { return ''; }
}
const searchCoverCache = new Map();
const searchCoverCacheLimit = 64;

function renderSearchCovers(grid) {
  const eagerCount = state.layout === 'list' ? 3 : 6;
  const highPriorityCount = state.layout === 'list' ? 2 : 3;
  for (const [index, book] of state.books.entries()) {
    const src = coverUrl(book.cover);
    if (!src) continue;
    const key = JSON.stringify([book.id, src]);
    let image = searchCoverCache.get(key);
    const reuse = image && !image.isConnected;
    if (!reuse) {
      image = document.createElement('img');
      image.className = 'book-cover-image';
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('load', () => image.parentElement?.classList.add('has-image'), { once: true });
      image.addEventListener('error', () => {
        if (searchCoverCache.get(key) === image) searchCoverCache.delete(key);
        image.remove();
      }, { once: true });
    }
    image.alt = `${book.title} 的封面`;
    image.loading = index < eagerCount ? 'eager' : 'lazy';
    image.fetchPriority = index < highPriorityCount ? 'high' : 'auto';
    const link = grid.children[index].querySelector('.book-cover-link');
    link.before(image);
    if (reuse) link.parentElement.classList.toggle('has-image', image.complete && image.naturalWidth > 0);
    else image.src = src;
    searchCoverCache.delete(key);
    searchCoverCache.set(key, image);
  }
  while (searchCoverCache.size > searchCoverCacheLimit) searchCoverCache.delete(searchCoverCache.keys().next().value);
}

function applyLayout() {
  const grid = $('#book-grid');
  grid.classList.toggle('grid-view', state.layout === 'grid');
  grid.classList.toggle('cover-view', state.layout === 'cover');
  grid.classList.toggle('list-view', state.layout === 'list');
  for (const button of searchLayoutButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.layout === state.layout));
  }
}

function saveSearchLayout(layout) {
  const revision = ++searchLayoutRevision;
  state.layout = layout;
  applyLayout();
  try { localStorage.setItem(searchLayoutKey, layout); } catch {}
  searchLayoutWrites = searchLayoutWrites
    .then(() => api('search/layout', { layout }))
    .catch(error => {
      if (revision === searchLayoutRevision) toast(`搜索视图未保存：${error.message}`, true);
    });
}

async function restoreSearchLayout() {
  const revision = searchLayoutRevision;
  try {
    const { layout } = await api('search/layout');
    if (revision !== searchLayoutRevision) return;
    if (searchLayouts.includes(layout)) {
      state.layout = layout;
      applyLayout();
    } else if (legacySearchLayout) {
      saveSearchLayout(legacySearchLayout);
    }
  } catch {}
}

for (const button of searchLayoutButtons) button.onclick = () => saveSearchLayout(button.dataset.layout);
void restoreSearchLayout();

function renderBooks() {
  const grid = $('#book-grid');
  const tab = activeSearchTab();
  // Cached images should not retain the detached book cards after a redraw.
  for (const image of grid.querySelectorAll('.book-cover-image')) image.remove();
  const showSkeleton = Boolean(tab?.searching) && state.books.length === 0;
  grid.classList.toggle('is-loading', showSkeleton);
  grid.setAttribute('aria-busy', tab?.searching ? 'true' : 'false');
  if (showSkeleton) {
    const count = state.layout === 'list' ? 5 : 8;
    grid.innerHTML = Array.from({ length: count }, () => '<div class="book-skeleton" aria-hidden="true"><span class="skeleton-cover"></span><span class="skeleton-line skeleton-title"></span><span class="skeleton-line skeleton-sub"></span><span class="skeleton-line skeleton-meta"></span></div>').join('');
    applyLayout(); renderComparison(); selection(); shellUpdatePipeline();
    return;
  }
  grid.innerHTML = state.books.map((book, index) => {
    const { id, author, language, year, edition, size, format } = book;
    const title = escapeHtml(book.title);
    const authorLabel = escapeHtml(author || '作者未知');
    const selected = state.selected.has(id);
    const metadata = [year, languages[language] || language, edition, size].filter(Boolean).map(escapeHtml).join(' · ') || '元数据待核对';
    const compare = state.editionGroups.get(titleAuthorKey(book))?.length > 1
      ? `<button class="text-button" type="button" data-edition-group="${index}" aria-controls="edition-comparison" aria-expanded="${state.comparedEdition === index}">比较版本</button>`
      : '';
    return `<article role="listitem" data-result-index="${index}" class="book-card tone-${index % 4}${selected ? ' selected' : ''}">
      <div class="cover">
        ${moreButton('《' + title + '》的更多操作')}
        <input type="checkbox" class="cover-check" data-book-index="${index}" aria-label="选择 ${title}" ${selected ? 'checked' : ''}>
        <div class="cover-book" aria-hidden="true"><strong>${title}</strong><small>暂无封面</small></div>
        <button class="book-cover-link" type="button" data-search-book-index="${index}" aria-label="查看《${title}》详情" title="${title}"></button>
      </div>
      <div class="book-content">
        <h3 title="${title}"><button class="search-book-title-link" type="button" data-search-book-index="${index}">${title}</button></h3>
        <div class="book-author" title="${authorLabel}">${authorSearchButton(author)}</div>
        <div class="book-meta" title="${metadata}">${metadata}</div>
        <div class="book-bottom">
          <div class="book-badges"><span class="format-tag" data-format="${escapeHtml(format)}">${escapeHtml(format || '未知格式')}</span>${localEditionBadge(book)}</div>
          ${compare}
          <button class="text-button" type="button" data-download-index="${index}">${icon('download')}下载</button>
        </div>
      </div>
    </article>`;
  }).join('');
  grid.querySelectorAll('.book-card').forEach((card, index) => card.style.setProperty('--i', String(index)));
  applyLayout();
  renderSearchCovers(grid);
  renderComparison(); selection();
  shellUpdatePipeline();
}
function renderComparison(moveFocus = false) {
  const { comparedEdition, editionGroups } = activeSearchTab();
  const book = state.books[comparedEdition];
  const group = book && editionGroups.get(titleAuthorKey(book));
  $('#edition-comparison').hidden = !group;
  $$('[data-edition-group]').forEach(button => button.setAttribute('aria-expanded', String(Number(button.dataset.editionGroup) === comparedEdition)));
  if (!group) return;
  $('#edition-comparison-title').textContent = book.title + ' · 版本比较';
  $('#edition-comparison-author').innerHTML = authorSearchButton(book.author);
  $('#edition-comparison-rows').innerHTML = group.map(index => {
    const version = state.books[index];
    return `<label class="edition-option"><input type="checkbox" data-edition-index="${index}" ${state.selected.has(version.id) ? 'checked' : ''}><span>${escapeHtml(editionMetadata(version))}</span>${localEditionBadge(version)}</label>`;
  }).join('');
  if (moveFocus) $('#edition-comparison-rows input')?.focus();
}
function selectEdition(index, checked) {
  const book = state.books[index];
  if (!book) return;
  if (checked) state.selected.set(book.id, book); else state.selected.delete(book.id);
  const cardCheckbox = $(`#book-grid [data-book-index="${index}"]`);
  cardCheckbox.checked = checked;
  cardCheckbox.closest('.book-card').classList.toggle('selected', checked);
  selection();
}
$('#book-grid').addEventListener('change', event => {
  if (event.target.dataset.bookIndex !== undefined) selectEdition(Number(event.target.dataset.bookIndex), event.target.checked);
});
$('#edition-comparison-rows').addEventListener('change', event => {
  if (event.target.dataset.editionIndex !== undefined) selectEdition(Number(event.target.dataset.editionIndex), event.target.checked);
});
$('#close-edition-comparison').onclick = () => {
  const previous = state.comparedEdition;
  activeSearchTab().comparedEdition = null;
  renderComparison();
  $(`[data-edition-group="${previous}"]`)?.focus();
};
$('#book-grid').addEventListener('click', event => {
  const details = event.target.closest('[data-search-book-index]');
  if (details) {
    showSearchBookDetails(state.books[Number(details.dataset.searchBookIndex)]);
    return;
  }
  const compare = event.target.closest('[data-edition-group]');
  if (compare) {
    activeSearchTab().comparedEdition = Number(compare.dataset.editionGroup);
    renderComparison(true);
    return;
  }
  const button = event.target.closest('[data-download-index]');
  if (button) task(button, async () => {
    await addBooks([state.books[Number(button.dataset.downloadIndex)]]);
    await refresh();
  });
});
bindBookMenus($('#book-grid'), '[data-result-index]', card => {
  const download = card.querySelector('[data-download-index]');
  const compare = card.querySelector('[data-edition-group]');
  return [
    { label: '下载', icon: 'download', disabled: download.disabled, run: () => download.click() },
    { label: '查看详情', icon: 'bookopen', run: () => card.querySelector('.book-cover-link').click() },
    ...(compare ? [{ label: '比较版本', icon: 'layers', run: () => compare.click() }] : []),
  ];
});

const searchBookDialog = $('#search-book-dialog');
let searchBookDetail;

function closeSearchBookDetails() {
  searchBookDetail?.request?.abort();
  searchBookDetail = undefined;
  if (searchBookDialog.open) searchBookDialog.close();
}

function showSearchBookDetails(book) {
  if (!book || searchBookDialog.open) return;
  closeSearchBookDetails();
  const tab = activeSearchTab();
  searchBookDetail = { book, tab, revision: tab.revision };
  const cover = coverUrl(book.cover);
  const format = escapeHtml(book.format || '未知格式');
  const metadata = [languages[book.language] || book.language, book.year, book.size].filter(Boolean).map(escapeHtml).join(' · ');
  $('#search-book-details').innerHTML = `<div class="library-book-summary">
    <div class="library-cover-art"><span class="library-cover-placeholder">暂无封面</span>
      ${cover ? `<img class="library-cover-image" src="${escapeHtml(cover)}" alt="" referrerpolicy="no-referrer">` : ''}
    </div>
    <div class="library-book">
      <h2 id="search-book-title">${escapeHtml(book.title)}</h2>
      <p id="search-book-author">${authorSearchButton(book.author)}</p>
      ${metadata ? `<p>${metadata}</p>` : ''}
      <p id="search-book-publisher" hidden></p><p id="search-book-isbn" hidden></p>
      <span class="format-tag" data-format="${format}">${format}</span>${localEditionBadge(book)}
    </div>
  </div>`;
  const image = $('#search-book-details img');
  if (image) {
    const loaded = () => image.classList.add('loaded');
    image.addEventListener('load', loaded, { once: true });
    if (image.complete && image.naturalWidth) loaded();
  }
  const source = $('#search-book-source');
  const url = coverUrl(book.url);
  source.hidden = !url;
  if (url) source.href = url; else source.removeAttribute('href');
  $('#search-book-description').hidden = true;
  notice('#search-book-download-status', '');
  searchBookDialog.showModal();
  publishRailDetail(book, { activate: railIsWide() });
  void loadSearchBookDetails();
}

function isCurrentSearchBookDetail(detail) {
  return searchBookDialog.open && searchBookDetail === detail && activeSearchTab() === detail.tab && detail.tab.revision === detail.revision;
}

async function loadSearchBookDetails() {
  const detail = searchBookDetail;
  if (!detail || detail.request) return;
  const request = new AbortController();
  detail.request = request;
  $('#search-book-retry').hidden = true;
  notice('#search-book-request-status', '正在读取书籍资料…');
  try {
    const { details } = await api('search/book-details', { url: detail.book.url }, AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]));
    if (!isCurrentSearchBookDetail(detail)) return;
    if (details.authors?.length && (details.authors.length > 1 || details.authors[0] !== detail.book.author)) {
      const author = $('#search-book-author');
      const focused = author.contains(document.activeElement);
      author.innerHTML = details.authors.map(authorSearchButton).join('、');
      if (focused) author.querySelector('button')?.focus({ preventScroll: true });
    }
    const publisher = $('#search-book-publisher');
    const isbn = $('#search-book-isbn');
    publisher.textContent = details.publisher ? `出版社 ${details.publisher}` : '';
    isbn.textContent = details.isbn ? `ISBN ${details.isbn}` : '';
    publisher.hidden = !details.publisher;
    isbn.hidden = !details.isbn;
    $('#search-book-description p').textContent = details.description || '';
    $('#search-book-description').hidden = !details.description;
    updateRailDetailExtra(detail.book, details);
    notice('#search-book-request-status', '');
  } catch {
    if (!isCurrentSearchBookDetail(detail)) return;
    notice('#search-book-request-status', '暂时无法读取补充资料。', true);
    $('#search-book-retry').hidden = false;
  } finally {
    detail.request = undefined;
  }
}

searchBookDialog.addEventListener('close', () => {
  if (!searchBookDialog.open) closeSearchBookDetails();
});
$('#search-book-retry').onclick = loadSearchBookDetails;
$('#search-book-download').onclick = event => {
  const detail = searchBookDetail;
  if (!detail) return;
  void task(event.currentTarget, async () => {
    try {
      await addBooks([detail.book], result => {
        if (isCurrentSearchBookDetail(detail)) notice('#search-book-download-status', workflowResultText('search-ready', result));
      });
      await refresh();
    } catch (error) {
      if (!isCurrentSearchBookDetail(detail)) throw error;
      notice('#search-book-download-status', error.message, true);
    }
  });
};
$('#view-search').addEventListener('click', event => {
  const author = event.target.closest('[data-author-query]');
  if (!author) return;
  closeSearchBookDetails();
  openSearchTab(author.dataset.authorQuery);
});

$('#select-all').onchange = event => {
  const checked = event.target.checked;
  state.books.forEach(book => {
    if (checked) state.selected.set(book.id, book); else state.selected.delete(book.id);
  });
  $$('#book-grid [data-book-index]').forEach(input => {
    input.checked = checked;
    input.closest('.book-card').classList.toggle('selected', checked);
  });
  selection();
};
const searchTabList = $('#search-tabs');
const searchTabPanel = $('#search-tab-panel');
const searchQuery = $('#query');

function saveSearchTabView() {
  const tab = activeSearchTab();
  tab.draft = { query: searchQuery.value, filters: filters('#search-filters') };
  tab.filtersOpen = !searchFilters.hidden;
  tab.scrollY = window.scrollY;
}

function filterSelectLabel(name, value) {
  const select = searchFilters.querySelector(`select[name="${name}"]`);
  return [...(select?.options || [])].find(option => option.value === value)?.textContent?.trim() || '';
}
function searchRequestLabel(request) {
  const query = String(request?.query || '').trim();
  if (query) return query;
  const category = request?.filters?.category;
  if (category) return filterSelectLabel('category', category).replace(/（全部）\s*$/, '') || '分类浏览';
  return '';
}

function renderSearchTabs(focus = false) {
  const active = activeSearchTab();
  searchTabList.innerHTML = searchTabs.map(tab => {
    const selected = tab === active;
    const title = escapeHtml(searchRequestLabel(tab.lastAttempt?.request || tab.draft) || '新搜索');
    return `<div class="search-tab-item" role="presentation">
      <button type="button" class="search-tab" id="search-tab-${tab.id}" role="tab" aria-selected="${selected}" aria-controls="search-tab-panel" aria-keyshortcuts="Delete" tabindex="${selected ? 0 : -1}" data-search-tab="${tab.id}" title="${title}">${title}</button>
      <button type="button" class="search-tab-close" data-close-search-tab="${tab.id}" tabindex="0" aria-label="关闭搜索页签：${title}" aria-keyshortcuts="Delete" title="关闭页签（Delete）">×</button>
    </div>`;
  }).join('');
  const button = $(`#search-tab-${active.id}`);
  searchTabPanel.setAttribute('aria-labelledby', button.id);
  if (focus) button.focus({ preventScroll: true });
  const bounds = searchTabList.getBoundingClientRect();
  const item = button.parentElement.getBoundingClientRect();
  if (item.left < bounds.left) searchTabList.scrollLeft += item.left - bounds.left;
  else if (item.right > bounds.right) searchTabList.scrollLeft += item.right - bounds.right;
}

function renderSearchStatus(tab) {
  const { search: request, searching, books, selected, page, hasNext, error, warning, ready } = tab;
  $('#results-toolbar').hidden = !request;
  $('#results-toolbar .result-actions').hidden = !books.length && !selected.size;
  const requestLabel = searchRequestLabel(request);
  $('#results-title').textContent = request ? (requestLabel ? `“${requestLabel}” 的搜索结果` : '搜索结果') : '搜索结果';
  $('#results-meta').textContent = request ? `本页 ${books.length} 个版本` : '';
  $('#search-empty').hidden = !request || searching || !!error || !!books.length;
  if (!$('#search-empty').hidden) {
    const activeFilterCount = [...searchFilters.querySelectorAll('[name]')].filter(el => el.value).length;
    const clearEmpty = $('#search-empty-clear');
    if (clearEmpty) clearEmpty.hidden = activeFilterCount === 0;
    const emptyCopy = $('#search-empty-copy');
    if (emptyCopy) emptyCopy.textContent = activeFilterCount
      ? `当前还有 ${activeFilterCount} 个筛选条件生效；可以清除筛选，或换个关键词再试。`
      : '试试缩短关键词，或调整搜索页签中的其他关键词。';
  }
  $('#pagination').hidden = !request || (!books.length && page === 1 && !hasNext);
  $('#page-number').textContent = request ? `第 ${page} 页` : '';
  $('#search-submit').disabled = searching;
  $('#search-submit').textContent = searching ? '正在搜索…' : '搜索';
  if (searching) $('#search-submit').setAttribute('aria-busy', 'true');
  else $('#search-submit').removeAttribute('aria-busy');
  const stopSearch = $('#stop-search');
  if (stopSearch) { stopSearch.hidden = !searching; stopSearch.disabled = false; }
  const resultGrid = $('#book-grid');
  if (resultGrid) resultGrid.setAttribute('aria-busy', searching ? 'true' : 'false');
  $('#prev-page').disabled = searching || page <= 1;
  $('#next-page').disabled = searching || !hasNext;
  $('#search-recovery').hidden = searching || !(error || warning);
  $('#search-open-login').hidden = !tab.needsUser;
  const progress = state.app?.demo ? '正在查找示例书籍…' : '正在查找书籍…';
  notice('#search-message', searching ? progress : error || warning, !!error);
  if (ready) showWorkflowResult('search-ready', ready);
  else $('#search-ready').hidden = true;
}

function renderSearchTab(tab) {
  searchQuery.value = tab.draft.query;
  for (const field of searchFilters.querySelectorAll('[name]')) field.value = tab.draft.filters[field.name] ?? '';
  searchFilters.hidden = !tab.filtersOpen;
  filterToggle.setAttribute('aria-expanded', String(tab.filtersOpen));
  summarizeFilters();
  renderBooks();
  renderSearchStatus(tab);
  if (tab.books.length) void checkKnownEditions(tab.books);
}

function activateSearchTab(tab, focus = false) {
  if (tab !== activeSearchTab()) {
    if (!$('#view-search').hidden) saveSearchTabView();
    currentSearchTab = tab;
    renderSearchTab(tab);
    if (!$('#view-search').hidden) window.scrollTo(0, tab.scrollY);
  }
  renderSearchTabs(focus);
}

function openSearchTab(query = '') {
  view('search');
  const keyword = String(query).trim();
  const active = activeSearchTab();
  const reuse = keyword && searchTabs.length === 1 && !active.lastAttempt
    && !searchQuery.value.trim() && !Object.values(filters('#search-filters')).some(Boolean);
  const tab = reuse ? active : makeSearchTab();
  if (!reuse) searchTabs.push(tab);
  activateSearchTab(tab);
  searchQuery.value = keyword;
  searchQuery.focus({ preventScroll: true });
  if (keyword) void search(1, true);
  return tab;
}

function cancelSearch(tab) {
  tab.revision++;
  tab.requestController?.abort();
  tab.requestController = null;
  tab.searching = false;
}

function closeSearchTab(tab) {
  const index = searchTabs.indexOf(tab);
  searchTabs.splice(index, 1);
  cancelSearch(tab);
  if (!searchTabs.length) searchTabs.push(makeSearchTab());
  const next = tab === activeSearchTab() ? searchTabs[index] || searchTabs.at(-1) : activeSearchTab();
  activateSearchTab(next, true);
}

searchTabList.onclick = event => {
  const close = event.target.closest('[data-close-search-tab]');
  if (close) {
    closeSearchTab(searchTabs.find(tab => tab.id === close.dataset.closeSearchTab));
    return;
  }
  const button = event.target.closest('[data-search-tab]');
  if (button) activateSearchTab(searchTabs.find(tab => tab.id === button.dataset.searchTab), true);
};
searchTabList.onkeydown = event => {
  const tab = searchTabs.find(item => item.id === event.target.dataset.searchTab);
  if (!tab) return;
  if (event.key === 'Delete') {
    event.preventDefault();
    closeSearchTab(tab);
    return;
  }
  const index = searchTabs.indexOf(tab);
  const destination = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: searchTabs.length - 1 }[event.key];
  if (destination === undefined) return;
  event.preventDefault();
  activateSearchTab(searchTabs[(destination + searchTabs.length) % searchTabs.length], true);
};
$('#new-search-tab').onclick = () => openSearchTab();
renderSearchTabs();

function resetSearchResults(tab) {
  cancelSearch(tab);
  tab.search = null;
  tab.books = [];
  tab.selected.clear();
  tab.page = 1;
  tab.hasNext = false;
  tab.pageUrls.clear();
  tab.comparedEdition = null;
  tab.editionGroups.clear();
  tab.lastAttempt = null;
  tab.warning = '';
  tab.error = '';
  tab.needsUser = false;
  tab.ready = null;
  tab.addingSelection = false;
}

function resetAllSearchResults() {
  searchCoverCache.clear();
  for (const tab of searchTabs) {
    resetSearchResults(tab);
    tab.scrollY = 0;
  }
  closeSearchBookDetails();
  const tab = activeSearchTab();
  renderSearchTabs();
  renderBooks();
  renderSearchStatus(tab);
}

async function search(page = 1, fresh = false, previousRequest) {
  const tab = activeSearchTab();
  if (tab.searching) return;
  if (serviceConnected === false) {
    notice('#search-message', '本地服务未连接，请先点击页面顶部的「重新连接」', true);
    return;
  }
  const request = previousRequest || (fresh ? { query: searchQuery.value.trim(), filters: filters('#search-filters') } : tab.search);
  if (!request?.query && !request?.filters?.category) return;
  if (fresh) resetSearchResults(tab);
  const pageUrl = tab.pageUrls.get(page);
  const revision = tab.revision;
  const controller = new AbortController();
  tab.requestController = controller;
  tab.searching = true;
  tab.lastAttempt = { request, page, fresh };
  tab.comparedEdition = null;
  tab.error = '';
  tab.needsUser = false;
  if (fresh) {
    renderSearchTabs();
    renderBooks();
  } else renderComparison();
  renderSearchStatus(tab);
  let booksUpdated = false;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    const result = await api('search', { ...request, page, pageUrl }, signal);
    if (tab.revision !== revision) return;
    tab.search = request;
    tab.books = result.books;
    tab.page = result.page;
    tab.hasNext = result.hasNext;
    if (result.previousPageUrl && tab.page > 1) tab.pageUrls.set(tab.page - 1, result.previousPageUrl);
    if (result.nextPageUrl) tab.pageUrls.set(tab.page + 1, result.nextPageUrl);
    else tab.pageUrls.delete(tab.page + 1);
    tab.warning = result.warning || '';
    tab.editionGroups.clear();
    tab.books.forEach((book, index) => {
      const key = titleAuthorKey(book);
      if (!key) return;
      if (!tab.editionGroups.has(key)) tab.editionGroups.set(key, []);
      tab.editionGroups.get(key).push(index);
    });
    booksUpdated = true;
  } catch (error) {
    if (tab.revision === revision) {
      tab.error = error.message;
      tab.needsUser = error.needsUser === true;
    }
  } finally {
    if (tab.revision === revision) {
      tab.searching = false;
      tab.requestController = null;
      if (tab === activeSearchTab()) {
        if (booksUpdated) {
          renderBooks();
          void checkKnownEditions(tab.books);
        } else if ($('#book-grid').classList.contains('is-loading')) {
          renderBooks();
        }
        renderSearchStatus(tab);
      }
    }
  }
}
function setSearchQueryError(message) {
  const input = searchQuery;
  const error = $('#search-query-error');
  if (!input || !error) return;
  if (message) {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'search-query-error');
  } else {
    error.textContent = '';
    error.hidden = true;
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}
searchQuery?.addEventListener('input', () => {
  if (searchQuery.getAttribute('aria-invalid') === 'true') setSearchQueryError('');
});
$('#search-form').onsubmit = event => {
  event.preventDefault();
  const selectedFilters = filters('#search-filters');
  if (!searchQuery.value.trim() && !selectedFilters.category) {
    setSearchQueryError('请输入书名、作者或 ISBN，或选择一个书籍分类');
    searchQuery.focus();
    return;
  }
  setSearchQueryError('');
  void search(1, true);
};
$('#retry-search').onclick = () => {
  const tab = activeSearchTab();
  const attempt = tab.lastAttempt;
  if (attempt) void search(attempt.page, attempt.fresh && !tab.search, attempt.request);
};
$('#search-empty-clear')?.addEventListener('click', () => {
  for (const field of searchFilters.querySelectorAll('[name]')) field.value = '';
  summarizeFilters();
  if (searchQuery.value.trim()) void search(1, true);
  else searchQuery.focus();
});
$('#search-empty-edit')?.addEventListener('click', () => {
  searchQuery.focus();
  searchQuery.select?.();
});
$('#stop-search').onclick = () => {
  const tab = activeSearchTab();
  if (!tab.searching) return;
  cancelSearch(tab);
  if (!tab.books.length) {
    tab.search = null; tab.error = ''; tab.warning = ''; tab.lastAttempt = null; tab.needsUser = false;
  }
  if (tab === activeSearchTab()) { renderBooks(); renderSearchStatus(tab); }
  toast('已停止搜索');
  searchQuery.focus({ preventScroll: true });
};
$('#search-open-login').onclick = () => void openLoginBrowser();
$('#prev-page').onclick = () => search(activeSearchTab().page - 1);
$('#next-page').onclick = () => search(activeSearchTab().page + 1);

async function addBooks(books, onResult) {
  const tab = activeSearchTab();
  const revision = tab.revision;
  const result = await api('queue/add', { books });
  onResult?.(result);
  if (tab.revision !== revision) return false;
  tab.ready = result;
  if (tab === activeSearchTab()) showWorkflowResult('search-ready', result);
  return true;
}

$('#download-selected').onclick = async () => {
  const tab = activeSearchTab();
  const submitted = [...tab.selected.values()];
  if (tab.addingSelection || !submitted.length) return;
  if (serviceConnected === false) { toast('本地服务未连接，请先点击页面顶部的「重新连接」', true); return; }
  const revision = tab.revision;
  tab.addingSelection = true;
  selection();
  try {
    if (await addBooks(submitted)) {
      for (const book of submitted) if (tab.selected.get(book.id) === book) tab.selected.delete(book.id);
      if (tab === activeSearchTab()) {
        renderBooks();
        renderSearchStatus(tab);
      }
    }
    await refresh();
  } catch (error) {
    if (tab === activeSearchTab() && tab.revision === revision) toast(error.message, true);
  } finally {
    if (tab.revision === revision) {
      tab.addingSelection = false;
      if (tab === activeSearchTab()) selection();
    }
  }
};
const sidebarStatus = $('#sidebar-status');
const sidebarStatusText = $('#sidebar-status-text');
const loginButtons = [$('#login'), $('#settings-login')];
const [loginButton] = loginButtons;
const checkSessionButtons = [$('#settings-recheck')];
const settingsAccountStatus = $('#settings-account-status');
const sessionLabels = {
  checking: { label: '正在检查账号', tone: 'neutral', detail: '正在检查已保存的登录会话。' },
  saved: { label: '上次已登录', tone: 'neutral', detail: '浏览器已关闭。点「检查登录状态」重新核验。' },
  unreachable: { label: '连接检查失败', tone: 'attention', detail: '未能打开登录页面，请检查网络和浏览器后重试。' },
  'logged-in': { label: '已登录', tone: 'ok', detail: '本地服务已连接，账号已确认登录。' },
  'login-required': { label: '请登录账号', tone: 'login', detail: '点击登录按钮，按提示完成登录。', action: 'login' },
  verification: { label: '请完成验证', tone: 'attention', detail: '点击登录按钮，按网站提示完成验证。', action: 'login' },
  denied: { label: '站点访问异常', tone: 'attention', detail: '站点拒绝了当前会话，请在专用浏览器中查看提示。' },
  'not-open': { label: '待检查账号', tone: 'neutral', detail: '请先点击登录按钮并完成登录。' },
  busy: { label: '待检查账号', tone: 'neutral', detail: '专用浏览器正在处理任务，稍后会重新检查。' },
  unconfirmed: { label: '待检查账号', tone: 'neutral', detail: '登录后返回应用，可在账号设置中检查登录状态。' },
  'site-unverified': { label: '站点待核验', tone: 'attention', detail: '请在账号与站点核对当前地址。' },
  demo: { label: '演示模式', tone: 'neutral', detail: '演示模式可直接体验界面。' },
  disconnected: { label: '服务连接异常', tone: 'error', detail: '无法连接本地服务，请重新打开应用。' },
};
let serviceConnected;
let sessionStatus = 'unconfirmed';
let sessionRevision = 0;
let lastSessionCheck = 0;
let sessionCheck;

function renderSidebarStatus() {
  const siteUnverified = Boolean(state.app?.siteTrust) && state.app.siteTrust.usable === false;
  const key = serviceConnected === false ? 'disconnected' : state.app?.demo ? 'demo' : siteUnverified ? 'site-unverified' : sessionStatus;
  const { label, tone, detail, action } = sessionLabels[key];
  if (sidebarStatusText.textContent !== label) sidebarStatusText.textContent = label;
  sidebarStatus.dataset.tone = tone;
  sidebarStatus.title = detail;
  if (action) sidebarStatus.dataset.action = action;
  else delete sidebarStatus.dataset.action;
  const needsLogin = action === 'login' || key === 'not-open' || key === 'unconfirmed' || key === 'unreachable';
  loginButton.hidden = !needsLogin;
  if (!pendingButtons.has(loginButton)) loginButton.textContent = key === 'verification' ? '前往验证' : '登录账号';
  sidebarStatus.title = detail + ' 查看账号与站点';
  const accountLabel = key === 'logged-in' ? '已登录' : label;
  const accountText = `账号状态 · ${accountLabel}`;
  if (settingsAccountStatus.textContent !== accountText) settingsAccountStatus.textContent = accountText;
  settingsAccountStatus.dataset.tone = tone;
  setDisabled('#settings-login', key === 'site-unverified' || pendingButtons.has(loginButton));
  shellRenderAccount();
  updateSettingsHubMeta();
}

function invalidateSessionStatus() {
  sessionRevision++;
  lastSessionCheck = 0;
  sessionStatus = 'unconfirmed';
  renderSidebarStatus();
}

function previouslyLoggedIn(status) {
  return status === 'logged-in' || status === 'saved';
}

function checkAccount({ force = false, manual = false } = {}) {
  if (!serviceConnected || !state.app || state.app.demo || pendingButtons.has(loginButton)) return;
  if (!manual && !state.app.browserSession?.open) return;
  if (sessionCheck?.revision === sessionRevision) return sessionCheck.promise;
  if (!force && Date.now() - lastSessionCheck < 15_000) return;
  lastSessionCheck = Date.now();
  const revision = sessionRevision;
  const previous = sessionStatus;
  if (manual) {
    sessionStatus = 'checking';
    renderSidebarStatus();
  }
  const promise = api('browser/session', undefined, AbortSignal.timeout(5000))
    .then(result => manual && result.status === 'not-open' && revision === sessionRevision
      ? api('browser/session', {}, AbortSignal.timeout(30000)) : result)
    .then(({ status }) => {
      if (revision !== sessionRevision) return;
      const account = Object.hasOwn(sessionLabels, status) && status !== 'demo' && status !== 'disconnected' ? status : 'unconfirmed';
      // An in-flight browser task is inconclusive. Preserve the last verified result.
      const justClosed = account === 'not-open' && previouslyLoggedIn(previous) &&
        state.app.siteTrust?.usable === true;
      sessionStatus = account === 'busy' ? previous : justClosed ? 'saved' : account;
      renderSidebarStatus();
      return sessionLabels[justClosed ? 'saved' : account];
    })
    .catch(() => {
      if (revision !== sessionRevision) return;
      sessionStatus = 'unconfirmed';
      renderSidebarStatus();
      return sessionLabels.unconfirmed;
    })
    .finally(() => { if (sessionCheck?.promise === promise) sessionCheck = null; });
  sessionCheck = { revision, promise };
  return promise;
}

for (const button of checkSessionButtons) {
  button.onclick = () => task(button, async () => {
    if (!serviceConnected) await refresh();
    const result = await checkAccount({ force: true, manual: true });
    if (result) toast(result.detail, result.tone === 'attention' || result.tone === 'login');
  });
}

function syncLoginButtonLabels() {
  const inline = typeof desktop?.openSiteLogin === 'function';
  const account = state.app?.account;
  const auto = Boolean(account?.email && account?.hasPassword);
  const settingsLogin = $('#settings-login');
  if (settingsLogin) settingsLogin.textContent = inline ? '应用内登录 z站' : auto ? '自动登录 z站' : '打开登录浏览器 ↗';
  const accountLogin = $('#account-login');
  if (accountLogin) accountLogin.textContent = inline ? '应用内登录 z站' : auto ? '自动登录 z站' : '登录 z站';
  if (!pendingButtons.has(loginButton) && state.app) {
    loginButton.textContent = state.app.siteTrust?.status === 'verification' ? '前往验证' : '登录账号';
  }
}

async function openLoginBrowser() {
  if (pendingButtons.has(loginButton)) return;
  if (typeof desktop?.openSiteLogin === 'function') {
    let opened = false;
    await task(loginButton, async () => {
      for (const button of loginButtons) button.disabled = true;
      try {
        const result = await desktop.openSiteLogin();
        if (result?.message) toast(result.message);
        opened = true;
        await refresh();
      } finally {
        for (const button of loginButtons) button.disabled = false;
        renderSidebarStatus();
      }
    });
    if (opened) void checkAccount({ force: true, manual: true });
    return;
  }
  const account = state.app?.account;
  if (account?.email && account?.hasPassword) {
    await task(loginButton, async () => {
      invalidateSessionStatus();
      for (const button of loginButtons) {
        button.textContent = '正在登录…';
        button.disabled = true;
      }
      try {
        const result = await api('account/login', {});
        toast(result.message || '已登录 z站');
        await refresh();
        recommendState.loaded = false;
        if (!$('#view-recommend').hidden) ensureRecommendations(true);
      } finally {
        syncLoginButtonLabels();
        for (const button of loginButtons) {
          button.disabled = button === $('#settings-login') && state.app?.siteTrust && state.app.siteTrust.usable === false;
        }
      }
    });
    await checkAccount({ force: true, manual: true });
    void (async () => {
      try { renderQuotaResult(await api('quota/check', {})); } catch { /* 额度读取失败不打断登录 */ }
    })();
    return;
  }
  await task(loginButton, async () => {
    const previousStatus = sessionStatus;
    invalidateSessionStatus();
    const revision = sessionRevision;
    for (const button of loginButtons) {
      button.textContent = '正在打开…';
      button.disabled = true;
    }
    try {
      const result = await api('login', {});
      toast(result.message);
      await refresh();
    } catch (error) {
      if (revision === sessionRevision && serviceConnected) {
        sessionStatus = previousStatus;
        renderSidebarStatus();
      }
      throw error;
    } finally {
      syncLoginButtonLabels();
      for (const button of loginButtons) {
        button.disabled = button === $('#settings-login') && state.app?.siteTrust && state.app.siteTrust.usable === false;
      }
    }
  });
  void checkAccount();
}

for (const button of loginButtons) button.onclick = () => void openLoginBrowser();

/* ===== 为您推荐（z站账号个性化推荐，左侧边栏入口） ===== */
const recommendState = { loaded: false, loading: false, books: [], exploreUrl: '', message: '', error: '', detail: null };
const recommendGrid = $('#recommend-grid');
const recommendDialog = $('#recommend-book-dialog');

function ensureRecommendations(force = false) {
  if (recommendState.loading) return;
  if (recommendState.loaded && !force) return;
  void loadRecommendations(force);
}

function renderRecommendCovers() {
  for (const [index, book] of recommendState.books.entries()) {
    const src = coverUrl(book.cover);
    const card = recommendGrid?.children[index];
    const link = card?.querySelector('.book-cover-link');
    if (!src || !link) continue;
    const image = document.createElement('img');
    image.className = 'book-cover-image';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.alt = `${book.title} 的封面`;
    image.loading = index < 8 ? 'eager' : 'lazy';
    image.addEventListener('load', () => image.parentElement?.classList.add('has-image'), { once: true });
    image.addEventListener('error', () => image.remove(), { once: true });
    link.before(image);
    image.src = src;
  }
}

function renderRecommendStatus() {
  const { loading, books, message, error, exploreUrl } = recommendState;
  const link = $('#recommend-explore');
  const site = state.app?.settings?.site || '';
  const target = exploreUrl || (site ? `${site}/users/zrecommended` : '');
  if (link) {
    link.hidden = !target;
    if (target) link.href = target; else link.removeAttribute('href');
  }
  const status = $('#recommend-status');
  if (status) {
    const text = loading ? (state.app?.demo ? '演示模式暂不提供真实推荐。' : '正在读取 z站 为你生成的推荐…') : error || message || '';
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('danger', Boolean(error));
  }
  const empty = $('#recommend-empty');
  const showEmpty = !loading && !error && recommendState.loaded && !books.length;
  if (empty) {
    empty.hidden = !showEmpty;
    const copy = $('#recommend-empty-copy');
    if (copy) copy.textContent = message || (state.app?.demo ? '演示模式暂不提供真实推荐。' : '登录 z站账号后，这里会显示根据你的阅读偏好生成的推荐。');
    const login = $('#recommend-empty-login');
    if (login) login.hidden = Boolean(state.app?.demo);
  }
  const meta = $('#recommend-meta');
  if (meta) meta.textContent = loading ? '正在根据你的账号与阅读偏好生成…' : (books.length ? `共 ${books.length} 本 · 依据你的 z站账号与阅读偏好生成` : '依据你的 z站账号与阅读偏好生成');
  const refresh = $('#recommend-refresh');
  if (refresh) {
    refresh.disabled = loading;
    if (loading) refresh.setAttribute('aria-busy', 'true'); else refresh.removeAttribute('aria-busy');
  }
}

function renderRecommendations() {
  if (!recommendGrid) return;
  recommendGrid.innerHTML = recommendState.books.map((book, index) => {
    const title = escapeHtml(book.title);
    const author = escapeHtml(book.author || '作者未知');
    const cover = coverUrl(book.cover);
    const meta = [book.year, book.format].filter(Boolean).map(escapeHtml).join(' · ') || '来自 Z-Recommend';
    return `<article role="listitem" data-recommend-index="${index}" class="book-card tone-${index % 4}">
      <div class="cover">
        <div class="cover-book" aria-hidden="true"><strong>${title}</strong><small>${cover ? '' : '暂无封面'}</small></div>
        <button class="book-cover-link" type="button" data-recommend-open="${index}" aria-label="查看《${title}》详情" title="${title}"></button>
      </div>
      <div class="book-content">
        <h3 title="${title}"><button class="search-book-title-link" type="button" data-recommend-open="${index}">${title}</button></h3>
        <div class="book-author" title="${author}">${author}</div>
        <div class="book-meta" title="${meta}">${meta}</div>
        <div class="book-bottom">
          <div class="book-badges"><span class="format-tag" data-format="${escapeHtml(book.format || '')}">${escapeHtml(book.format || '为你推荐')}</span></div>
          <button class="text-button" type="button" data-recommend-download="${index}">${icon('download')}下载</button>
        </div>
      </div>
    </article>`;
  }).join('');
  recommendGrid.querySelectorAll('.book-card').forEach((card, index) => card.style.setProperty('--i', String(index)));
  renderRecommendCovers();
  renderRecommendStatus();
}

async function loadRecommendations(force = false) {
  if (recommendState.loading) return;
  recommendState.loading = true;
  recommendState.error = '';
  renderRecommendStatus();
  try {
    const result = await api('recommendations', { refresh: force });
    recommendState.books = Array.isArray(result.books) ? result.books : [];
    recommendState.exploreUrl = result.exploreUrl || '';
    recommendState.message = result.message || '';
    recommendState.loaded = true;
  } catch (error) {
    recommendState.error = error.message;
    recommendState.books = [];
    recommendState.loaded = true;
  } finally {
    recommendState.loading = false;
    renderRecommendations();
  }
}

function closeRecommendBook() {
  recommendState.detail?.request?.abort();
  recommendState.detail = null;
  if (recommendDialog?.open) recommendDialog.close();
}

async function loadRecommendBookDetails() {
  const detail = recommendState.detail;
  if (!detail) return;
  const request = new AbortController();
  detail.request = request;
  try {
    const { details } = await api('search/book-details', { url: detail.book.url }, AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]));
    if (recommendState.detail !== detail) return;
    const publisher = $('#recommend-book-publisher');
    const isbn = $('#recommend-book-isbn');
    if (publisher) { publisher.textContent = details.publisher ? `出版社 ${details.publisher}` : ''; publisher.hidden = !details.publisher; }
    if (isbn) { isbn.textContent = details.isbn ? `ISBN ${details.isbn}` : ''; isbn.hidden = !details.isbn; }
    $('#recommend-book-description p').textContent = details.description || '';
    $('#recommend-book-description').hidden = !details.description;
    updateRailDetailExtra(detail.book, details);
  } catch { /* 补充资料读取失败不影响推荐展示 */ }
  finally { if (recommendState.detail === detail) detail.request = null; }
}

function showRecommendBook(book) {
  if (!book || !recommendDialog || recommendDialog.open) return;
  closeRecommendBook();
  recommendState.detail = { book, request: null };
  const cover = coverUrl(book.cover);
  const metadata = [book.year, book.format, book.size].filter(Boolean).map(escapeHtml).join(' · ');
  $('#recommend-book-details').innerHTML = `<div class="library-book-summary">
    <div class="library-cover-art"><span class="library-cover-placeholder">暂无封面</span>
      ${cover ? `<img class="library-cover-image" src="${escapeHtml(cover)}" alt="" referrerpolicy="no-referrer">` : ''}
    </div>
    <div class="library-book">
      <h2 id="recommend-book-title">${escapeHtml(book.title)}</h2>
      <p id="recommend-book-author">${escapeHtml(book.author || '作者未知')}</p>
      ${metadata ? `<p>${metadata}</p>` : ''}
      <p id="recommend-book-publisher" hidden></p><p id="recommend-book-isbn" hidden></p>
      <span class="format-tag" data-format="${escapeHtml(book.format || '')}">${escapeHtml(book.format || '推荐')}</span>
    </div>
  </div>`;
  const image = $('#recommend-book-details img');
  if (image) {
    const loaded = () => image.classList.add('loaded');
    image.addEventListener('load', loaded, { once: true });
    if (image.complete && image.naturalWidth) loaded();
  }
  const source = $('#recommend-book-source');
  const url = coverUrl(book.url);
  source.hidden = !url;
  if (url) source.href = url; else source.removeAttribute('href');
  $('#recommend-book-description').hidden = true;
  notice('#recommend-book-status', '');
  recommendDialog.showModal();
  publishRailDetail(book, { activate: railIsWide() });
  void loadRecommendBookDetails();
}

recommendDialog?.addEventListener('close', () => { if (!recommendDialog.open) closeRecommendBook(); });
recommendGrid?.addEventListener('click', event => {
  const open = event.target.closest('[data-recommend-open]');
  if (open) { showRecommendBook(recommendState.books[Number(open.dataset.recommendOpen)]); return; }
  const download = event.target.closest('[data-recommend-download]');
  if (download) void task(download, async () => {
    const book = recommendState.books[Number(download.dataset.recommendDownload)];
    if (!book) return;
    const result = await api('queue/add', { books: [book] });
    toast(workflowResultText('search-ready', result) || '已加入下载队列');
    await refresh();
  });
});
$('#recommend-book-download')?.addEventListener('click', event => {
  const detail = recommendState.detail;
  if (!detail) return;
  void task(event.currentTarget, async () => {
    try {
      const result = await api('queue/add', { books: [detail.book] });
      notice('#recommend-book-status', workflowResultText('search-ready', result) || '已加入下载队列');
      await refresh();
    } catch (error) { notice('#recommend-book-status', error.message, true); }
  });
});
$('#recommend-refresh')?.addEventListener('click', event => task(event.currentTarget, () => loadRecommendations(true)));
$('#recommend-empty-retry')?.addEventListener('click', () => void loadRecommendations(true));
$('#recommend-empty-login')?.addEventListener('click', () => void openLoginBrowser());

/* ===== z站账号（仅本机） ===== */
const accountForm = $('#account-form');
const accountEmailInput = $('#account-email');
const accountPasswordInput = $('#account-password');
const accountBindingStatus = $('#account-binding-status');
const accountQuotaText = $('#account-quota');

function renderQuotaResult(result) {
  if (!accountQuotaText) return;
  const quota = result?.quota;
  accountQuotaText.textContent = quota
    ? `每日额度 · 已用 ${quota.used} / ${quota.limit}${result.available ? '' : ` · ${result.message}`}`
    : `每日额度 · ${result?.message || '未读取到'}`;
  shellSetQuota(result);
}

function renderAccountBinding() {
  if (!accountBindingStatus) return;
  const account = state.app?.account;
  const email = account?.email || '';
  const lines = [account?.bound && email ? `已绑定账号：${maskEmail(email)}` : '尚未绑定账号'];
  const facts = [];
  if (account?.hasPassword) facts.push(account.storage === 'system' ? '密码已由系统加密保存' : '密码已保存到本机');
  if (state.app?.settings?.site) facts.push(`站点：${state.app.settings.site}`);
  if (facts.length) lines.push(facts.join(' · '));
  lines.push('账号与密码只保存在本机。');
  accountBindingStatus.textContent = lines.join('\n');
  if (accountEmailInput && document.activeElement !== accountEmailInput) {
    accountEmailInput.value = email ? maskEmail(email) : '';
    accountEmailInput.dataset.masked = email ? '1' : '0';
  }
  if (accountPasswordInput) accountPasswordInput.placeholder = account?.hasPassword ? '已保存，留空不修改' : '输入密码';
  syncLoginButtonLabels();
  updateSettingsHubMeta();
}

if (accountEmailInput) {
  // 未编辑时只显示打码邮箱；聚焦编辑时恢复完整地址，失焦且未修改时重新打码。
  accountEmailInput.addEventListener('focus', () => {
    const email = state.app?.account?.email || '';
    if (accountEmailInput.dataset.masked === '1' && email) {
      accountEmailInput.value = email;
      accountEmailInput.dataset.masked = '0';
    }
  });
  accountEmailInput.addEventListener('blur', () => {
    const email = state.app?.account?.email || '';
    if (email && accountEmailInput.value.trim() === email) renderAccountBinding();
  });
}

if (accountForm) {
  guardFormDirty(accountForm);
  accountForm.onsubmit = event => {
    event.preventDefault();
    const saved = state.app?.account?.email || '';
    const typed = accountEmailInput.value.trim();
    const email = accountEmailInput.dataset.masked === '1' && saved ? saved : typed;
    if (!email) {
      setFieldError(accountEmailInput, '请填写账号邮箱，例如 name@example.com');
      accountEmailInput.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFieldError(accountEmailInput, '请输入有效的账号邮箱，例如 name@example.com');
      accountEmailInput.focus();
      return;
    }
    setFieldError(accountEmailInput, '');
    setFieldError(accountPasswordInput, '');
    task($('#account-save'), async () => {
      try {
        const result = await api('account', { email, password: accountPasswordInput.value });
        if (state.app) state.app.account = result.account;
        accountPasswordInput.value = '';
        renderAccountBinding();
        markFormSaved(accountForm);
        toast('z站账号已保存（仅本机）');
      } catch (error) {
        if (/邮箱/.test(error.message)) { setFieldError(accountEmailInput, error.message); accountEmailInput.focus(); return; }
        if (/密码/.test(error.message)) { setFieldError(accountPasswordInput, error.message); accountPasswordInput.focus(); return; }
        throw error;
      }
    }, { busyText: '正在保存…' });
  };
  accountEmailInput.addEventListener('input', () => setFieldError(accountEmailInput, ''));
  accountPasswordInput.addEventListener('input', () => setFieldError(accountPasswordInput, ''));
  $('#account-clear').onclick = () => task($('#account-clear'), async () => {
    if (!await confirmAction({
      title: '清除本机保存的账号？',
      message: '将清除本机保存的 z站 账号邮箱与密码；已下载的书籍、书库与当前登录会话不受影响。',
      confirmText: '清除账号',
      tone: 'danger',
    })) return;
    const result = await api('account/clear', {});
    if (state.app) state.app.account = result.account;
    accountPasswordInput.value = '';
    renderAccountBinding();
    refreshFormBaselineIfClean(accountForm);
    toast('已清除本机保存的 z站账号');
  });
  $('#account-quota-check').onclick = () => task($('#account-quota-check'), async () => {
    renderQuotaResult(await api('quota/check', {}));
  }, { busyText: '读取中…' });
  $('#account-login').onclick = () => void openLoginBrowser();
  syncLoginButtonLabels();
}
if (typeof window.desktopLibrary?.onSiteLoginSynced === 'function') {
  window.desktopLibrary.onSiteLoginSynced(() => {
    recommendState.loaded = false;
    if (!$('#view-recommend').hidden) ensureRecommendations(true);
    void refresh().then(() => checkAccount({ force: true, manual: true }));
  });
}
sidebarStatus.onclick = () => {
  if (sidebarStatus.dataset.action === 'login') void openLoginBrowser();
  else {
    view('settings');
    $('[data-settings="site-settings-title"]').click();
    $('#settings-recheck').focus();
  }
};
$('#connection-retry').onclick = () => task($('#connection-retry'), async () => {
  await refresh();
});
$('#check-browser').onclick = () => task($('#check-browser'), async () => { const result = await api('browser/check', {}); toast(result.message); await refresh(); });

const textBooklist = installTextBooklist({
  current: () => state.app?.matching,
  commit(result) {
    if (!state.app) return;
    matchingRevision++;
    state.app.matching = result;
  },
  showQueue: () => view('queue'), refresh, api, task, setDisabled, notice, toast, filters, escapeHtml,
  editionKey, isKnownEdition, checkKnownEditions, editionMetadata, localEditionBadge, statuses,
});

const themedBooklists = installThemedBooklists({
  getApp: () => state.app, api, task, toast, escapeHtml, refresh,
});

function bytes(value) { return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MB` : `${(value / 1024).toFixed(1)} KB`; }
function fileProgress(job) {
  if (job.status !== 'running') return '';
  const p = job.progress;
  const percent = Number.isFinite(p?.percent) ? Math.max(0, Math.min(100, p.percent)) : null;
  const text = p?.transferStarted && !p.receivedBytes ? '文件传输已开始，等待 Chrome 报告完成…' : p ? `${bytes(p.receivedBytes || 0)}${p.totalBytes ? ` / ${bytes(p.totalBytes)}` : ' · 总大小未知'}${percent === null ? '' : ` · ${percent}%`}` : '等待文件传输…';
  return `<div class="file-progress"><progress max="100" ${percent === null ? '' : `value="${percent}"`} aria-label="当前文件下载进度"></progress><span>${escapeHtml(text)}</span></div>`;
}
function overallProgress(summary, title) {
  if (!summary?.total) return '';
  return `<div class="progress-panel"><div class="progress-heading"><strong>${escapeHtml(title)}</strong><span>已处理 ${summary.finished} / ${summary.total} · ${summary.percent}%</span></div><progress max="${summary.total}" value="${summary.finished}" aria-label="${escapeHtml(title)}处理进度"></progress><p>成功 ${summary.completed} · 失败 ${summary.failed} · 等待 ${summary.queued} · 正在下载 ${summary.running}${summary.cancelled ? ` · 已取消 ${summary.cancelled}` : ''}</p></div>`;
}
function websiteControls() {
  const job = state.app?.websiteBooklist;
  $('#website-results').hidden = !job || linkStale;
  const queue = state.app?.queue;
  const batch = queue?.batches?.find(item => item.id === job?.id);
  const pending = (batch?.queued || 0) + (batch?.running || 0);
  setDisabled('#import-website-booklist', !state.app || !!job?.running);
  $('#stop-website-booklist').hidden = !job?.running;
  $('#pause-website-downloads').hidden = !pending || batch?.state !== 'active';
  $('#resume-website-downloads').hidden = batch?.state !== 'paused';
  $('#resume-website-downloads').textContent = queue ? batchResumeLabel(queue) : '继续本书单';
  $('#website-download-gate').hidden = !queue?.paused || !pending;
  $('#website-download-gate span').textContent = queue?.autoPause?.message || '总队列已暂停：登录验证不会自动开始下载。请到下载管理顶部开启总队列。';
  $('#cancel-website-downloads').hidden = !pending || batch?.state === 'cancelled';
  setDisabled('#download-website-all', linkStale || !job?.books.length || job.running || pendingButtons.has($('#download-website-selected')));
  setDisabled('#download-website-selected', linkStale || !state.websiteSelected.size || !!job?.running || pendingButtons.has($('#download-website-all')));
  $('#download-website-selected').textContent = `下载所选（${state.websiteSelected.size}）`;
  $('#website-booklist-select-all').disabled = !job?.books.length;
  $('#website-booklist-select-all').checked = !!job?.books.length && state.websiteSelected.size === job.books.length;
  $('#website-booklist-select-all').indeterminate = !!state.websiteSelected.size && state.websiteSelected.size < (job?.books.length || 0);
}
function updateWebsiteSummary(job) {
  const start = (state.websitePage - 1) * 50;
  const known = job.books.slice(start, start + 50).filter(isKnownEdition).length;
  const label = job.running ? '正在读取' : job.complete ? '读取完成' : job.books.length ? '已保留部分结果' : '未读到书籍';
  $('#website-booklist-meta').textContent = [label, `${job.books.length} 本`, `已加载 ${job.pages} 批`, known && `本页 ${known} 本本地已有`].filter(Boolean).join(' · ');
}
function renderWebsiteBooklist(job) {
  if ($('#view-booklist').hidden) return;
  if (linkStale || !job) { websiteControls(); return; }
  if (job.id !== state.websiteId) {
    state.websiteId = job.id; state.websiteSelected.clear(); state.websiteKnown.clear(); state.websitePage = 1;
    $('#website-ready').hidden = true;
  }
  if (job.books.length > state.websiteKnown.size) {
    for (const book of job.books) if (!state.websiteKnown.has(book.id)) { state.websiteKnown.add(book.id); state.websiteSelected.add(book.id); }
  }
  $('#website-booklist-title').textContent = job.title;
  const recovery = !job.running && !job.complete && job.books.length ? '可以确认已读取的书籍。' : '';
  notice('#website-booklist-message', [job.error || job.warning || (job.running ? job.message : ''), recovery].filter(Boolean).join(' '), !!job.error);
  const pages = Math.max(1, Math.ceil(job.books.length / 50));
  state.websitePage = Math.min(state.websitePage, pages);
  updateWebsiteSummary(job);
  const current = job.books.slice((state.websitePage - 1) * 50, state.websitePage * 50);
  const queue = state.app?.queue;
  const batch = queue?.batches?.find(batch => batch.id === job.id);
  const jobs = queue?.jobs || [];
  const relevant = new Map();
  for (const item of jobs) if (item.sources?.some(source => source.id === job.id)) relevant.set(item.book.url, item);
  const signature = JSON.stringify([job.id, queue?.paused, batch?.state, state.websitePage, current.map(book => {
    const item = relevant.get(book.url);
    return [book, state.websiteSelected.has(book.id), item?.id, item?.status, item?.message, item?.progress];
  })]);
  if (signature !== websiteSignature) {
    websiteSignature = signature;
    $('#website-booklist-books').innerHTML = current.length ? current.map((book, i) => {
      const task = relevant.get(book.url);
      return `<article class="website-book-row"${task ? ` data-queue-job="${escapeHtml(task.id)}"` : ''}><input type="checkbox" data-website-book="${escapeHtml(book.id)}" aria-label="选择 ${escapeHtml(book.title)}" ${state.websiteSelected.has(book.id) ? 'checked' : ''}><span class="row-number">${(state.websitePage - 1) * 50 + i + 1}</span><div class="row-body"><h3><a href="${escapeHtml(book.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(book.title)}</a></h3><p>${escapeHtml([book.author, editionMetadata(book)].filter(Boolean).join(' · '))}</p>${localEditionBadge(book)}${task ? `<div class="queue-transfer">${websiteTaskDetails(task, batch, queue)}</div>` : ''}</div><span class="status-pill status-${task?.status || 'pending'}">${task ? task.status === 'queued' ? batchStatus({ ...batch, queued: 1, running: 0 }, queue) : statuses[task.status] : '未加入队列'}</span></article>`;
    }).join('') : '<div class="empty-inline">尚未读取到书籍</div>';
  }
  $('#website-booklist-progress').innerHTML = overallProgress(batch, '本书单下载进度');
  $('#website-booklist-pagination').hidden = pages <= 1;
  $('#website-booklist-page').textContent = `${state.websitePage} / ${pages} 页`;
  $('#website-booklist-prev').disabled = state.websitePage <= 1; $('#website-booklist-next').disabled = state.websitePage >= pages;
  websiteControls();
  void checkKnownEditions(current);
}
let requestedLink;
function acceptWebsiteBooklist(job) {
  // An updated list may arrive over the event stream before the POST returns.
  if (requestedLink && job.url === requestedLink) {
    linkStale = false;
    $('#website-changed').hidden = true;
  }
  websiteRevision++;
  state.app.websiteBooklist = job;
  renderWebsiteBooklist(job);
}
$('#website-booklist-url').addEventListener('input', () => {
  linkRevision++;
  requestedLink = undefined;
  linkStale = true;
  state.websiteSelected.clear();
  state.websiteKnown.clear();
  $('#website-changed').hidden = !state.app?.websiteBooklist;
  websiteControls();
});
$('#website-booklist-form').onsubmit = event => { event.preventDefault(); task($('#import-website-booklist'), async () => {
  if (!state.app) return;
  const draft = linkRevision;
  const revision = websiteRevision;
  const url = new URL($('#website-booklist-url').value.trim());
  url.search = ''; url.hash = '';
  requestedLink = url.href;
  try {
    const job = await api('booklist/import', { url: requestedLink });
    if (draft !== linkRevision) return;
    linkStale = false;
    $('#website-changed').hidden = true;
    if (revision === websiteRevision || state.app.websiteBooklist?.id !== job.id) acceptWebsiteBooklist(job);
    else renderWebsiteBooklist(state.app.websiteBooklist);
  } finally {
    if (draft === linkRevision) requestedLink = undefined;
  }
}); };
$('#stop-website-booklist').onclick = () => task($('#stop-website-booklist'), async () => { const result = await api('booklist/import-stop', {}); toast(result.message); });
$('#website-booklist-books').onchange = event => {
  const id = event.target.dataset.websiteBook; if (!id) return;
  if (event.target.checked) state.websiteSelected.add(id); else state.websiteSelected.delete(id);
  websiteControls();
};
$('#website-booklist-select-all').onchange = event => {
  state.websiteSelected = new Set(event.target.checked ? state.app.websiteBooklist.books.map(book => book.id) : []);
  renderWebsiteBooklist(state.app.websiteBooklist);
};
for (const [id, delta] of [['#website-booklist-prev', -1], ['#website-booklist-next', 1]]) $(id).onclick = () => { state.websitePage += delta; renderWebsiteBooklist(state.app.websiteBooklist); $('#website-booklist-title').scrollIntoView({ block: 'start' }); };
async function downloadWebsiteBooks(all) {
  if (linkStale) return;
  websiteControls();
  const job = state.app.websiteBooklist;
  const ids = all ? job.books.map(book => book.id) : [...state.websiteSelected];
  const result = await api('booklist/download', { booklistId: job.id, ids });
  if (state.app.websiteBooklist?.id === job.id) showWorkflowResult('website-ready', result);
  await refresh();
}
$('#download-website-all').onclick = () => task($('#download-website-all'), () => downloadWebsiteBooks(true));
$('#download-website-selected').onclick = () => task($('#download-website-selected'), () => downloadWebsiteBooks(false));
$('#pause-website-downloads').onclick = () => task($('#pause-website-downloads'), async () => { await queueAction('batch-pause', state.app.websiteBooklist.id); toast(batchActionMessage('batch-pause')); });
$('#resume-website-downloads').onclick = () => task($('#resume-website-downloads'), async () => { await queueAction('batch-resume', state.app.websiteBooklist.id); toast(batchActionMessage('batch-resume')); });
$('#cancel-website-downloads').onclick = () => task($('#cancel-website-downloads'), async () => { await queueAction('batch-cancel', state.app.websiteBooklist.id); toast('已取消当前书单，下载记录仍保留'); });

$('#go-download-controls').onclick = () => { view('queue'); $('#queue-control-panel').scrollIntoView({ block: 'start' }); };

function batchActionMessage(action) {
  if (action === 'batch-resume') return state.app.queue.paused ? '已解除本书单暂停。总队列仍暂停，请点击顶部“继续全部下载”。' : '已继续本书单，其他暂停书单不受影响。';
  if (action === 'batch-pause') return '仅本书单已暂停，其他书单状态不变。';
  return '书单状态已更新';
}
const queuePageSize = 100;
const queuePages = new Map();
let queueFilter = 'all';
let queueJobsById = new Map();
let completionReviewBatch = null;
let pendingCompletion = null;
let completionSignature = '';
const failureStages = { starting: '下载启动', transferring: '文件传输', saving: '文件保存' };
const notifiedFailureKeys = new Set();
let failureNoticeReady = false;

function jobFailureReason(job) {
  if (!job || job.status !== 'failed') return '';
  const stage = failureStages[job.failureStage];
  const message = String(job.message || '').trim() || '下载失败（未返回具体原因）';
  return stage ? `${stage} · ${message}` : message;
}

function latestFailedJob(jobs) {
  return (jobs || []).filter(job => job.status === 'failed')
    .sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')))[0] || null;
}

// 队列更新时对新出现的失败任务弹出带原因的提示（首次载入已有失败记录时不刷屏）
function notifyNewFailures(queue) {
  const failed = (queue?.jobs || []).filter(job => job.status === 'failed');
  const keyOf = job => `${job.id}:${job.finishedAt || ''}`;
  const current = new Set(failed.map(keyOf));
  if (!failureNoticeReady) {
    for (const key of current) notifiedFailureKeys.add(key);
    failureNoticeReady = true;
    return;
  }
  const fresh = failed.filter(job => !notifiedFailureKeys.has(keyOf(job)));
  for (const job of fresh) notifiedFailureKeys.add(keyOf(job));
  for (const job of fresh.slice(-2)) {
    toast(`《${job.book?.title || job.filename || '下载任务'}》下载失败：${jobFailureReason(job)}`, true);
  }
  if (notifiedFailureKeys.size > 300) {
    for (const key of [...notifiedFailureKeys]) if (!current.has(key)) notifiedFailureKeys.delete(key);
  }
}

function queuePage(jobs, key, renderRow, filter = queueFilter) {
  const filtered = filter === 'all' ? jobs : jobs.filter(job => job.status === filter);
  if (!filtered.length) return '<div class="empty-inline">没有符合当前条件的任务</div>';
  const total = Math.ceil(filtered.length / queuePageSize);
  const page = Math.min(queuePages.get(key) || 1, total);
  const start = (page - 1) * queuePageSize;
  const rows = filtered.slice(start, start + queuePageSize).map((job, index) => renderRow(job, start + index)).join('');
  if (total <= 1) return rows;
  const pageKey = escapeHtml(key);
  return rows + `<div class="queue-pagination">
    <button type="button" class="button" data-queue-page="${pageKey}" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button>
    <span>第 ${page} / ${total} 页 · ${filtered.length} 本</span>
    <button type="button" class="button" data-queue-page="${pageKey}" data-page="${page + 1}" ${page === total ? 'disabled' : ''}>下一页</button>
  </div>`;
}

function currentJobMessage(job, batch, queue) {
  if (job.status !== 'queued') return queuedJobMessage(job, batch, queue);
  if (batch?.state === 'paused') return '本书单已暂停';
  if (queue.autoPause?.kind === 'quota') return '等待额度恢复';
  if (queue.autoPause) return '等待网站限制解除';
  return queue.paused ? '随总队列暂停' : '已加入队列，等待下载';
}

function transferDetails(job, batch, queue, compact = false) {
  if (compact) return `<p>${escapeHtml(currentJobMessage(job, batch, queue))}</p>${fileProgress(job)}`;
  const metadata = batch
    ? [job.book.author, job.book.year, queuedJobMessage(job, batch, queue), job.filename]
    : [queuedJobMessage(job, null, queue), job.bytes && `${(job.bytes / 1024).toFixed(1)} KB`, job.filename];
  return `<p>${escapeHtml(metadata.filter(Boolean).join(' · '))}</p>${fileProgress(job)}`;
}

function websiteTaskDetails(job, batch, queue) {
  return `<p class="task-detail">${escapeHtml(queuedJobMessage(job, batch, queue))}</p>${fileProgress(job)}`;
}

const renderedTransferDetails = new WeakMap();
function updateTransferRows(job, queue, websiteBooklist, queueVisible, booklistVisible) {
  for (const row of $$('[data-queue-job="' + CSS.escape(job.id) + '"]')) {
    const isWebsiteRow = row.classList.contains('website-book-row');
    if (isWebsiteRow ? !booklistVisible : !queueVisible) continue;
    const transfer = row.querySelector('.queue-transfer');
    if (!transfer) continue;
    const batchId = isWebsiteRow ? websiteBooklist?.id : row.dataset.attentionBatch || row.closest('[data-batch-details]')?.dataset.batchDetails;
    const batch = batchId ? queue.batches?.find(item => item.id === batchId) : null;
    const details = isWebsiteRow ? websiteTaskDetails(job, batch, queue)
      : transferDetails(job, batch, queue, row.classList.contains('download-current-row'));
    if (renderedTransferDetails.get(transfer) === details) continue;
    transfer.innerHTML = details;
    renderedTransferDetails.set(transfer, details);
  }
}

function renderProgress(updates) {
  const { queue, websiteBooklist } = state.app;
  shellUpdateProgress(updates);
  const queueVisible = !$('#view-queue').hidden;
  const booklistVisible = !$('#view-booklist').hidden;
  for (const { id, message, progress } of updates) {
    const job = queueJobsById.get(id);
    if (!job || job.status !== 'running') continue;
    Object.assign(job, { message, progress });
    if (queueVisible || booklistVisible) updateTransferRows(job, queue, websiteBooklist, queueVisible, booklistVisible);
  }
}

function queueActionKey(action, id) {
  return `${action}:${id}`;
}

function queueJobButton(job, action, label) {
  const disabled = pendingQueueActions.has(queueActionKey(action, job.id)) ? ' disabled' : '';
  return `<button type="button" class="text-button" data-action="${action}" data-id="${escapeHtml(job.id)}"${disabled}>${action === 'retry' ? icon('refresh') : ''}${label}</button>`;
}

function jobControls(job, batch) {
  if (job.status === 'completed' && job.foreignDownloadRoot) return '<span>文件保存在原系统</span>';
  if (job.status === 'completed') {
    const reveal = window.desktopLibrary?.revealDownloadedFile
      ? queueJobButton(job, 'reveal-file', '在文件夹中显示')
      : '';
    const handoff = supportsCalibreNoHandoff(job.book.format)
      ? `<button type="button" class="text-button" data-calibreno-job="${escapeHtml(job.id)}">送到 CalibreNo</button>`
      : '';
    return `<a class="text-button" href="/api/files/${job.id}">另存文件 ↗</a>${reveal}<button type="button" class="text-button" data-transfer-job="${escapeHtml(job.id)}">发送到…</button>${handoff}`;
  }
  if (['queued', 'running'].includes(job.status)) return queueJobButton(job, 'cancel', '取消本书');
  const retry = batch.state === 'active' ? queueJobButton(job, 'retry', '重试') : '';
  return `<a class="text-button" href="${escapeHtml(job.book.url)}" target="_blank" rel="noopener noreferrer">查看原页面 ↗</a><button class="text-button" data-search-title="${escapeHtml(job.book.title)}">搜索同名</button>${retry}`;
}

window.addEventListener('calibreno:availability', () => {
  if (!state.app?.queue) return;
  queueSignature = '';
  renderQueue(state.app.queue);
});

$('#view-queue').addEventListener('click', event => {
  const button = event.target.closest('[data-calibreno-job]');
  const job = button && queueJobsById.get(button.dataset.calibrenoJob);
  if (job?.status === 'completed') void sendToCalibreNo({ jobId: job.id }, job.book.title);
});

function renderDownloadOverview(queue, batchesById, summary) {
  const current = $('#queue-attention');
  const focused = document.activeElement.closest('.download-current-row');
  const focusedAction = document.activeElement.dataset.action;
  const attention = { running: [], failed: [], queued: [] };
  for (const job of queue.jobs) {
    const list = attention[job.status];
    if (!list || list.length >= 5) continue;
    const batch = job.sources?.map(source => batchesById.get(source.id)).find(item => item?.state === 'active') ||
      batchesById.get(job.sources?.[0]?.id);
    if (job.status === 'failed' && job.sources?.length &&
        !job.sources.some(source => {
          const item = batchesById.get(source.id);
          return item?.queued || item?.running;
        })) continue;
    list.push({ job, batch });
  }
  const rows = [...attention.running, ...attention.failed.slice(0, 2), ...attention.queued].slice(0, 5);
  const remaining = summary.queued - rows.filter(({ job }) => job.status === 'queued').length;
  $('#queue-progress').innerHTML = summary.total
    ? `<div class="download-overall"><span>已完成 <strong>${summary.completed}</strong> / ${summary.total} 本</span><span>成功 ${summary.completed} · 失败 ${summary.failed}</span></div><progress class="download-overall-meter" max="${summary.total}" value="${summary.completed}" aria-label="已完成的下载任务"></progress>`
    : '';
  $('#queue-stats').innerHTML = [['running', '下载中'], ['queued', '排队或暂停'], ['failed', '失败']].map(([status, label]) =>
    `<span class="download-stat" data-job-status="${status}"><strong>${summary[status]}</strong> ${label}</span>`).join('');
  current.innerHTML = rows.length
    ? `<ul class="download-current-list">${rows.map(({ job, batch }) => `<li class="download-current-row" data-queue-job="${escapeHtml(job.id)}" data-attention-batch="${escapeHtml(batch?.id)}" data-job-status="${job.status}"><span class="format-tag" data-format="${escapeHtml(job.book.format)}">${escapeHtml(job.book.format || 'FILE')}</span><div class="row-body"><h3>${escapeHtml(job.book.title)}</h3>${batch ? `<p class="download-job-source">${escapeHtml(batch.title)}</p>` : ''}<div class="queue-transfer">${transferDetails(job, batch, queue, true)}</div></div><div class="queue-controls">${jobControls(job, batch || { state: 'active' })}</div></li>`).join('')}</ul>${remaining > 0 ? `<p class="download-more">另有 ${remaining} 本等待，可在下方查看完整列表。</p>` : ''}`
    : '<p class="download-current-empty">暂无排队或下载中的任务</p>';
  if (focused && !focused.isConnected) {
    const row = current.querySelector('[data-queue-job="' + CSS.escape(focused.dataset.queueJob) + '"]');
    const action = focusedAction && row?.querySelector('[data-action="' + CSS.escape(focusedAction) + '"]');
    (action || $('#queue-work-title')).focus({ preventScroll: true });
  }
}

function renderCompletionNotices(queue) {
  const completions = queue.completions;
  const records = completions?.records || [];
  const batches = queue.batches || [];
  const signature = JSON.stringify([completions, batches.map(batch => [batch.id, batch.failed])]);
  if (signature === completionSignature) return;
  completionSignature = signature;
  const focused = document.activeElement.closest('[data-completion-id]');
  const focusScope = focused?.closest('#queue-recent, #completion-notice-list');
  const unread = records.filter(record => record.unread).length;
  $('#completion-unread').textContent = unread;
  $('#completion-unread').hidden = unread === 0;
  $('#completion-notices-button').setAttribute('aria-label', unread ? `书单提醒，${unread} 条未读` : '书单提醒');
  $('#completion-system-setting').hidden = !completions || typeof window.desktopLibrary?.onShowCompletion !== 'function';
  $('#completion-system-enabled').checked = completions?.systemEnabled === true;
  const batchById = new Map(batches.map(batch => [batch.id, batch]));
  const card = (record, compact = false) => {
    const counts = [['completed', '完成'], ['failed', '失败'], ['existing', '已存在'], ['cancelled', '已取消']];
    const time = new Date(record.finishedAt);
    const formattedTime = Number.isFinite(time.getTime()) ? time.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const batch = batchById.get(record.batchId);
    const failedJob = batch && record.failed > 0
      ? latestFailedJob(queue.jobs.filter(job => job.sources?.some(source => source.id === batch.id)))
      : null;
    const failureLine = failedJob
      ? `<p class="completion-failure-reason">失败原因：${escapeHtml(`《${failedJob.book?.title || '未知书籍'}》${jobFailureReason(failedJob)}`)}</p>`
      : '';
    const action = batch?.failed > 0 ? `查看 ${batch.failed} 个失败项` : '查看处理详情';
    return `<article class="completion-card${compact ? ' completion-card-compact' : ''}"><div class="completion-card-meta"><span>${record.unread ? '<span class="completion-dot" aria-label="未读"></span>' : ''}${icon('checkcircle')} 书单已结束</span>${formattedTime ? `<time datetime="${escapeHtml(record.finishedAt)}">${escapeHtml(formattedTime)}</time>` : ''}</div><h3>${escapeHtml(record.title)}</h3><dl class="completion-counts">${counts.map(([key, label]) => `<div data-summary-count="${key}"><dt>${label}</dt><dd>${escapeHtml(record[key] ?? 0)}</dd></div>`).join('')}</dl>${failureLine}${batch ? `<button type="button" class="button small" data-completion-id="${escapeHtml(record.id)}">${action}</button>` : record.unread ? `<button type="button" class="button small" data-completion-id="${escapeHtml(record.id)}">标为已读</button>` : ''}</article>`;
  };
  $('#queue-recent').innerHTML = records.length ? card(records[0]) : '';
  $('#completion-notice-list').innerHTML = records.length ? records.map(record => card(record, true)).join('') : '<p>暂无书单提醒</p>';
  if (focusScope) {
    const selector = '[data-completion-id="' + CSS.escape(focused.dataset.completionId) + '"]';
    (focusScope.querySelector(selector) || $('#completion-notices-button')).focus({ preventScroll: true });
  }
  if (pendingCompletion && records.some(record => record.id === pendingCompletion)) {
    const id = pendingCompletion;
    pendingCompletion = null;
    queueMicrotask(() => openCompletion(id));
  }
}

function updateCompletionNotices(completions) {
  if (!state.app) return;
  queueRevision++;
  state.app.queue.completions = completions;
  renderQueue(state.app.queue);
}

function positionCompletionPanel() {
  const anchor = $('#completion-notices-button').getBoundingClientRect();
  const panel = $('#completion-notices');
  panel.style.left = Math.max(8, Math.min(anchor.left, innerWidth - 348)) + 'px';
  if (anchor.top > innerHeight / 2) {
    panel.style.top = 'auto';
    panel.style.bottom = (innerHeight - anchor.top + 6) + 'px';
  } else {
    panel.style.bottom = 'auto';
    panel.style.top = (Math.max(0, anchor.bottom) + 6) + 'px';
  }
}
window.addEventListener('resize', () => { if (!$('#completion-notices').hidden) positionCompletionPanel(); });
function toggleCompletionPanel(open) {
  if (open) positionCompletionPanel();
  $('#completion-notices').hidden = !open;
  $('#completion-notices-button').setAttribute('aria-expanded', String(open));
  if (open) $('#completion-notices-title').focus({ preventScroll: true });
}

function openCompletion(id) {
  const record = state.app?.queue.completions?.records.find(entry => entry.id === id);
  if (!record) return;
  const batch = state.app.queue.batches?.find(item => item.id === record.batchId);
  if (batch) showBatchResult(batch);
  if (record.unread) void api('booklist/completion/read', { id }).then(updateCompletionNotices).catch(error => toast(error.message, true));
}

function showBatchResult(batch) {
  view('queue');
  toggleCompletionPanel(false);
  state.batchExpanded.add(batch.id);
  completionReviewBatch = batch.failed > 0 ? batch.id : null;
  queueFilter = 'all';
  $('#queue-status-filter').value = 'all';
  queuePages.clear();
  queueSignature = '';
  renderQueue(state.app.queue);
  const target = $('[data-batch-details="' + CSS.escape(batch.id) + '"]');
  target?.querySelector('summary').focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('zlib:locate-download', async event => {
  const id = event.detail?.id;
  if (typeof id !== 'string' || !id) return;
  const queueView = $('#view-queue');
  if (!queueJobsById.has(id)) {
    view('queue');
    await refresh(false);
    if (queueView.hidden) return;
  }
  const queue = state.app?.queue;
  const job = queueJobsById.get(id);
  if (!job) {
    toast('找不到这条下载记录。');
    return;
  }
  const batchId = job.sources?.find(source => queue.batches?.some(batch => batch.id === source.id))?.id;
  const group = batchId
    ? queue.jobs.filter(item => item.sources?.some(source => source.id === batchId))
    : queue.jobs.filter(item => !item.sources?.length).reverse();
  const index = group.findIndex(item => item.id === id);
  toggleCompletionPanel(false);
  completionReviewBatch = null;
  queueFilter = 'all';
  $('#queue-status-filter').value = 'all';
  if (batchId) state.batchExpanded.add(batchId);
  if (index >= 0) queuePages.set(batchId ? `batch:${batchId}` : 'standalone', Math.floor(index / queuePageSize) + 1);
  queueSignature = '';
  view('queue');
  const scope = batchId ? $(`[data-batch-details="${CSS.escape(batchId)}"]`) : $('#queue-list');
  const selector = `[data-queue-job="${CSS.escape(id)}"]`;
  const row = scope?.querySelector(selector) || queueView.querySelector(selector);
  if (!row) {
    toast('找不到这条下载记录。');
    return;
  }
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
});

function renderBatchBooks(batch, queue, jobs) {
  const reviewing = completionReviewBatch === batch.id;
  const rows = queuePage(jobs, `batch:${batch.id}`, (job, index) => `<div class="batch-book-row" data-queue-job="${escapeHtml(job.id)}" data-job-status="${escapeHtml(job.status)}"><span class="row-number">${index + 1}</span><span class="format-tag" data-format="${escapeHtml(job.book.format)}">${escapeHtml(job.book.format || 'FILE')}</span><div class="row-body"><h3>${escapeHtml(job.book.title)}</h3><div class="queue-transfer">${transferDetails(job, batch, queue)}</div></div><div class="queue-controls"><span class="status-pill status-${job.status}">${job.status === 'queued' ? batchStatus({ ...batch, running: 0, queued: 1 }, queue) : statuses[job.status]}</span>${jobControls(job, batch)}</div></div>`, reviewing ? 'failed' : queueFilter);
  return (reviewing ? '<div class="completion-review"><strong>仅显示失败项</strong><button type="button" class="button small" data-completion-review-clear>查看全部任务</button></div>' : '') + rows;
}

function updateBatchSelection() {
  const selected = state.batchSelected;
  const batches = state.app?.queue.batches || [];
  const active = batches.some(batch => selected.has(batch.id) && (batch.queued || batch.running));
  $('#batch-delete-label').textContent = active ? '取消并移除所选' : '清除所选记录';
  $('#batch-selected-count').textContent = selected.size;
  setDisabled('#delete-selected-batches', !selected.size);
  $('#select-all-batches').disabled = !batches.length;
  $('#select-all-batches').checked = !!batches.length && selected.size === batches.length;
  $('#select-all-batches').indeterminate = !!selected.size && selected.size < batches.length;
}

async function removeBatches(ids) {
  const selected = new Set(ids);
  const pending = state.app.queue.jobs.filter(job => ['queued', 'running'].includes(job.status)
    && job.sources?.some(source => selected.has(source.id))).length;
  if (pending && !await confirmAction({
    title: '移除书单记录？',
    message: `将移除 ${ids.length} 个书单，其中有 ${pending} 本未完成。\n\n没有其他有效来源的任务会被取消，已下载的文件会保留。`,
    confirmText: '移除书单',
    tone: 'danger',
  })) return;
  await api('queue/action', { action: pending ? 'batch-cancel-delete' : 'batch-delete-selected', ids });
  for (const id of ids) state.batchSelected.delete(id);
  await refresh();
  toast('已移除 ' + ids.length + ' 条书单记录，已下载文件仍保留');
}

function renderBatch(batch, queue, jobs) {
  const pending = batch.queued + batch.running;
  const actions = [
    batch.state === 'active' && pending ? `<button class="text-button" data-batch-action="batch-pause" data-batch-id="${batch.id}">暂停本书单</button>` : '',
    batch.state === 'paused' ? `<button class="text-button" data-batch-action="batch-resume" data-batch-id="${batch.id}">${batchResumeLabel(queue)}</button>` : '',
    batch.state !== 'cancelled' && pending ? `<button class="text-button danger-text" data-batch-action="batch-cancel" data-batch-id="${batch.id}">取消本书单</button>` : '',
    `<button class="text-button danger-text" data-batch-action="batch-delete" data-batch-id="${batch.id}">${pending ? '取消并移除' : '删除记录'}</button>`,
  ].join('');
  const expanded = state.batchExpanded.has(batch.id);
  const failedJob = latestFailedJob(jobs);
  const failureHint = failedJob
    ? `<span class="batch-failure-hint" title="${escapeHtml(`《${failedJob.book?.title || '未知书籍'}》${jobFailureReason(failedJob)}`)}">失败原因：${escapeHtml(`《${failedJob.book?.title || '未知书籍'}》${jobFailureReason(failedJob)}`)}</span>`
    : '';
  return `<details class="batch-record" data-batch-details="${escapeHtml(batch.id)}" ${expanded ? 'open' : ''}><summary><input type="checkbox" data-batch-select="${escapeHtml(batch.id)}" aria-label="选择书单 ${escapeHtml(batch.title)}" ${state.batchSelected.has(batch.id) ? 'checked' : ''}><div class="batch-summary-main"><strong>${escapeHtml(batch.title)}</strong><span>${batch.completed} / ${batch.total} 本成功 · ${batch.failed ? `<button type="button" class="inline-failure" data-review-failures="${escapeHtml(batch.id)}" aria-label="查看 ${batch.failed} 个失败项">失败 ${batch.failed}</button> · ` : ''}已处理 ${batch.percent}%</span>${failureHint}${pending && queue.paused && batch.state === 'active' ? '<span class="batch-scope-hint">本书单已就绪，请在顶部开启总队列。</span>' : ''}</div><span class="status-pill batch-state-${batch.state}">${batchStatus(batch, queue)}</span><div class="batch-actions">${actions}</div></summary><div class="batch-progress"><progress max="${batch.total}" value="${batch.finished}" aria-label="${escapeHtml(batch.title)}处理进度"></progress></div><div class="batch-books">${expanded ? renderBatchBooks(batch, queue, jobs) : ''}</div></details>`;
}
function renderQueue(queue) {
  themedBooklists.onQueue(queue);
  queueJobsById = new Map(queue.jobs.map(job => [job.id, job]));
  notifyNewFailures(queue);
  renderCompletionNotices(queue);
  const count = status => queueStatusCount(queue, status);
  const activeCount = count('queued') + count('running');
  if ($('#queue-count').textContent !== String(activeCount)) $('#queue-count').textContent = activeCount;
  $('#queue-count').hidden = activeCount === 0;
  shellRenderQueue(queue);
  const recovery = queue.quotaRecovery;
  const recoveryStatus = recovery ? recovery.message + (recovery.nextCheckAt ? ' · 下次检查：' + new Date(recovery.nextCheckAt).toLocaleString() : '') : '新功能需要重启服务后生效';
  if ($('#quota-recovery-status').textContent !== recoveryStatus) $('#quota-recovery-status').textContent = recoveryStatus;
  if ($('#view-queue').hidden) return;
  const batches = queue.batches || [];
  const batchesById = new Map(batches.map(batch => [batch.id, batch]));
  for (const id of state.batchSelected) if (!batchesById.has(id)) state.batchSelected.delete(id);
  for (const id of state.batchExpanded) if (!batchesById.has(id)) state.batchExpanded.delete(id);
  if (!batchesById.has(completionReviewBatch)) completionReviewBatch = null;
  updateBatchSelection();
  const standalone = queue.jobs.filter(job => !job.sources?.length);
  const clearable = new Set(standalone.filter(job => ['completed', 'failed', 'cancelled'].includes(job.status)).map(job => job.id));
  for (const id of state.queueSelected) if (!clearable.has(id)) state.queueSelected.delete(id);
  $('#queue-selected-count').textContent = state.queueSelected.size;
  setDisabled('#clear-selected-queue', !state.queueSelected.size);
  const { completions, jobs, ...queueListState } = queue;
  const hasJobs = queue.jobs.length > 0;
  const needsControl = Boolean(queue.manualPause || queue.error || queue.recovery || queue.autoPause);
  $('#queue-empty').hidden = hasJobs || batches.length > 0 || needsControl;
  $('#queue-control-panel').hidden = !hasJobs && !needsControl;
  $('.download-work').hidden = !hasJobs;
  const hasRecent = Boolean(queue.completions?.records?.length);
  $('.download-recent').hidden = !hasRecent;
  $('.download-overview').hidden = !hasJobs && !hasRecent;
  $('.queue-filter').hidden = !hasJobs;
  $('#batch-toolbar').hidden = $('#booklist-queue-list').hidden = !batches.length;
  $('#single-toolbar').hidden = $('#queue-list').hidden = !standalone.length;
  // Snapshots also carry current progress. Update those rows without recreating the history.
  const running = [];
  const signature = JSON.stringify([queueListState, jobs.map(job => {
    if (job.status !== 'running') return job;
    running.push(job);
    const { message, progress, ...entry } = job;
    return entry;
  })]);
  if (signature === queueSignature) {
    for (const job of running) updateTransferRows(job, queue, null, true, false);
    return;
  }
  queueSignature = signature;
  const controls = queueControlState(queue);
  const canHold = queue.autoPause?.kind === 'quota' && !queue.autoPause.manual && recovery?.enabled;
  $('#queue-control-title').textContent = controls.title;
  $('#queue-control-description').textContent = controls.description;
  const panel = $('#queue-control-panel');
  panel.dataset.paused = queue.paused;
  panel.dataset.tone = queue.autoPause || queue.recovery || queue.error ? 'attention' : queue.paused ? 'paused' : controls.pending ? 'active' : 'idle';
  const checkQuota = queue.autoPause?.kind === 'quota';
  $('#check-queue-quota').hidden = !checkQuota;
  $('#resume-queue').classList.toggle('primary', !checkQuota);
  if (!checkQuota) notice('#queue-quota-result', '');
  const resume = queueResumeState(queue);
  $('#resume-queue').hidden = !queue.paused;
  $('#resume-queue span').textContent = resume.label;
  $('#pause-queue').hidden = queue.paused && !count('running') && !canHold;
  $('#pause-queue span').textContent = canHold ? '保持暂停（不自动恢复）' : queue.paused && count('running') ? '暂停剩余传输' : '暂停全部下载';
  $('#queue-meta').textContent = `${standalone.length} 个单本任务`;
  setDisabled('#pause-queue', queue.paused && !count('running') && !canHold);
  setDisabled('#resume-queue', resume.disabled);
  notice('#queue-error', queue.error && !queue.autoPause && queue.error !== queue.recovery?.message ? queue.error : '', true);
  renderDownloadOverview(queue, batchesById, {
    total: queue.jobs.length, running: count('running'), queued: count('queued'), failed: count('failed'), completed: count('completed'),
  });
  const jobsByBatch = new Map(batches.map(batch => [batch.id, []]));
  if (jobsByBatch.size) {
    for (const job of queue.jobs) for (const source of job.sources || []) jobsByBatch.get(source.id)?.push(job);
  }
  $('#booklist-queue-list').innerHTML = batches.length ? [...batches].reverse().map(batch => renderBatch(batch, queue, jobsByBatch.get(batch.id))).join('') : '';
  $('#queue-list').innerHTML = standalone.length ? queuePage(standalone.reverse(), 'standalone', job => `<div class="queue-row" data-queue-job="${escapeHtml(job.id)}" data-job-status="${escapeHtml(job.status)}">${clearable.has(job.id) ? `<input class="queue-history-check" type="checkbox" data-queue-select="${escapeHtml(job.id)}" aria-label="选择 ${escapeHtml(job.book.title)}" ${state.queueSelected.has(job.id) ? 'checked' : ''}>` : '<span class="queue-history-check-spacer"></span>'}<span class="format-tag" data-format="${escapeHtml(job.book.format)}">${escapeHtml(job.book.format || 'FILE')}</span><div class="row-body"><h3>${escapeHtml(job.book.title)}</h3><div class="queue-transfer">${transferDetails(job, null, queue)}</div></div><div class="queue-controls"><span class="status-pill status-${job.status}">${statuses[job.status]}</span>${jobControls(job, { state: 'active' })}</div></div>`) : '';
}
$('#queue-status-filter').onchange = event => {
  queueFilter = event.target.value;
  completionReviewBatch = null;
  queuePages.clear();
  if (!state.app) return;
  queueSignature = '';
  renderQueue(state.app.queue);
};
$('#view-queue').addEventListener('click', event => {
  const failed = event.target.closest('[data-review-failures]');
  if (failed) {
    event.preventDefault();
    const batch = state.app?.queue.batches.find(item => item.id === failed.dataset.reviewFailures);
    if (batch) showBatchResult(batch);
    return;
  }
  const clearReview = event.target.closest('[data-completion-review-clear]');
  if (clearReview && state.app) {
    const details = clearReview.closest('[data-batch-details]');
    completionReviewBatch = null;
    queuePages.delete('batch:' + details.dataset.batchDetails);
    queueSignature = '';
    renderQueue(state.app.queue);
    $('[data-batch-details="' + CSS.escape(details.dataset.batchDetails) + '"] summary')?.focus();
    return;
  }
  const button = event.target.closest('[data-queue-page]');
  if (!button || !state.app) return;
  queuePages.set(button.dataset.queuePage, Number(button.dataset.page));
  queueSignature = '';
  renderQueue(state.app.queue);
  const peers = $$('[data-queue-page="' + CSS.escape(button.dataset.queuePage) + '"]:not(:disabled)');
  peers.find(peer => peer.textContent === button.textContent)?.focus({ preventScroll: true });
  if (peers.length === 1) peers[0].focus({ preventScroll: true });
});
$('#completion-notices-button').onclick = () => toggleCompletionPanel($('#completion-notices').hidden);
for (const selector of ['#queue-recent', '#completion-notice-list']) {
  $(selector).onclick = event => {
    const button = event.target.closest('[data-completion-id]');
    if (button) openCompletion(button.dataset.completionId);
  };
}
$('#completion-system-enabled').onchange = event => task(event.target, async () => {
  const enabled = event.target.checked;
  try {
    updateCompletionNotices(await api('booklist/completion/settings', { enabled }));
  } catch (error) {
    event.target.checked = state.app?.queue.completions?.systemEnabled === true;
    throw error;
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('#completion-notices, #completion-notices-button')) toggleCompletionPanel(false);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('#completion-notices').hidden) return;
  toggleCompletionPanel(false);
  $('#completion-notices-button').focus();
});
if (typeof window.desktopLibrary?.onShowCompletion === 'function') {
  window.desktopLibrary.onShowCompletion(id => {
    if (state.app?.queue.completions?.records.some(record => record.id === id)) openCompletion(id);
    else { pendingCompletion = id; void refresh(); }
  });
}
async function queueAction(action, id) {
  if (action === 'reveal-file') {
    if (!await window.desktopLibrary?.revealDownloadedFile(id)) throw new Error('无法找到此下载文件，请检查文件是否已移动。');
    return;
  }
  await api('queue/action', { action, id });
  await refresh();
}
async function runQueueJobAction(button) {
  const { action, id } = button.dataset;
  const key = queueActionKey(action, id);
  if (pendingQueueActions.has(key)) return;
  const selector = `button[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id)}"]`;
  pendingQueueActions.add(key);
  for (const control of $$(selector)) control.disabled = true;
  try {
    await task(button, () => queueAction(action, id));
  } finally {
    pendingQueueActions.delete(key);
    for (const control of $$(selector)) control.disabled = false;
  }
}
$('#queue-attention').onclick = event => {
  const searchButton = event.target.closest('[data-search-title]');
  if (searchButton) {
    openSearchTab(searchButton.dataset.searchTitle);
    return;
  }
  const button = event.target.closest('[data-action]');
  if (button) void runQueueJobAction(button);
};
$('#queue-list').onclick = event => { const searchButton = event.target.closest('[data-search-title]'); if (searchButton) { openSearchTab(searchButton.dataset.searchTitle); return; } const button = event.target.closest('[data-action]'); if (button) void runQueueJobAction(button); };
$('#queue-list').onchange = event => { const checkbox = event.target.closest('[data-queue-select]'); if (!checkbox) return; if (checkbox.checked) state.queueSelected.add(checkbox.dataset.queueSelect); else state.queueSelected.delete(checkbox.dataset.queueSelect); $('#queue-selected-count').textContent = state.queueSelected.size; setDisabled('#clear-selected-queue', !state.queueSelected.size); };
$('#booklist-queue-list').addEventListener('toggle', event => {
  const details = event.target;
  if (!details.matches('[data-batch-details]')) return;
  const id = details.dataset.batchDetails;
  if (details.open === state.batchExpanded.has(id)) return;
  const books = details.querySelector('.batch-books');
  if (details.open) {
    state.batchExpanded.add(id);
    const queue = state.app.queue;
    const batch = queue.batches.find(item => item.id === id);
    if (batch) books.innerHTML = renderBatchBooks(batch, queue, queue.jobs.filter(job => job.sources?.some(source => source.id === id)));
  } else {
    state.batchExpanded.delete(id);
    books.replaceChildren();
  }
}, true);
$('#booklist-queue-list').onclick = event => {
  const selection = event.target.closest('[data-batch-select]'); if (selection) { event.stopPropagation(); return; }
  const searchButton = event.target.closest('[data-search-title]'); if (searchButton) { event.preventDefault(); openSearchTab(searchButton.dataset.searchTitle); return; }
  const batchButton = event.target.closest('[data-batch-action]');
  if (batchButton) {
    event.preventDefault(); event.stopPropagation();
    const { batchAction, batchId } = batchButton.dataset;
    void task(batchButton, async () => {
      if (batchAction === 'batch-delete') return removeBatches([batchId]);
      await queueAction(batchAction, batchId);
      toast(batchActionMessage(batchAction));
    });
    return;
  }
  const button = event.target.closest('[data-action]'); if (button) void runQueueJobAction(button);
};
$('#booklist-queue-list').onchange = event => { const checkbox = event.target.closest('[data-batch-select]'); if (!checkbox) return; if (checkbox.checked) state.batchSelected.add(checkbox.dataset.batchSelect); else state.batchSelected.delete(checkbox.dataset.batchSelect); updateBatchSelection(); };
$('#select-all-batches').onchange = event => {
  const checked = event.target.checked;
  state.batchSelected = new Set(checked ? (state.app.queue.batches || []).map(batch => batch.id) : []);
  $$('[data-batch-select]').forEach(control => { control.checked = checked; });
  updateBatchSelection();
};
$('#delete-selected-batches').onclick = () => task($('#delete-selected-batches'), () => removeBatches([...state.batchSelected]));
$('#pause-queue').onclick = () => task($('#pause-queue'), async () => { await queueAction('pause'); toast('总队列已暂停；可在下载管理中继续全部下载。'); });
$('#resume-queue').onclick = async () => {
  if (state.app.queue.autoPause && !await confirmAction({
    title: '继续下载队列？',
    message: '队列因下载额度或网站请求限制自动暂停。\n\n现在继续下载吗？若仍受限制，会再次自动暂停。',
    confirmText: '继续下载',
    cancelText: '保持暂停',
  })) return;
  task($('#resume-queue'), async () => { await queueAction('resume'); toast('总队列已开启；单独暂停的书单仍保持暂停。'); });
};
$('#clear-selected-queue').onclick = () => task($('#clear-selected-queue'), async () => {
  const ids = [...state.queueSelected];
  await api('queue/action', { action: 'clear-selected', ids });
  for (const id of ids) state.queueSelected.delete(id);
  await refresh();
  toast(`已清理 ${ids.length} 条所选单本记录，本地文件仍保留`);
});
$('#clear-queue').onclick = () => task($('#clear-queue'), async () => { await queueAction('clear'); toast('已清理全部结束的单本记录，书单记录和本地文件仍保留'); });
function bindSettingsForm(selector, readValues, applySaved, message, guards = {}) {
  const form = $(selector);
  const button = form.querySelector('button[type="submit"]');
  guardFormDirty(form);
  form.onsubmit = event => {
    event.preventDefault();
    const problem = guards.validate?.();
    if (problem) {
      setFieldError(problem.input, problem.message);
      problem.input.focus();
      return;
    }
    void task(button, async () => {
      try {
        const { settings } = await api('settings', readValues());
        invalidateSessionStatus();
        applySaved(settings);
        clearDiagnostics();
        markFormSaved(form);
        toast(message);
        await refresh();
      } catch (error) {
        const field = guards.mapError?.(error.message);
        if (field) {
          setFieldError(field.input, field.message);
          field.input.focus();
          return;
        }
        throw error;
      }
    }, { busyText: '正在保存…' });
  };
}

const siteInput = $('#site-url');
const siteCheck = $('#site-check');
let siteCheckRevision = 0;

function renderRegistryInfo(registry) {
  const el = $('#site-registry-info');
  if (!el || !registry) return;
  const parts = [`内置可信名单 v${registry.version}`];
  if (registry.expiresAt) parts.push(`有效期至 ${registry.expiresAt}`);
  if (Number.isFinite(registry.count)) parts.push(`${registry.count} 个已核验站点`);
  parts.push('自配站点无需更新名单即可使用');
  el.textContent = parts.join(' · ');
}

function showSiteCheck(result) {
  const status = $('#site-check-result');
  status.dataset.status = result?.status || '';
  const normalizedOrigin = result?.status === 'suspicious' ? result.origin : '';
  status.textContent = [result?.message, normalizedOrigin, result?.reviewedAt].filter(Boolean).join(' · ');
  const source = $('#site-check-source');
  source.hidden = !result?.source;
  if (result?.source) source.href = result.source;
  else source.removeAttribute('href');
  if (result?.registry) renderRegistryInfo(result.registry);
}

siteInput.oninput = () => {
  siteCheckRevision++;
  showSiteCheck();
};
siteCheck.onclick = () => task(siteCheck, async () => {
  const revision = ++siteCheckRevision;
  const response = await api('site/check', { site: siteInput.value });
  if (revision === siteCheckRevision) showSiteCheck(response);
}, { busyText: '检测中…' });

bindSettingsForm('#settings-form', () => ({
  site: siteInput.value,
  browser: $('#browser-choice').value,
  browserMode: $('#browser-mode').value,
  restoreSessionOnStart: $('#restore-session-on-start').value === 'on',
}), settings => {
  siteInput.value = settings.site;
  siteCheckRevision++;
  $('#browser-choice').value = settings.browser;
  $('#browser-mode').value = settings.browserMode;
  $('#restore-session-on-start').value = settings.restoreSessionOnStart ? 'on' : 'off';
  resetAllSearchResults();
}, '账号与站点设置已保存', {
  validate() {
    const value = siteInput.value.trim();
    if (!value) return null;
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return { input: siteInput, message: '站点地址需以 http:// 或 https:// 开头，例如 https://example.com/' };
    } catch {
      return { input: siteInput, message: '请输入完整的站点地址，例如 https://example.com/' };
    }
    return null;
  },
  mapError(text) {
    return /站点|地址|site/i.test(text) ? { input: siteInput, message: text } : null;
  },
});
siteInput.addEventListener('input', () => setFieldError(siteInput, ''));

function setDownloadDirectoryFields(value, { force = false } = {}) {
  const next = String(value || '');
  for (const input of [$('#download-directory-input'), $('#download-directory')]) {
    if (!input) continue;
    if (!force && input.dataset.dirty === '1') continue;
    if (input.value !== next) input.value = next;
    if (force) delete input.dataset.dirty;
  }
}

bindSettingsForm('#download-settings-form', () => ({
  downloadDirectory: $('#download-directory-input').value,
  downloadConcurrency: Number($('#download-concurrency').value),
}), settings => {
  setDownloadDirectoryFields(settings.downloadDirectory, { force: true });
  $('#download-concurrency').value = settings.downloadConcurrency;
}, '下载设置已保存', {
  validate() {
    const input = $('#download-directory-input');
    if (!input.value.trim()) return { input, message: '请填写下载保存目录，例如 D:\\Books' };
    return null;
  },
  mapError(text) {
    return /目录|文件夹|保存位置|路径|directory/i.test(text) ? { input: $('#download-directory-input'), message: text } : null;
  },
});
$('#download-directory-input').addEventListener('input', event => {
  event.target.dataset.dirty = '1';
  setFieldError(event.target, '');
});

const directoryPicker = $('#choose-download-directory');
if (typeof window.desktopLibrary?.chooseDownloadDirectory === 'function') {
  directoryPicker.hidden = false;
  directoryPicker.onclick = () => task(directoryPicker, async () => {
    const field = $('#download-directory-input');
    const directory = await window.desktopLibrary.chooseDownloadDirectory(field.value);
    if (directory) {
      field.value = directory;
      field.dataset.dirty = '1';
      setFieldError(field, '');
      syncFormDirty(field.form);
    }
  });
}

const diagnosticsDirectoryInput = $('#download-directory');
const diagnosticsDirectoryPicker = $('#choose-download-directory-diagnostics');
const diagnosticsDirectorySave = $('#save-download-directory');
if (diagnosticsDirectorySave) diagnosticsDirectorySave.disabled = true;
diagnosticsDirectoryInput?.addEventListener('input', event => {
  event.target.dataset.dirty = '1';
  if (diagnosticsDirectorySave) diagnosticsDirectorySave.disabled = false;
  setFieldError(event.target, '');
});
if (diagnosticsDirectoryPicker && typeof window.desktopLibrary?.chooseDownloadDirectory === 'function') {
  diagnosticsDirectoryPicker.hidden = false;
  diagnosticsDirectoryPicker.onclick = () => task(diagnosticsDirectoryPicker, async () => {
    const directory = await window.desktopLibrary.chooseDownloadDirectory(diagnosticsDirectoryInput.value);
    if (directory) {
      diagnosticsDirectoryInput.value = directory;
      diagnosticsDirectoryInput.dataset.dirty = '1';
      if (diagnosticsDirectorySave) diagnosticsDirectorySave.disabled = false;
      setFieldError(diagnosticsDirectoryInput, '');
    }
  });
}
diagnosticsDirectorySave?.addEventListener('click', () => {
  const input = diagnosticsDirectoryInput;
  const value = input.value.trim();
  if (!value) {
    setFieldError(input, '请填写下载保存目录，例如 D:\\Books');
    input.focus();
    return;
  }
  void task(diagnosticsDirectorySave, async () => {
    try {
      const { settings } = await api('settings', { downloadDirectory: value });
      setDownloadDirectoryFields(settings.downloadDirectory, { force: true });
      clearDiagnostics();
      diagnosticsDirectorySave.disabled = true;
      toast('下载位置已保存');
      await refresh();
    } catch (error) {
      if (/目录|文件夹|保存位置|路径|directory/i.test(error.message)) {
        setFieldError(input, error.message);
        input.focus();
        return;
      }
      throw error;
    }
  }, { busyText: '正在保存…' });
});

let diagnosticsRun = 0;
function clearDiagnostics() {
  diagnosticsRun++;
  $('#diagnostics-checks').hidden = true;
  $('#diagnostics-status').hidden = true;
  $('#diagnostics-report').value = '';
  $('#diagnostics-report').hidden = true;
  $('#copy-diagnostics').hidden = true;
}

const checkEnvironmentButton = $('#check-environment');
checkEnvironmentButton.onclick = () => task(checkEnvironmentButton, async () => {
  clearDiagnostics();
  const run = diagnosticsRun;
  const status = $('#diagnostics-status');
  status.textContent = '正在检查运行环境…';
  status.hidden = false;
  try {
    const { checks, report } = await api('diagnostics', {});
    if (run !== diagnosticsRun) return;
    const list = $('#diagnostics-checks');
    list.replaceChildren(...checks.map(check => {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = check.label;
      const badge = document.createElement('span');
      badge.className = 'diagnostics-status';
      badge.dataset.status = check.status;
      badge.textContent = check.statusLabel;
      const detail = document.createElement('p');
      detail.textContent = [check.detail, check.action].filter(Boolean).join(' ');
      item.append(label, badge, detail);
      return item;
    }));
    list.hidden = false;
    $('#diagnostics-report').value = report;
    $('#copy-diagnostics').hidden = false;
    status.textContent = '运行环境检查已完成。';
  } catch (error) {
    if (run !== diagnosticsRun) return;
    status.textContent = '运行环境检查失败，请重试。';
    throw error;
  }
});

$('#copy-diagnostics').onclick = async () => {
  const report = $('#diagnostics-report');
  if (!report.value) return;
  try {
    await navigator.clipboard.writeText(report.value);
    toast('已复制脱敏诊断信息');
  } catch {
    report.hidden = false;
    report.focus();
    report.select();
    toast('已选中脱敏诊断信息，可使用系统复制快捷键');
  }
};

const quotaRecoveryForm = $('#quota-recovery-form');
if (quotaRecoveryForm) {
  guardFormDirty(quotaRecoveryForm);
  quotaRecoveryForm.onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget;
    task(form.querySelector('button[type="submit"]'), async () => {
      await api('quota-recovery', { quotaAutoResume: $('#quota-auto-resume').value === 'on', quotaCheckMinutes: Number($('#quota-check-minutes').value) });
      markFormSaved(form);
      await refresh();
      toast('额度自动恢复设置已保存；手动暂停不会被自动解除');
    }, { busyText: '正在保存…' });
  };
}
async function checkQueueQuota(resultSelector) {
  const result = await api('quota/check', {});
  const count = result.quota ? `已用 ${result.quota.used} / 每日限额 ${result.quota.limit}。` : '';
  notice(resultSelector, `${count}${result.message}。本次检查保留当前队列状态。`);
}
$('#quota-check-now').onclick = () => task($('#quota-check-now'), () => checkQueueQuota('#quota-check-result'));
$('#check-queue-quota').onclick = () => task($('#check-queue-quota'), () => checkQueueQuota('#queue-quota-result'));
$('#quota-wait-current').onclick = async () => {
  if (!await confirmAction({
    title: '等待额度恢复并继续？',
    message: '确认将当前队列设为等待额度恢复，并开启定时检查？\n\n读取到每日额度恢复后会自动继续；单独暂停的书单不变。',
    confirmText: '开启定时检查',
  })) return;
  task($('#quota-wait-current'), async () => { const result = await api('quota-recovery/wait', { quotaCheckMinutes: Number($('#quota-check-minutes').value) }); $('#quota-auto-resume').value = result.settings.quotaAutoResume ? 'on' : 'off'; refreshFormBaselineIfClean($('#quota-recovery-form')); await refresh(); toast('当前队列已等待额度恢复，定时检查已开启'); }, { busyText: '等待中…' });
};

async function readState() {
  const queueAtStart = queueRevision, websiteAtStart = websiteRevision, matchingAtStart = matchingRevision;
  try {
    const data = await api('state', undefined, AbortSignal.timeout(5000));
    const previous = state.app;
    if (previous && queueAtStart !== queueRevision) data.queue = previous.queue;
    if (previous && websiteAtStart !== websiteRevision) data.websiteBooklist = previous.websiteBooklist;
    if (previous && matchingAtStart !== matchingRevision) data.matching = previous.matching;
    const first = !previous; state.app = data;
    $('#app-version-panel').hidden = !data.version;
    $('#app-version').textContent = data.version ? `当前版本 ${data.version}` : '';
    $('#import-legacy').hidden = !desktop?.importLegacy || data.demo;
    $('#library-import').hidden = Boolean(data.demo);
    if (first && themeRevision === 0 && ['light', 'dark'].includes(data.appearance?.theme)) {
      savedTheme = data.appearance.theme;
      applyTheme(savedTheme);
    }
    hideConnectionError();
    $('#demo-banner').hidden = !data.demo;
    for (const button of checkSessionButtons) button.hidden = !!data.demo;
    const sessionChanged = previous && (previous.demo !== data.demo || previous.settings.site !== data.settings.site
      || previous.settings.browser !== data.settings.browser || previous.browserSession?.open !== data.browserSession?.open
      || previous.siteTrust?.status !== data.siteTrust?.status);
    const wasConnected = serviceConnected;
    serviceConnected = true;
    if (!wasConnected || sessionChanged) {
      const closedAfterLogin = wasConnected && previous?.browserSession?.open && !data.browserSession?.open
        && previous.settings.site === data.settings.site && previous.settings.browser === data.settings.browser
        && previouslyLoggedIn(sessionStatus) && previous.siteTrust?.usable === true
        && data.siteTrust?.usable === true && previous.demo === data.demo;
      invalidateSessionStatus();
      if (closedAfterLogin) { sessionStatus = 'saved'; renderSidebarStatus(); }
    }
    if (first) { $('#site-url').value = data.settings.site; $('#browser-choice').value = data.settings.browser || 'chrome'; $('#browser-mode').value = data.settings.browserMode || 'background'; $('#restore-session-on-start').value = data.settings.restoreSessionOnStart ? 'on' : 'off'; setDownloadDirectoryFields(data.directory, { force: true }); $('#download-concurrency').value = data.settings.downloadConcurrency || 2; }
    if (siteInput.value === data.settings.site) showSiteCheck(data.siteTrust);
    renderAccountBinding();
    if (first) { $('#quota-auto-resume').value = data.settings.quotaAutoResume ? 'on' : 'off'; $('#quota-check-minutes').value = data.settings.quotaCheckMinutes || 30; }
    setDownloadDirectoryFields(data.directory);
    if (first && !linkStale && data.websiteBooklist) $('#website-booklist-url').value = data.websiteBooklist.url;
    $('#browser-session').textContent = data.browserSession ? `${data.browserSession.browser || '浏览器'} · ${data.browserSession.open ? '已打开' : '未打开'}${data.browserSession.message ? `。${data.browserSession.message}` : ''}` : '重启本地服务后可查看浏览器会话。';
    renderQueue(data.queue); textBooklist.renderMatching(data.matching); renderWebsiteBooklist(data.websiteBooklist);
    refreshAllFormBaselinesIfClean();
    shellOnState(data);
    if (wasConnected === false) {
      syncConnectionUi();
      toast('已重新连接本地服务');
    }
    void checkAccount();
  } catch (e) {
    if (serviceConnected !== false) {
      serviceConnected = false;
      invalidateSessionStatus();
    }
    const message = e?.kind === 'network' ? e.message
      : e?.kind === 'timeout' ? '本地服务响应超时，请点击「重新连接」重试'
      : `本地服务返回异常：${e?.message || '未知错误'}`;
    showConnectionError(message);
  }
}

function showConnectionError(message) {
  const banner = $('#connection-error');
  if (!banner) return;
  const text = $('#connection-error-text');
  if (text) text.textContent = message;
  banner.hidden = false;
  syncConnectionUi();
}
function hideConnectionError() {
  const banner = $('#connection-error');
  if (!banner) return;
  banner.hidden = true;
  const text = $('#connection-error-text');
  if (text) text.textContent = '';
}
function syncConnectionUi() {
  document.body.classList.toggle('is-disconnected', serviceConnected === false);
  if (typeof renderSidebarStatus === 'function') renderSidebarStatus();
  if (typeof shellRenderAccount === 'function') shellRenderAccount();
}

/* ============================================================
   壳层：顶栏 / 流水线 / 任务与详情右栏 / 书桌摘要
   ============================================================ */
const VIEW_TITLES = { search: '搜索书籍', recommend: '为您推荐', booklists: '主题书单', booklist: '书单导入', queue: '下载队列', library: '我的书库', notes: '笔记与划线', transfer: '传书', ai: 'AI 配置', settings: '设置' };
const wideRail = typeof window.matchMedia === 'function'
  ? window.matchMedia('(min-width: 1360px)')
  : { matches: false, addEventListener() {} };
const railEl = $('#taskRail');
const railScrim = $('#rail-scrim');
const RAIL_PREF_KEY = 'booknest.taskRail';
try {
  document.documentElement.dataset.rail = localStorage.getItem(RAIL_PREF_KEY) === 'closed' ? 'closed' : 'open';
} catch { document.documentElement.dataset.rail = 'open'; }
const shell = {
  view: 'search',
  railPane: 'queue',
  railBook: null,
  railQueueSignature: '',
  quota: null,
  quotaMessage: '',
  quotaStale: false,
  completedSeen: undefined,
  quotaPausedSeen: false,
  lastQuotaRefreshAt: 0,
  lastQueue: null,
  library: { total: null, latest: '', at: 0 },
  continueReading: { item: null, at: 0, loaded: false },
  conversions: { active: 0, at: 0 },
  webdav: { active: 0, configured: false, warning: '', at: 0 },
  ai: { configured: false, available: false, model: '', mcpEnabled: false, loaded: false, at: 0 },
};
let shellSummaryTimer;

/* ---------- 设置中心：导航状态与分区徽标 ---------- */
function updateSettingsHubMeta() {
  if (!$('#view-settings')) return;
  const setNav = (id, text, tone = 'neutral') => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.textContent !== text) el.textContent = text;
    el.dataset.tone = tone;
  };
  const setBadge = (id, text, tone = 'neutral') => {
    const el = document.getElementById(id);
    if (!el) return;
    const copy = el.querySelector('.settings-badge-text');
    if (copy && copy.textContent !== text) copy.textContent = text;
    el.dataset.tone = tone;
  };
  const toneKey = tone => tone === 'ok' ? 'ok' : tone === 'error' ? 'danger' : (tone === 'login' || tone === 'attention') ? 'warn' : 'neutral';

  const siteUnverified = Boolean(state.app?.siteTrust) && state.app.siteTrust.usable === false;
  const sessionKey = serviceConnected === false ? 'disconnected' : state.app?.demo ? 'demo' : siteUnverified ? 'site-unverified' : sessionStatus;
  const sessionTone = toneKey(sessionLabels[sessionKey]?.tone || 'neutral');
  const accountText = {
    'logged-in': '已登录', saved: '上次已登录', 'login-required': '待登录', verification: '待验证',
    'site-unverified': '站点待核验', unreachable: '连接失败', denied: '站点访问异常', disconnected: '连接异常',
    checking: '正在检查', busy: '待检查', demo: '演示模式',
  }[sessionKey] || (state.app?.account?.bound ? '已绑定 · 待登录' : '未绑定账号');
  setNav('settings-nav-account', accountText, sessionTone);
  setBadge('settings-badge-account', accountText, sessionTone);

  const settings = state.app?.settings || {};
  const concurrency = Number(settings.downloadConcurrency) || 2;
  const autoResume = Boolean(settings.quotaAutoResume);
  setNav('settings-nav-download', `并发 ${concurrency} · ${autoResume ? '自动恢复' : '手动恢复'}`, autoResume ? 'ok' : 'neutral');
  setBadge('settings-badge-download', `同时下载 ${concurrency} 本`, 'neutral');

  const dark = document.documentElement.dataset.theme === 'dark';
  setNav('settings-nav-appearance', dark ? '暗色主题' : '明亮主题', 'neutral');
  setBadge('settings-badge-appearance', dark ? '暗色主题' : '明亮主题', 'neutral');

  const webdav = shell.webdav;
  const syncTone = !webdav.configured ? 'neutral' : webdav.active > 0 ? 'warn' : webdav.warning ? 'warn' : 'ok';
  const syncText = !webdav.configured ? '未配置' : webdav.active > 0 ? `同步中 ${webdav.active}` : webdav.warning ? '需要检查' : '已连接';
  setNav('settings-nav-sync', syncText, syncTone);
  setBadge('settings-badge-sync', webdav.configured ? syncText : '未配置 WebDAV', syncTone);

  const version = String(state.app?.version || '').replace(/^v/i, '');
  setNav('settings-nav-diagnostics', version ? `BookNest ${version}` : '运行检查', 'neutral');
  setBadge('settings-badge-diagnostics', version ? `v${version}` : 'BookNest', 'neutral');

  const ai = shell.ai;
  const aiActive = ai.configured || ai.mcpEnabled;
  const aiStatus = ai.configured && ai.mcpEnabled ? 'API 已配置 · MCP 开启'
    : ai.configured ? 'API 已配置' : ai.mcpEnabled ? 'MCP 已启用' : '未配置';
  const aiBadge = ai.configured ? 'API 已配置' : ai.mcpEnabled ? 'MCP 已启用' : '未配置 API';
  setNav('settings-nav-ai', aiStatus, aiActive ? 'ok' : 'neutral');
  setBadge('settings-badge-ai', aiBadge, aiActive ? 'ok' : 'neutral');
}

function railIsWide() { return Boolean(wideRail.matches); }
function saveRailPref(value) { try { localStorage.setItem(RAIL_PREF_KEY, value); } catch {} }
function bumpClass(el, cls = 'bump') {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function syncRailUi() {
  const wide = railIsWide();
  const open = wide ? document.documentElement.dataset.rail !== 'closed' : Boolean(railEl?.classList.contains('open'));
  const queueBtn = $('#queue-drawer-btn');
  if (queueBtn) queueBtn.setAttribute('aria-expanded', String(open));
  const toggle = $('#rail-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = open ? '收起任务与详情栏' : '展开任务与详情栏';
    toggle.setAttribute('aria-label', toggle.title);
  }
}
function setRailPane(pane) {
  shell.railPane = pane === 'detail' ? 'detail' : 'queue';
  for (const tab of $$('.rail-tab')) {
    const on = tab.dataset.railTab === shell.railPane;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', String(on));
  }
  for (const section of $$('.rail-pane')) section.hidden = section.dataset.railPane !== shell.railPane;
}
let railAnimatingTimer;
function animateRailLayout() {
  const root = document.documentElement;
  root.classList.add('rail-animating');
  clearTimeout(railAnimatingTimer);
  railAnimatingTimer = setTimeout(() => root.classList.remove('rail-animating'), 460);
}
function openRail(pane) {
  if (pane) setRailPane(pane);
  if (railIsWide()) {
    if (document.documentElement.dataset.rail === 'closed') {
      document.documentElement.dataset.rail = 'open';
      saveRailPref('open');
      animateRailLayout();
    }
  } else if (railEl) {
    railEl.classList.add('open');
    document.body.classList.add('rail-drawer-open');
    railScrim?.setAttribute('aria-hidden', 'false');
    if (shell.railPane === 'queue') renderRailQueue(shell.lastQueue || state.app?.queue);
  }
  syncRailUi();
}
function closeRail() {
  if (railIsWide()) {
    if (document.documentElement.dataset.rail !== 'closed') animateRailLayout();
    document.documentElement.dataset.rail = 'closed';
    saveRailPref('closed');
  } else {
    railEl?.classList.remove('open');
    document.body.classList.remove('rail-drawer-open');
    railScrim?.setAttribute('aria-hidden', 'true');
  }
  syncRailUi();
}

/* ---------- 右栏：书籍详情 ---------- */
function publishRailDetail(book, { activate = false } = {}) {
  if (!book || typeof book !== 'object') return;
  shell.railBook = { ...book };
  renderRailDetail();
  if (activate && railIsWide()) {
    setRailPane('detail');
    if (document.documentElement.dataset.rail === 'closed') {
      document.documentElement.dataset.rail = 'open';
      saveRailPref('open');
      syncRailUi();
    }
  }
}
function updateRailDetailExtra(book, details) {
  if (!shell.railBook || !book || shell.railBook.url !== book.url) return;
  shell.railBook = {
    ...shell.railBook,
    publisher: details?.publisher || shell.railBook.publisher,
    isbn: details?.isbn || shell.railBook.isbn,
    description: details?.description || shell.railBook.description,
  };
  renderRailDetail();
}
function renderRailDetail() {
  const host = $('#rail-detail');
  if (!host) return;
  const book = shell.railBook;
  if (!book) {
    host.innerHTML = `<div class="rail-empty rail-detail-empty">
      <svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/icons.svg#bookopen"></use></svg>
      <p>点击搜索结果或推荐中的书籍，这里会显示详情与快捷操作。</p>
      <div class="rail-empty-actions"><button type="button" class="button small" data-rail-open-search>打开搜索</button></div>
    </div>`;
    return;
  }
  const cover = coverUrl(book.cover);
  const tags = [book.format, languages[book.language] || book.language, book.year]
    .filter(Boolean)
    .map(value => `<span class="format-tag" data-format="${escapeHtml(value)}">${escapeHtml(value)}</span>`)
    .join('');
  const meta = [book.size, book.publisher, book.isbn ? 'ISBN ' + book.isbn : ''].filter(Boolean).map(escapeHtml).join(' · ');
  const url = coverUrl(book.url);
  host.innerHTML = `<div class="rail-book">
      <div class="rail-cover">
        ${cover ? `<img src="${escapeHtml(cover)}" alt="" referrerpolicy="no-referrer">` : ''}
        <span class="rail-cover-fallback">${escapeHtml(book.title || '暂无封面')}</span>
      </div>
      <div class="rail-book-info">
        <h3>${escapeHtml(book.title || '未命名书籍')}</h3>
        <p class="rail-author">${escapeHtml(book.author || '作者未知')}</p>
        ${tags ? `<div class="rail-tags">${tags}</div>` : ''}
        ${meta ? `<p class="rail-meta">${meta}</p>` : ''}
      </div>
    </div>
    ${book.description ? `<p class="rail-desc">${escapeHtml(book.description)}</p>` : ''}
    <div class="rail-actions">
      <button type="button" class="button primary" data-rail-download>${icon('download')}加入下载队列</button>
      ${url ? `<a class="button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">查看原网站 ↗</a>` : ''}
    </div>`;
  const image = host.querySelector('.rail-cover img');
  if (image) {
    const dropFallback = () => host.querySelector('.rail-cover-fallback')?.remove();
    image.addEventListener('load', dropFallback, { once: true });
    image.addEventListener('error', () => image.remove(), { once: true });
    if (image.complete && image.naturalWidth) dropFallback();
  }
  host.querySelector('[data-rail-download]')?.addEventListener('click', event => {
    const button = event.currentTarget;
    const target = shell.railBook;
    if (!target) return;
    void task(button, async () => {
      const result = await api('queue/add', { books: [target] });
      toast(workflowResultText('search-ready', result) || '已加入下载队列');
      await refresh();
      if (railIsWide()) setRailPane('queue');
    });
  });
}

/* ---------- 右栏：队列 ---------- */
function jobPercent(job) {
  const percent = job?.progress?.percent;
  return Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
}
function updateQueueRing(queue) {
  const ring = $('#queue-ring');
  if (!ring) return;
  const running = queue.jobs.filter(job => job.status === 'running');
  const queued = queue.jobs.filter(job => job.status === 'queued');
  if (!running.length && !queued.length) {
    ring.hidden = true;
    ring.style.setProperty('--ring', '0');
    return;
  }
  const percents = running.map(jobPercent).filter(value => value !== null);
  const average = percents.length ? percents.reduce((sum, value) => sum + value, 0) / percents.length : 0;
  ring.hidden = false;
  ring.style.setProperty('--ring', average.toFixed(0));
}
function renderRailQueue(queue) {
  const host = $('#rail-queue');
  if (!host) return;
  const jobs = queue?.jobs || [];
  const running = jobs.filter(job => job.status === 'running');
  const queued = jobs.filter(job => job.status === 'queued');
  const active = [...running, ...queued];
  const foot = $('#rail-foot');
  const toggle = $('#rail-queue-toggle');
  if (foot) foot.hidden = active.length === 0;
  if (toggle) {
    const canHold = queue?.autoPause?.kind === 'quota' && !queue.autoPause.manual && queue.quotaRecovery?.enabled;
    toggle.textContent = queue?.paused ? (canHold ? '保持暂停' : '继续全部') : '暂停全部';
    toggle.disabled = Boolean(queue?.paused && !running.length && !canHold);
  }
  const signature = JSON.stringify(active.map(job => [job.id, job.book?.title, job.filename, job.status, jobPercent(job)]));
  if (signature === shell.railQueueSignature) return;
  shell.railQueueSignature = signature;
  if (!active.length) {
    host.innerHTML = `<div class="rail-empty">
      <svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/icons.svg#download"></use></svg>
      <p>${queue?.paused ? '下载队列已暂停，暂无进行中的任务。' : '当前没有进行中的下载任务。'}<br>搜索书籍或导入书单后，任务会出现在这里。</p>
      <div class="rail-empty-actions"><button type="button" class="button small" data-rail-open-search>打开搜索</button></div>
    </div>`;
    return;
  }
  const rows = active.slice(0, 6).map((job, index) => {
    const percent = jobPercent(job);
    const runningNow = job.status === 'running';
    const displayPercent = percent === null ? null : Math.round(percent);
    const label = runningNow
      ? (displayPercent === null ? (job.message || '下载中…') : `下载中 · ${displayPercent}%`)
      : (queue.paused ? '队列已暂停' : '等待中');
    return `<div class="rail-job" data-rail-job="${escapeHtml(job.id)}" data-percent="${percent ?? 0}">
      <div class="rail-job-top">
        <span class="rail-job-title" title="${escapeHtml(job.filename || job.book?.title || '')}">${escapeHtml(job.book?.title || job.filename || '下载任务')}</span>
        <span class="rail-job-percent${runningNow ? '' : ' wait'}">${runningNow ? (displayPercent === null ? '…' : displayPercent + '%') : '等待'}</span>
      </div>
      <div class="rail-bar"><i></i></div>
      <div class="rail-job-actions">
        <span class="rail-job-status">${escapeHtml(label)}</span>
        <button type="button" class="text-button" data-rail-job-cancel="${escapeHtml(job.id)}">取消</button>
      </div>
    </div>`;
  }).join('');
  const more = active.length > 6
    ? `<p class="rail-more">另有 ${active.length - 6} 个任务，<button type="button" class="text-button" data-rail-open-queue>打开下载管理</button>查看全部。</p>`
    : '';
  host.innerHTML = rows + more;
  host.querySelectorAll('.rail-job').forEach((row, index) => {
    row.style.animationDelay = Math.min(index, 6) * 30 + 'ms';
    const bar = row.querySelector('.rail-bar > i');
    const percent = Number(row.dataset.percent);
    if (bar) bar.style.width = (Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0) + '%';
  });
}
function shellUpdateProgress(updates) {
  if (!Array.isArray(updates) || !updates.length) return;
  const queue = shell.lastQueue;
  for (const update of updates) {
    const row = document.querySelector(`.rail-job[data-rail-job="${CSS.escape(update.id)}"]`);
    const percent = Number.isFinite(update.progress?.percent) ? Math.max(0, Math.min(100, Math.round(update.progress.percent))) : null;
    if (queue) {
      const job = queue.jobs.find(item => item.id === update.id);
      if (job) Object.assign(job, { message: update.message, progress: update.progress });
    }
    if (row && percent !== null) {
      const bar = row.querySelector('.rail-bar > i');
      const label = row.querySelector('.rail-job-percent');
      const status = row.querySelector('.rail-job-status');
      if (bar) bar.style.width = percent + '%';
      if (label) { label.classList.remove('wait'); label.textContent = percent + '%'; }
      if (status) status.textContent = `下载中 · ${percent}%`;
    }
  }
  if (queue) updateQueueRing(queue);
}
function shellRenderQueue(queue) {
  if (!queue) return;
  shell.lastQueue = queue;
  const running = queue.jobs.filter(job => job.status === 'running');
  const queued = queue.jobs.filter(job => job.status === 'queued');
  const active = running.length + queued.length;
  const badge = $('#queue-badge');
  if (badge) {
    const wasHidden = badge.hidden;
    const previous = badge.textContent;
    badge.textContent = String(active);
    badge.hidden = active === 0;
    if (active > 0 && (wasHidden || previous !== String(active))) bumpClass(badge, 'bump');
  }
  const railCount = $('#rail-queue-count');
  if (railCount) {
    const previous = railCount.textContent;
    railCount.textContent = String(active);
    railCount.hidden = active === 0;
    if (active > 0 && previous !== String(active)) bumpClass(railCount, 'bump');
  }
  renderRailQueue(queue);
  updateQueueRing(queue);
  noteQuotaAfterQueue(queue);
  renderDeskSummary();
  shellUpdatePipeline();
}

/* ---------- 额度自动刷新（下载完成 / 额度暂停后） ---------- */
let quotaRefreshTimer = null;
function noteQuotaAfterQueue(queue) {
  if (!queue) return;
  const completed = (queue.jobs || []).filter(job => job.status === 'completed').length;
  const quotaPaused = queue.autoPause?.kind === 'quota';
  if (shell.completedSeen === undefined) {
    shell.completedSeen = completed;
    shell.quotaPausedSeen = quotaPaused;
    return;
  }
  const usedMore = completed > shell.completedSeen;
  const newlyPaused = quotaPaused && !shell.quotaPausedSeen;
  shell.completedSeen = completed;
  shell.quotaPausedSeen = quotaPaused;
  if (!usedMore && !newlyPaused) return;
  if (!state.app || state.app.demo || serviceConnected === false) return;
  if (!['logged-in', 'saved'].includes(sessionStatus)) return;
  shell.quotaStale = true;
  renderDeskSummary();
  shellRenderAccount();
  clearTimeout(quotaRefreshTimer);
  quotaRefreshTimer = setTimeout(() => { void refreshQuotaAfterWork(); }, newlyPaused ? 300 : 1500);
}
async function refreshQuotaAfterWork() {
  if (!state.app || state.app.demo || serviceConnected === false) return;
  if (!['logged-in', 'saved'].includes(sessionStatus)) return;
  if (Date.now() - shell.lastQuotaRefreshAt < 5000) return;
  shell.lastQuotaRefreshAt = Date.now();
  try {
    const result = await api('quota/check', {}, AbortSignal.timeout(30_000));
    renderQuotaResult(result);
  } catch {
    shell.quotaStale = false;
    renderDeskSummary();
    shellRenderAccount();
  }
}

/* ---------- 账号胶囊 / 额度 ---------- */
function shellSetQuota(result) {
  const quota = result?.quota || null;
  shell.quota = quota ? { used: quota.used, limit: quota.limit, available: result.available !== false, at: Date.now() } : null;
  shell.quotaMessage = result?.message || '';
  shell.quotaStale = false;
  const value = $('#rail-quota-value');
  if (value) value.textContent = quota ? `${quota.used} / ${quota.limit}` : (result?.message ? '未读取' : '—');
  renderDeskSummary();
  shellRenderAccount();
}
async function readShellQuota(button) {
  await task(button, async () => {
    const result = await api('quota/check', {});
    renderQuotaResult(result);
    if (result.quota) toast(`每日额度：已用 ${result.quota.used} / ${result.quota.limit}${result.available === false ? ` · ${result.message}` : ''}`);
    else toast(result.message || '未读取到每日额度', true);
  });
}
function shellRenderAccount() {
  const capsule = $('#account-capsule');
  if (!capsule) return;
  const siteUnverified = Boolean(state.app?.siteTrust) && state.app.siteTrust.usable === false;
  const key = serviceConnected === false ? 'disconnected' : state.app?.demo ? 'demo' : siteUnverified ? 'site-unverified' : sessionStatus;
  const { label, tone } = sessionLabels[key] || sessionLabels.unconfirmed;
  capsule.dataset.tone = tone;
  const loggedIn = key === 'logged-in';
  let text = key === 'logged-in' ? '已登录' : label;
  if (loggedIn && shell.quota) text = `已登录 · ${shell.quota.used}/${shell.quota.limit}`;
  const textEl = $('#account-capsule-text');
  const changed = textEl && textEl.textContent !== text;
  if (textEl) textEl.textContent = text;
  if (changed && loggedIn) bumpClass(capsule, 'is-updated');
  capsule.title = `${key === 'logged-in' ? '已登录' : label} · 点击查看账号与额度设置`;
  if (key === 'logged-in') capsule.dataset.tone = 'ok';
  renderDeskSummary();
}

/* ---------- 书桌摘要（为您推荐顶部） ---------- */
const deskSummaryEl = $('#desk-summary');
const deskSummaryToggle = $('#desk-summary-toggle');
const DESK_SUMMARY_EXPANDED_KEY = 'booknest.deskSummaryExpanded';
function setDeskSummaryExpanded(expanded, persist = true) {
  deskSummaryEl?.classList.toggle('is-expanded', Boolean(expanded));
  deskSummaryToggle?.setAttribute('aria-expanded', String(Boolean(expanded)));
  if (persist) {
    try { localStorage.setItem(DESK_SUMMARY_EXPANDED_KEY, expanded ? '1' : '0'); } catch { /* ignore */ }
  }
}
try { setDeskSummaryExpanded(localStorage.getItem(DESK_SUMMARY_EXPANDED_KEY) === '1', false); } catch { /* ignore */ }
deskSummaryToggle?.addEventListener('click', () => {
  setDeskSummaryExpanded(deskSummaryToggle.getAttribute('aria-expanded') !== 'true');
});

function renderDeskSummary() {
  const queue = state.app?.queue;
  const count = status => (queue ? queueStatusCount(queue, status) : 0);
  const queueValue = $('#desk-queue-value');
  if (queueValue) {
    const running = count('running'), queued = count('queued'), completed = count('completed');
    const sub = $('#desk-queue-sub');
    if (!queue || running + queued === 0) {
      queueValue.textContent = queue?.paused ? '队列已暂停' : '队列空闲';
      if (sub) sub.textContent = queue?.paused ? '可在下载管理中继续全部下载' : (completed ? `累计完成 ${completed} 本` : '没有进行中的下载任务');
    } else {
      queueValue.textContent = queue.paused ? `已暂停 · ${running + queued} 个任务` : `下载中 ${running} · 等待 ${queued}`;
      if (sub) sub.textContent = `累计完成 ${completed} 本${queue.autoPause ? ' · 队列已自动暂停' : ''}`;
    }
  }
  const quotaValue = $('#desk-quota-value');
  if (quotaValue) {
    const sub = $('#desk-quota-sub');
    if (shell.quota) {
      quotaValue.textContent = `${shell.quota.used} / ${shell.quota.limit}`;
      if (sub) sub.textContent = shell.quotaStale ? '额度可能已变化 · 正在刷新…' : (shell.quota.available ? '今日已用 / 每日上限' : (shell.quotaMessage || '已用 / 上限'));
    } else {
      const account = state.app?.account;
      const logged = sessionStatus === 'logged-in' || sessionStatus === 'saved';
      quotaValue.textContent = state.app?.demo ? '演示模式' : (logged ? '点击读取' : (account?.bound ? '待登录' : '登录后读取'));
      if (sub) sub.textContent = logged ? '每日下载额度，点击立即读取' : (state.app?.demo ? '演示数据不消耗真实额度' : '在「设置 → 账号与站点」绑定账号');
    }
  }
  const libraryValue = $('#desk-library-value');
  if (libraryValue) {
    const sub = $('#desk-library-sub');
    if (shell.library.total !== null) {
      libraryValue.textContent = `${shell.library.total} 本`;
      if (sub) sub.textContent = shell.library.latest ? `最近：${shell.library.latest}` : (shell.library.total > 0 ? '本地藏书、转换与导出' : '书库为空，下载或导入后会显示');
    }
  }
  const continueValue = $('#desk-continue-value');
  if (continueValue) {
    const chip = continueValue.closest('.desk-chip');
    const sub = $('#desk-continue-sub');
    const item = shell.continueReading.item;
    if (item?.book) {
      const percent = Math.max(1, Math.round((item.percent || 0) * 100));
      const statusLabel = item.status === 'done' ? '已读' : item.status === 'reading' ? '阅读中' : '未读';
      continueValue.textContent = item.book.title;
      if (sub) sub.textContent = `${statusLabel} · ${percent}% · 点击继续`;
      if (chip) chip.dataset.hasBook = 'true';
    } else {
      continueValue.textContent = '还没有在读的书';
      if (sub) sub.textContent = '双击书库中的书即可开始阅读';
      if (chip) chip.dataset.hasBook = 'false';
    }
  }
  const brief = $('#desk-summary-brief');
  if (brief) {
    const queueText = $('#desk-queue-value')?.textContent || '队列空闲';
    const quotaText = $('#desk-quota-value')?.textContent || '未读取';
    const libraryText = $('#desk-library-value')?.textContent || '—';
    const item = shell.continueReading.item;
    const parts = [
      queueText,
      quotaText === '点击读取' || quotaText === '待登录' ? '额度未读取' : `额度 ${quotaText}`,
      libraryText === '我的书库' ? '书库 —' : `书库 ${libraryText}`,
    ];
    if (item?.book?.title) parts.push(`在读 ${item.book.title}`);
    brief.textContent = parts.join(' · ');
  }
}

/* ---------- 流水线条 ---------- */
function shellUpdatePipeline() {
  const root = $('#pipeline');
  if (!root) return;
  root.querySelectorAll('.pipeline-stage.is-current').forEach(el => el.classList.remove('is-current'));
  const setStage = (name, { count = null, active = false, done = false, text = null } = {}) => {
    const button = root.querySelector(`[data-pipeline="${name}"]`);
    if (!button) return;
    const badge = button.querySelector('b');
    if (badge) {
      const next = text !== null ? text : (count !== null && count > 0 ? String(count) : '');
      const changed = badge.textContent !== next;
      badge.textContent = next;
      badge.hidden = next === '';
      if (changed && next !== '') bumpClass(button, 'is-bumped');
    }
    button.dataset.active = String(Boolean(active));
    if (done) button.dataset.tone = 'done'; else delete button.dataset.tone;
  };
  const results = Array.isArray(state.books) ? state.books.length : 0;
  setStage('search', { count: results, active: results > 0 });
  const matching = state.app?.matching;
  setStage('matching', { active: Boolean(matching?.running), text: matching?.running ? '…' : null });
  const queue = state.app?.queue;
  const pending = queue ? queueStatusCount(queue, 'running') + queueStatusCount(queue, 'queued') : 0;
  setStage('queue', { count: pending, active: pending > 0 });
  setStage('library', { count: shell.library.total || 0, done: (shell.library.total || 0) > 0 });
  setStage('processing', { count: shell.conversions.active || 0, active: (shell.conversions.active || 0) > 0 });
  setStage('sync', { count: shell.webdav.active || 0, active: (shell.webdav.active || 0) > 0 });
  const stageName = shell.view === 'booklists' ? 'search'
    : shell.view === 'booklist' ? 'matching'
    : shell.view === 'settings' ? 'sync'
    : shell.view === 'queue' ? 'queue'
    : shell.view === 'library' ? 'library'
    : shell.view === 'search' ? 'search' : null;
  const current = stageName && root.querySelector(`[data-pipeline="${stageName}"]`);
  if (current) current.classList.add('is-current');
}

/* ---------- 壳层汇总数据（书库 / 转换 / WebDAV） ---------- */
async function refreshShellSummaries(force = false) {
  if (!state.app) return;
  const now = Date.now();
  const requests = [];
  if (force || now - shell.library.at > 8000) {
    shell.library.at = now;
    requests.push(api('library?page=1', undefined, AbortSignal.timeout(8000)).then(result => {
      const items = Array.isArray(result.items) ? result.items : [];
      shell.library.total = Number.isFinite(result.total) ? result.total : items.length;
      shell.library.latest = items[0]?.title || '';
    }).catch(() => {}));
  }
  if (force || now - shell.continueReading.at > 5000) {
    shell.continueReading.at = now;
    requests.push(api('reader/recent?limit=1', undefined, AbortSignal.timeout(8000)).then(result => {
      shell.continueReading.item = Array.isArray(result.items) ? result.items[0] || null : null;
      shell.continueReading.loaded = true;
    }).catch(() => {}));
  }
  if (force || now - shell.conversions.at > 8000) {
    shell.conversions.at = now;
    requests.push(api('conversions', undefined, AbortSignal.timeout(8000)).then(result => {
      const list = Array.isArray(result.jobs) ? result.jobs : [];
      shell.conversions.active = list.filter(job => ['queued', 'running'].includes(job.status)).length;
    }).catch(() => {}));
  }
  if (force || now - shell.webdav.at > 8000) {
    shell.webdav.at = now;
    requests.push(api('webdav', undefined, AbortSignal.timeout(8000)).then(result => {
      const list = Array.isArray(result.jobs) ? result.jobs : [];
      shell.webdav.configured = Boolean(result.settings);
      shell.webdav.warning = result.warning || '';
      shell.webdav.active = list.filter(job => ['queued', 'running'].includes(job.status)).length;
    }).catch(() => {}));
  }
  if (force || now - shell.ai.at > 15000) {
    shell.ai.at = now;
    requests.push(api('ai', undefined, AbortSignal.timeout(8000)).then(result => {
      shell.ai.available = Boolean(result.available);
      shell.ai.configured = Boolean(result.configured);
      shell.ai.model = result.model || '';
      shell.ai.loaded = true;
    }).catch(() => {}));
    requests.push(api('mcp', undefined, AbortSignal.timeout(8000)).then(result => {
      shell.ai.mcpEnabled = Boolean(result.enabled || result.ready);
    }).catch(() => {}));
  }
  if (!requests.length) return;
  await Promise.all(requests);
  renderDeskSummary();
  shellUpdatePipeline();
  updateSettingsHubMeta();
}
function scheduleShellSummaries(delay = 350) {
  clearTimeout(shellSummaryTimer);
  shellSummaryTimer = setTimeout(() => void refreshShellSummaries(), delay);
}

function shellOnState() {
  shellRenderAccount();
  renderDeskSummary();
  shellUpdatePipeline();
  updateSettingsHubMeta();
  void refreshShellSummaries();
}
function shellOnViewChange(name) {
  shell.view = name;
  document.body.dataset.view = name;
  const title = $('#topbar-title');
  if (title) title.textContent = VIEW_TITLES[name] || 'BookNest';
  document.title = `${VIEW_TITLES[name] || 'BookNest'} · BookNest`;
  shellUpdatePipeline();
  if (name === 'recommend') void refreshShellSummaries(true);
  if (name === 'search' || name === 'settings') void refreshShellSummaries(true);
  if (!railIsWide() && railEl?.classList.contains('open')) closeRail();
}

/* ---------- 壳层事件绑定 ---------- */
for (const tab of $$('.rail-tab')) tab.addEventListener('click', () => setRailPane(tab.dataset.railTab));
$('#rail-close')?.addEventListener('click', closeRail);
railScrim?.addEventListener('click', closeRail);
$('#queue-drawer-btn')?.addEventListener('click', () => {
  if (!railIsWide() && railEl.classList.contains('open') && shell.railPane === 'queue') { closeRail(); return; }
  openRail('queue');
});
$('#rail-toggle')?.addEventListener('click', () => {
  if (document.documentElement.dataset.rail === 'closed') openRail(); else closeRail();
});
$('#rail-open-queue')?.addEventListener('click', () => { view('queue'); if (!railIsWide()) closeRail(); });
$('#taskRail')?.addEventListener('click', event => {
  if (!event.target.closest?.('[data-rail-open-search]')) return;
  view('search');
  if (!railIsWide()) closeRail();
  setTimeout(() => $('#query')?.focus(), 0);
});
$('#rail-queue')?.addEventListener('click', event => {
  const more = event.target.closest('[data-rail-open-queue]');
  if (more) { view('queue'); if (!railIsWide()) closeRail(); return; }
  const button = event.target.closest('[data-rail-job-cancel]');
  if (!button) return;
  void task(button, async () => {
    await api('queue/action', { action: 'cancel', id: button.dataset.railJobCancel });
    toast('已取消本书下载');
    await refresh();
  });
});
$('#rail-queue-toggle')?.addEventListener('click', event => {
  const button = event.currentTarget;
  const queue = shell.lastQueue || state.app?.queue;
  if (!queue) return;
  void task(button, async () => {
    if (queue.paused) {
      if (queue.autoPause && !await confirmAction({
        title: '继续下载队列？',
        message: '队列因下载额度或网站请求限制自动暂停。\n\n现在继续下载吗？若仍受限制，会再次自动暂停。',
        confirmText: '继续下载',
        cancelText: '保持暂停',
      })) return;
      await api('queue/action', { action: 'resume' });
      toast('总队列已开启');
    } else {
      await api('queue/action', { action: 'pause' });
      toast('总队列已暂停');
    }
    await refresh();
  });
});
$('#rail-quota-read')?.addEventListener('click', event => void readShellQuota(event.currentTarget));
$('#pipeline')?.addEventListener('click', event => {
  const button = event.target.closest('[data-pipeline]');
  if (!button) return;
  const stage = button.dataset.pipeline;
  if (stage === 'search') view('search');
  else if (stage === 'matching') view('booklist');
  else if (stage === 'queue') view('queue');
  else if (stage === 'library') view('library');
  else if (stage === 'processing') {
    view('library');
    window.setTimeout(() => $('#open-conversions')?.click(), 60);
  } else if (stage === 'sync') {
    view('settings');
    $('[data-settings="sync-title"]')?.click();
  }
});
$('#desk-summary')?.addEventListener('click', event => {
  const chip = event.target.closest('[data-desk-action]');
  if (!chip) return;
  const action = chip.dataset.deskAction;
  if (action === 'queue') view('queue');
  else if (action === 'quota') void readShellQuota(chip);
  else if (action === 'library') view('library');
  else if (action === 'continue') {
    const item = shell.continueReading.item;
    if (item?.book?.id) window.dispatchEvent(new CustomEvent('booknest:open-reader', { detail: { bookId: item.bookId, trigger: chip } }));
    else view('library');
  }
});
window.addEventListener('booknest:reader-progress', () => {
  shell.continueReading.at = 0;
  scheduleShellSummaries(180);
});
$('#account-capsule')?.addEventListener('click', () => {
  view('settings');
  $('[data-settings="site-settings-title"]')?.click();
  const form = $('#account-form');
  if (form) {
    form.scrollIntoView({ block: 'center' });
    form.classList.remove('is-flash');
    void form.offsetWidth;
    form.classList.add('is-flash');
  }
});
$('#theme-toggle')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  const revision = ++themeRevision;
  applyTheme(next);
  updateSettingsHubMeta();
  themeWrite = themeWrite.then(async () => {
    try {
      const saved = await api('appearance', { theme: next });
      savedTheme = saved.theme;
      if (themeRevision === revision) { applyTheme(savedTheme); updateSettingsHubMeta(); }
    } catch (error) {
      if (themeRevision === revision) {
        applyTheme(savedTheme);
        updateSettingsHubMeta();
        toast(`外观设置未保存：${error.message}`, true);
      }
    }
  });
});
$('#omnibox-form')?.addEventListener('submit', event => {
  event.preventDefault();
  const input = $('#omnibox');
  const query = input.value.trim();
  if (!query) { input.focus(); return; }
  input.value = '';
  input.blur();
  view('search');
  openSearchTab(query);
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    const input = $('#omnibox');
    input?.focus();
    input?.select();
  }
  if (event.key === 'Escape' && railEl?.classList.contains('open') && !document.querySelector('dialog[open]')) closeRail();
});
wideRail.addEventListener('change', () => {
  railEl?.classList.remove('open');
  document.body.classList.remove('rail-drawer-open');
  railScrim?.setAttribute('aria-hidden', 'true');
  syncRailUi();
});
window.addEventListener('library:update', () => { shell.library.at = 0; shell.continueReading.at = 0; scheduleShellSummaries(); });
window.addEventListener('webdav:update', () => { shell.webdav.at = 0; scheduleShellSummaries(); });
window.addEventListener('reader-sync', event => {
  const detail = event.detail || {};
  if (detail.running) return;
  shell.continueReading.at = 0;
  scheduleShellSummaries(200);
  if (detail.localChanged || detail.changed) window.dispatchEvent(new Event('booknest:reader-progress'));
});
let shellTicks = 0;
setInterval(() => {
  if (document.hidden) return;
  shellTicks++;
  if (shellTicks % 7 === 0) void refreshShellSummaries();
}, 1500);

/* 壳层初始状态 */
document.body.dataset.view = 'search';
setRailPane('queue');
renderRailDetail();
renderDeskSummary();
shellUpdatePipeline();
syncRailUi();

let refreshRequest, refreshAgain = false;
function refresh(queueFollowUp = true) {
  if (refreshRequest) {
    if (queueFollowUp) refreshAgain = true;
    return refreshRequest;
  }
  refreshRequest = (async () => {
    do {
      refreshAgain = false;
      await readState();
    } while (refreshAgain);
  })().finally(() => { refreshRequest = null; });
  return refreshRequest;
}
applyLayout(); selection(); await refresh();
const events = new EventSource('/api/events?progress=delta');
events.onopen = () => {
  eventsConnected = true;
  if (!serviceConnected) void refresh();
  window.dispatchEvent(new Event('mcp:activity'));
};
events.onerror = () => {
  eventsConnected = false;
  if (!document.hidden) {
    void refresh(false);
    window.dispatchEvent(new Event('mcp:activity'));
  }
};
events.addEventListener('queue', event => { if (!state.app) return; queueRevision++; state.app.queue = JSON.parse(event.data); renderQueue(state.app.queue); renderWebsiteBooklist(state.app.websiteBooklist); });
events.addEventListener('queue-progress', event => { if (state.app) { queueRevision++; renderProgress(JSON.parse(event.data)); } });
events.addEventListener('completions', event => updateCompletionNotices(JSON.parse(event.data)));
events.addEventListener('library', () => window.dispatchEvent(new Event('library:update')));
events.addEventListener('webdav', event => {
  const job = JSON.parse(event.data);
  window.dispatchEvent(new CustomEvent('webdav:update', { detail: job }));
  if (job.direction === 'upload' && ['failed', 'skipped', 'completed'].includes(job.status)) {
    const result = job.status === 'failed' ? job.message : [job.status === 'skipped' ? '相同文件已跳过' : '上传完成', job.message].filter(Boolean).join(' · ');
    toast('WebDAV · ' + job.name + ' · ' + result, job.status === 'failed');
  }
});
events.addEventListener('reader-sync', event => {
  let detail = {};
  try { detail = JSON.parse(event.data) || {}; } catch { detail = {}; }
  window.dispatchEvent(new CustomEvent('reader-sync', { detail }));
});
events.addEventListener('library-watch', event => {
  let detail = null;
  try { detail = JSON.parse(event.data); } catch { detail = null; }
  if (detail) window.dispatchEvent(new CustomEvent('library-watch:update', { detail }));
});
events.addEventListener('library-import', event => {
  let detail = null;
  try { detail = JSON.parse(event.data); } catch { detail = null; }
  if (detail) window.dispatchEvent(new CustomEvent('library-import:progress', { detail }));
});
events.addEventListener('mcp-activity', () => window.dispatchEvent(new Event('mcp:activity')));
events.addEventListener('booklist', event => { if (state.app) acceptWebsiteBooklist(JSON.parse(event.data)); });
events.addEventListener('booklists-progress', event => window.dispatchEvent(new CustomEvent('themed-booklists:progress', { detail: JSON.parse(event.data) })));
function checkOnReturn() {
  void refresh().then(() => checkAccount({ force: true }));
}
window.addEventListener('focus', checkOnReturn);
events.addEventListener('account-session', checkOnReturn);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkOnReturn(); });
let refreshTicks = 0;
setInterval(() => {
  if (!document.hidden && (!eventsConnected || ++refreshTicks % 7 === 0)) void refresh(false);
}, 1500);

/* ============================================================
   左侧栏折叠（桌面端 ≥901px，可随时展开；偏好写入 localStorage）
   ============================================================ */
const sidebarEl = $('#sidebar');
const sidebarToggle = $('#sidebar-toggle');
const SIDEBAR_KEY = 'booknest.sidebarCollapsed';
let sidebarAnimTimer = null;
function sidebarCollapseActive() {
  return document.documentElement.dataset.sidebar === 'collapsed' && window.innerWidth > 900;
}
function syncSidebarToggle() {
  if (!sidebarEl || !sidebarToggle) return;
  const collapsed = sidebarCollapseActive();
  const stored = document.documentElement.dataset.sidebar === 'collapsed';
  sidebarToggle.setAttribute('aria-expanded', String(!stored));
  sidebarToggle.setAttribute('aria-label', stored ? '展开侧栏' : '收起侧栏');
  sidebarToggle.title = stored ? '展开侧栏' : '收起侧栏';
  sidebarEl.toggleAttribute('inert', collapsed);
  if (collapsed) sidebarEl.setAttribute('aria-hidden', 'true');
  else sidebarEl.removeAttribute('aria-hidden');
}
function setSidebarCollapsed(collapsed, { animate = true } = {}) {
  if (!sidebarEl || !sidebarToggle) return;
  const root = document.documentElement;
  if (animate) {
    root.classList.add('sidebar-animating');
    clearTimeout(sidebarAnimTimer);
    sidebarAnimTimer = setTimeout(() => root.classList.remove('sidebar-animating'), 340);
  }
  if (collapsed) root.dataset.sidebar = 'collapsed';
  else delete root.dataset.sidebar;
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_KEY, '1');
    else localStorage.removeItem(SIDEBAR_KEY);
  } catch { /* ignore */ }
  syncSidebarToggle();
}
if (sidebarToggle && sidebarEl) {
  sidebarToggle.addEventListener('click', () => {
    setSidebarCollapsed(document.documentElement.dataset.sidebar !== 'collapsed');
  });
  window.addEventListener('resize', syncSidebarToggle);
  syncSidebarToggle();
}

/* 浮窗模式（父页面外层手机悬浮窗 + iframe 内嵌手机布局） */
installFloating({ view, refresh, toast });
