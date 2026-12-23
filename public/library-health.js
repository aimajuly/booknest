// 书库体检：重复/多格式归组、失效文件批量重定位、存储占用与缓存清理。
import { confirmAction } from './confirm-dialog.js';

const dialog = document.getElementById('library-health-dialog');
if (dialog) install();

function install() {
  const $ = id => document.getElementById(id);
  const openButton = $('open-library-health');
  const statusEl = $('library-health-status');
  const cardsEl = $('library-health-cards');
  const storageMeta = $('library-health-storage-meta');
  const formatsEl = $('library-health-formats');
  const cachesEl = $('library-health-caches');
  const clearButton = $('library-health-clear');
  const duplicatesMeta = $('library-health-duplicates-meta');
  const duplicatesEl = $('library-health-duplicates');
  const missingMeta = $('library-health-missing-meta');
  const missingEl = $('library-health-missing');
  const relinkInput = $('library-health-relink-dir');
  const relinkButton = $('library-health-relink');
  const chooseButton = $('library-health-choose');
  const refreshButton = $('library-health-refresh');
  const closeButton = $('library-health-close');
  const bridge = window.desktopLibrary;
  const selectedCaches = new Set();
  let report = null;
  let loading = false;
  let busy = false;

  try { relinkInput.value = localStorage.getItem('booknest.health.relinkDir') || ''; } catch { /* ignore */ }
  if (typeof bridge?.chooseWatchDirectory === 'function') chooseButton.hidden = false;

  function formatBytes(bytes) {
    const value = Math.max(0, Number(bytes) || 0);
    if (value < 1024) return `${value} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = value / 1024;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
    return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
  }

  function setStatus(message, tone = 'info') {
    statusEl.textContent = message || '';
    statusEl.hidden = !message;
    statusEl.classList.toggle('danger', tone === 'danger');
  }

  async function request(route, options = {}) {
    let response;
    try {
      response = await fetch(route, { ...options, headers: { 'X-Local-Client': '1', ...(options.body ? { 'content-type': 'application/json' } : {}) } });
    } catch {
      throw new Error('无法连接本地服务，请确认 BookNest 仍在运行。');
    }
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    return data;
  }

  function syncControls() {
    clearButton.disabled = busy || loading || selectedCaches.size === 0;
    relinkButton.disabled = busy || loading || !report?.missing?.length;
    refreshButton.disabled = busy || loading;
    clearButton.setAttribute('aria-busy', String(busy));
    relinkButton.setAttribute('aria-busy', String(busy));
    for (const input of cachesEl.querySelectorAll('input[data-health-cache]')) {
      const cache = report?.storage?.caches?.find(item => item.id === input.dataset.healthCache);
      input.disabled = busy || loading || !cache || cache.files === 0;
    }
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatTag(format) {
    return make('span', 'format-tag', format || 'FILE');
  }

  function availabilityTag(availability) {
    const ok = availability === 'available';
    return make('span', 'library-health-tag' + (ok ? '' : ' is-warn'), ok ? '可用' : availability === 'missing' ? '文件不存在' : '文件不可读');
  }

  function renderCards() {
    const summary = report.summary;
    const entries = [
      { label: '书籍总数', value: String(summary.total), note: `可用 ${summary.available} 本` },
      {
        label: '重复与多格式', value: String(summary.duplicateGroups),
        note: summary.duplicateGroups ? `涉及 ${summary.duplicateItems} 本 · 同格式重复 ${summary.sameFormatGroups} 组` : '没有重复版本',
      },
      { label: '失效文件', value: String(summary.missing), note: summary.missing ? '可在下方重新关联' : '所有文件可用' },
      { label: '存储占用', value: formatBytes(summary.storageBytes), note: `缓存 ${formatBytes(summary.cacheBytes)}` },
    ];
    cardsEl.replaceChildren(...entries.map(entry => {
      const card = make('div', 'library-health-card');
      card.append(make('em', '', entry.label), make('b', '', entry.value), make('span', '', entry.note));
      return card;
    }));
  }

  function renderStorage() {
    const storage = report.storage;
    storageMeta.textContent = `可用文件 ${storage.files} 本 · 合计 ${formatBytes(storage.totalBytes)}`;
    if (!storage.byFormat.length) {
      formatsEl.replaceChildren(make('p', 'library-health-empty', '书库中还没有可读取的书籍文件。'));
    } else {
      formatsEl.replaceChildren(...storage.byFormat.map(item => {
        const chip = make('span', 'library-health-chip');
        chip.append(formatTag(item.format), make('span', '', `${item.count} 本 · ${formatBytes(item.bytes)}`));
        return chip;
      }));
    }
    const caches = storage.caches || [];
    for (const id of [...selectedCaches]) {
      if (!caches.some(cache => cache.id === id && cache.files > 0)) selectedCaches.delete(id);
    }
    cachesEl.replaceChildren(...caches.map(cache => {
      const row = make('label', 'library-health-cache');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.healthCache = cache.id;
      checkbox.checked = selectedCaches.has(cache.id);
      checkbox.disabled = cache.files === 0 || busy || loading;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedCaches.add(cache.id); else selectedCaches.delete(cache.id);
        syncControls();
      });
      const copy = make('span', 'library-health-cache-copy');
      const title = make('strong', '', `${cache.label} · ${formatBytes(cache.bytes)}`);
      const detail = make('small', '', `${cache.description} 当前 ${cache.files} 个文件。`);
      copy.append(title, detail);
      row.append(checkbox, copy);
      return row;
    }));
  }

  function renderDuplicates() {
    const groups = report.duplicates || [];
    duplicatesMeta.textContent = groups.length
      ? `${groups.length} 组 · 涉及 ${report.summary.duplicateItems} 本；其中同格式重复 ${report.summary.sameFormatGroups} 组`
      : '没有重复版本';
    if (!groups.length) {
      duplicatesEl.replaceChildren(make('p', 'library-health-empty', '没有发现同名书籍的多个版本或多格式副本。'));
      return;
    }
    const shown = groups.slice(0, 50);
    const fragment = document.createDocumentFragment();
    for (const group of shown) {
      const card = make('article', 'library-health-group');
      const head = make('div', 'library-health-group-head');
      const titleWrap = make('div', 'library-health-group-title');
      titleWrap.append(make('strong', '', group.title));
      const subtitle = [group.authors.join(' / '), `${group.count} 个版本`, group.formats.join(' / ')].filter(Boolean).join(' · ');
      titleWrap.append(make('span', '', subtitle));
      const tags = make('div', 'library-health-group-tags');
      tags.append(make('span', 'library-health-tag' + (group.sameFormatDuplicate ? ' is-warn' : ''), group.sameFormatDuplicate ? '同格式重复' : '多格式'));
      if (group.availableCount !== group.count) tags.append(make('span', 'library-health-tag is-warn', `可用 ${group.availableCount}/${group.count}`));
      head.append(titleWrap, tags);
      const list = make('div', 'library-health-items');
      for (const item of group.items) {
        const row = make('div', 'library-health-item');
        row.append(formatTag(item.format), make('strong', '', item.filename || item.title || '未命名文件'));
        const meta = [item.author, item.bytes ? formatBytes(item.bytes) : ''].filter(Boolean).join(' · ');
        if (meta) row.append(make('span', 'library-health-item-meta', meta));
        row.append(availabilityTag(item.availability));
        list.append(row);
      }
      card.append(head, list);
      fragment.append(card);
    }
    if (groups.length > shown.length) fragment.append(make('p', 'library-health-hint', `仅显示前 ${shown.length} 组，共 ${groups.length} 组。`));
    duplicatesEl.replaceChildren(fragment);
  }

  function renderMissing() {
    const missing = report.missing || [];
    missingMeta.textContent = missing.length ? `${missing.length} 本文件不可用` : '所有文件可用';
    if (!missing.length) {
      missingEl.replaceChildren(make('p', 'library-health-empty', '没有失效文件，书库中的书籍文件都可以读取。'));
    } else {
      const shown = missing.slice(0, 100);
      const fragment = document.createDocumentFragment();
      for (const item of shown) {
        const row = make('div', 'library-health-item');
        row.append(formatTag(item.format), make('strong', '', item.title || item.filename || '未命名书籍'));
        const meta = [item.author, item.filename].filter(Boolean).join(' · ');
        if (meta) row.append(make('span', 'library-health-item-meta', meta));
        row.append(availabilityTag(item.availability));
        fragment.append(row);
      }
      if (missing.length > shown.length) fragment.append(make('p', 'library-health-hint', `仅显示前 ${shown.length} 本，共 ${missing.length} 本。`));
      missingEl.replaceChildren(fragment);
    }
  }

  function render() {
    if (!report) return;
    renderCards();
    renderStorage();
    renderDuplicates();
    renderMissing();
    syncControls();
  }

  async function load({ message = '' } = {}) {
    if (loading) return;
    loading = true;
    syncControls();
    setStatus('正在体检书库…');
    try {
      report = await request('/api/library/health');
      render();
      setStatus(message);
    } catch (error) {
      setStatus(error.message || '无法读取书库体检结果', 'danger');
    } finally {
      loading = false;
      syncControls();
    }
  }

  async function clearCaches() {
    if (busy || loading || !report) return;
    const selected = (report.storage.caches || []).filter(cache => selectedCaches.has(cache.id));
    if (!selected.length) return;
    const freed = selected.reduce((sum, cache) => sum + cache.bytes, 0);
    const ok = await confirmAction({
      title: '清理所选缓存？',
      message: `将清理 ${selected.map(cache => cache.label).join('、')}，约释放 ${formatBytes(freed)}。只删除应用生成的缓存，不会删除书籍文件。`,
      confirmText: '清理缓存',
      cancelText: '取消',
    });
    if (!ok) return;
    busy = true;
    syncControls();
    setStatus('正在清理缓存…');
    try {
      const result = await request('/api/library/health/clear-caches', {
        method: 'POST', body: JSON.stringify({ targets: [...selectedCaches] }),
      });
      selectedCaches.clear();
      busy = false;
      await load({ message: `已清理 ${result.cleared.length} 项缓存，释放 ${formatBytes(result.freedBytes)}。` });
    } catch (error) {
      setStatus(error.message || '清理缓存失败', 'danger');
    } finally {
      busy = false;
      syncControls();
    }
  }

  async function relink() {
    if (busy || loading) return;
    const directory = relinkInput.value.trim();
    if (!directory) {
      setStatus('请先填写或选择包含原书籍文件的文件夹。', 'danger');
      relinkInput.focus();
      return;
    }
    busy = true;
    syncControls();
    setStatus('正在扫描文件夹并重新关联…');
    try {
      const result = await request('/api/library/health/relink', { method: 'POST', body: JSON.stringify({ directory }) });
      try { localStorage.setItem('booknest.health.relinkDir', directory); } catch { /* ignore */ }
      const updated = result.updated?.length || 0;
      const unresolved = result.unresolved?.length || 0;
      let message = '';
      if (updated && unresolved) message = `已重新关联 ${updated} 本；仍有 ${unresolved} 本未找到同名文件。`;
      else if (updated) message = `已重新关联 ${updated} 本失效书籍。`;
      else if (unresolved) message = `没有找到可关联的同名文件，仍有 ${unresolved} 本未解决。`;
      else message = '当前没有失效文件需要关联。';
      busy = false;
      await load({ message });
    } catch (error) {
      setStatus(error.message || '重新关联失败', 'danger');
    } finally {
      busy = false;
      syncControls();
    }
  }

  openButton?.addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    selectedCaches.clear();
    setStatus('');
    void load();
  });
  closeButton?.addEventListener('click', () => dialog.close());
  refreshButton?.addEventListener('click', () => { if (!loading && !busy) void load(); });
  clearButton?.addEventListener('click', () => { void clearCaches(); });
  relinkButton?.addEventListener('click', () => { void relink(); });
  relinkInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); relinkButton?.click(); }
  });
  relinkInput?.addEventListener('input', () => { if (statusEl.classList.contains('danger')) setStatus(''); });
  chooseButton?.addEventListener('click', async () => {
    if (typeof bridge?.chooseWatchDirectory !== 'function') return;
    try {
      const folder = await bridge.chooseWatchDirectory();
      if (folder) {
        relinkInput.value = folder;
        setStatus('');
        relinkInput.focus();
      }
    } catch (error) {
      setStatus(error.message || '无法打开文件夹选择器', 'danger');
    }
  });
  dialog.addEventListener('close', () => {
    if (!document.querySelector('dialog[open]')) openButton?.focus({ preventScroll: true });
  });
}
