import { openWebdavImport, uploadToWebdav } from './webdav.js';
import { sendCalibreBatch, supportsCalibreNoHandoff } from './calibreno-handoff.js';
import { openConversion } from './conversion.js';

const bridge = window.desktopLibrary;
const el = id => document.getElementById('library-' + id);
const all = selector => [...document.querySelectorAll(selector)];
const selected = new Map();
const batch = el('batch');
const importDialog = el('import-dialog');
const actionDialog = el('action-dialog');
const list = document.getElementById('local-library-results');
const filters = all('[data-library-filter]');
let working = false, importing = false, action, selectionRevision = 0, actionItems = null, actionDone = null;

async function post(route, data) {
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '无法完成操作。');
  return result;
}

function report(message, errors = []) {
  el('report').hidden = false;
  el('report-text').textContent = message;
  el('report-errors').replaceChildren(...errors.map(value => {
    const li = document.createElement('li');
    li.textContent = value;
    return li;
  }));
}
el('report-close').onclick = () => { el('report').hidden = true; };

export function libraryFilters() {
  const values = Object.fromEntries(filters.map(input => [input.dataset.libraryFilter, input.value]));
  const count = filters.filter(input => input.dataset.libraryFilter !== 'sort' && input.value).length;
  el('filters-toggle').querySelector('span').textContent = count ? '筛选 · ' + count : '筛选';
  return { ...values, direction: el('direction').value };
}

export function updateLanguages(languages = []) {
  const field = filters.find(input => input.dataset.libraryFilter === 'language');
  const current = field.value;
  if (current && !languages.includes(current)) languages.push(current);
  field.replaceChildren(new Option('全部语言', ''), ...languages.map(value => new Option(value, value)));
  field.value = current;
}

function controls() {
  el('select').disabled = working;
  el('selected-count').textContent = '已选 ' + selected.size + ' 本';
  for (const item of all('[data-batch-book]')) {
    item.disabled = working || (!selected.size && !['page', 'all'].includes(item.dataset.batchBook));
  }
  for (const card of list.querySelectorAll('[data-library-id]')) {
    const check = card.querySelector('.library-choice input');
    if (!check) continue;
    check.disabled = working;
    check.checked = selected.has(card.dataset.libraryId);
    card.toggleAttribute('data-chosen', check.checked);
  }
}

export function clearSelection() {
  selectionRevision++;
  selected.clear();
  controls();
}

export function renderChoices(books) {
  list.toggleAttribute('data-selecting', !batch.hidden);
  if (batch.hidden) return;
  const byId = new Map(books.map(book => [book.id, book]));
  for (const card of list.querySelectorAll('[data-library-id]')) {
    const book = byId.get(card.dataset.libraryId);
    const label = document.createElement('label');
    label.className = 'library-choice';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', '选择《' + book.title + '》');
    check.onchange = () => {
      if (check.checked) selected.set(book.id, book);
      else selected.delete(book.id);
      controls();
    };
    label.append(check);
    card.prepend(label);
    card.querySelector('.library-cover-open').onclick = event => { event.stopPropagation(); check.click(); };
  }
  controls();
}

function configureAction(kind) {
  action = kind;
  actionItems = null;
  actionDone = null;
  const converting = kind === 'convert', exporting = kind === 'export';
  el('action-heading').textContent = (converting ? '批量转换' : exporting ? '批量导出' : '移出书库') + ' · ' + selected.size + ' 本';
  el('action-description').textContent = converting
    ? '仅处理支持目标格式的书籍。PDF 使用本地规则和自动识别。'
    : exporting ? '支持 EPUB、TXT、FB2 和已有完整逐页结果的 PDF。每本书单独导出。'
      : '默认只移出书库，保留磁盘文件、云端副本和下载记录。';
  el('target-wrap').hidden = !converting;
  el('export-formats').hidden = !exporting;
  el('trash-wrap').hidden = kind !== 'remove' || !bridge?.trashLibraryBooks || selected.size > 50;
  el('trash').checked = false;
  if (converting) {
    const epub = [...selected.values()].some(book => book.format === 'EPUB');
    const targets = [...selected.values()].some(book => !['EPUB', 'DJVU'].includes(book.format)) ? ['EPUB'] : [];
    if (epub) targets.push('TXT', 'PDF', 'AZW3');
    if (!targets.length) throw new Error('所选文件暂不支持转换。');
    el('target').replaceChildren(...targets.map(name => new Option(name, name)));
  }
  el('action-go').textContent = converting ? '开始转换' : exporting ? '选择导出目录…' : '确认移出';
  actionDialog.showModal();
}

// 单本书的「移出书库…」入口：复用批量操作对话框，明确提示默认只移出记录、可选移入回收站。
export function openRemoveDialog(books, { onDone } = {}) {
  if (!Array.isArray(books) || !books.length) return;
  const items = books.filter(book => book && typeof book.id === 'string').map(book => ({ id: book.id, title: book.title, availability: book.availability }));
  if (!items.length) return;
  action = 'remove';
  actionItems = items;
  actionDone = typeof onDone === 'function' ? onDone : null;
  const missing = items.filter(item => item.availability !== 'available').length;
  const canTrash = Boolean(bridge?.trashLibraryBooks) && items.length <= 50;
  el('action-heading').textContent = '移出书库 · ' + items.length + ' 本';
  el('action-description').textContent = missing
    ? `默认只移出书库，保留磁盘文件、云端副本和下载记录。所选中有 ${missing} 本的文件已不在原位置，勾选回收站时只会移出记录。`
    : '默认只移出书库，保留磁盘文件、云端副本和下载记录。勾选下方选项会在移出同时把磁盘文件移入回收站。';
  el('target-wrap').hidden = true;
  el('export-formats').hidden = true;
  el('trash-wrap').hidden = !canTrash;
  el('trash').checked = false;
  el('action-go').textContent = '确认移出';
  actionDialog.showModal();
}

function parseTagInput(value) {
  const out = [];
  const seen = new Set();
  for (const part of String(value || '').split(/[,，、\n]/)) {
    const tag = part.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 30) break;
  }
  return out;
}

export function openTagEditor(books, { onDone, batch = false } = {}) {
  if (!Array.isArray(books) || !books.length) return;
  const dialog = el('tags-dialog');
  const input = el('tags-input');
  const noticeEl = el('tags-notice');
  const single = !batch && books.length === 1;
  const book = books[0];
  const showNotice = (message, error = false) => {
    noticeEl.textContent = message || '';
    noticeEl.hidden = !message;
    noticeEl.classList.toggle('danger', error);
  };
  el('tags-heading').textContent = single ? `编辑《${book.title}》的标签` : `为 ${books.length} 本书编辑标签`;
  el('tags-description').textContent = single
    ? '多个标签用逗号分隔；留空可清除全部标签。'
    : '输入要添加或移除的标签（逗号分隔），最多 30 个。';
  input.value = single ? (book.reading?.tags || []).join('，') : '';
  input.placeholder = single ? '例如：哲学，待读，2026' : '例如：哲学，待读';
  el('tags-save').hidden = !single;
  el('tags-add').hidden = single;
  el('tags-remove').hidden = single;
  showNotice('');
  if (dialog.open) dialog.close();

  const buttons = [el('tags-save'), el('tags-add'), el('tags-remove'), el('tags-cancel')];
  for (const button of buttons) button.disabled = false;
  const setBusy = busy => { for (const button of buttons) button.disabled = busy; };
  const submit = async mode => {
    const tags = parseTagInput(input.value);
    if (mode !== 'replace' && !tags.length) {
      showNotice('请填写要添加或移除的标签。', true);
      input.focus();
      return;
    }
    const payload = { ids: books.map(item => item.id) };
    if (mode === 'replace') payload.tags = tags;
    else payload[mode] = tags;
    setBusy(true);
    showNotice('');
    try {
      await post('library/tags', payload);
      dialog.close();
      const message = single
        ? (tags.length ? `已保存《${book.title}》的标签` : `已清除《${book.title}》的标签`)
        : (mode === 'add' ? `已为 ${books.length} 本书添加标签` : `已从 ${books.length} 本书移除标签`);
      onDone?.(message);
    } catch (error) {
      showNotice(error.message || '无法保存标签', true);
      setBusy(false);
    }
  };
  el('tags-cancel').onclick = () => dialog.close();
  el('tags-save').onclick = () => { void submit('replace'); };
  el('tags-add').onclick = () => { void submit('add'); };
  el('tags-remove').onclick = () => { void submit('remove'); };
  dialog.showModal();
  setTimeout(() => input.focus(), 0);
}

function setupImport(reload) {
  const importPathInput = el('import-path-input');
  const importPathWatch = el('import-path-watch');
  const importFilesInput = el('import-files');
  const importFolderInput = el('import-folder');
  let importController = null;

  function progressText(update) {
    if (!update) return '';
    if (update.phase === 'upload') return `正在上传 ${update.current} / ${update.total} · ${update.filename}`;
    if (update.phase === 'scan') return '正在扫描 · 找到 ' + update.total + ' 本';
    if (update.phase === 'check') return '正在检查书库中已有文件…';
    if (update.phase === 'import') {
      return update.filename && update.total
        ? `正在导入 ${update.current} / ${update.total} · ${update.filename}`
        : '正在加入书库…';
    }
    return '';
  }

  function showProgress(update) {
    const text = progressText(update);
    if (text) el('import-progress').textContent = text;
  }

  function finishImport(result) {
    const counts = ['新增 ' + result.added + ' 本', '跳过重复 ' + result.duplicate + ' 本', '失败 ' + result.failed + ' 项'];
    if (result.relinked) counts.push('重新关联 ' + result.relinked + ' 本（文件位置已更新）');
    if (result.related) counts.push(result.related + ' 本有相近版本，请在详情中核对');
    if (result.watch) counts.push('已标记为监视目录');
    if (result.watchError) counts.push('监视目录未标记：' + result.watchError);
    report((result.cancelled ? '已停止 · ' : '') + counts.join(' · '),
      (result.errors || []).map(item => item.filename + ' · ' + item.reason));
  }

  function beginImport(label = '等待选择…') {
    importing = true;
    el('import-options').hidden = true;
    el('import-progress').hidden = false;
    el('import-progress').textContent = label;
    el('import-close').disabled = false;
    el('import-close').textContent = '停止导入';
  }

  function endImport() {
    importing = false;
    importController = null;
    el('import-close').disabled = false;
    el('import-close').textContent = '关闭';
    el('import-options').hidden = false;
    el('import-progress').hidden = true;
    if (importDialog.open) importDialog.close();
  }

  function randomBatchId() {
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  async function discardBatch(batch) {
    try {
      await fetch('/api/library/import-discard', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: JSON.stringify({ batch }),
      });
    } catch { /* 退出时服务端会清理临时目录 */ }
  }

  async function cancelImport() {
    el('import-close').disabled = true;
    if (typeof bridge?.cancelLibraryImport === 'function') {
      void bridge.cancelLibraryImport();
      return;
    }
    importController?.abort();
    try {
      await fetch('/api/library/import-cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' }, body: '{}',
      });
    } catch { /* ignore */ }
  }

  async function uploadAndImport(files, kind) {
    if (importing) return;
    const supported = files.filter(file => /\.(epub|pdf|txt|fb2|mobi|azw3|djvu|djv)$/i.test(file.name) && file.size > 0);
    if (!supported.length) {
      report('所选内容中没有可导入的电子书文件（EPUB、PDF、TXT、FB2、MOBI、AZW3、DJVU）。');
      return;
    }
    if (supported.length > 500) {
      report('单次最多导入 500 个文件，请分批选择。');
      return;
    }
    beginImport('正在准备上传…');
    const controller = importController = new AbortController();
    const batch = randomBatchId();
    let committing = false;
    try {
      for (const [index, file] of supported.entries()) {
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const name = kind === 'folder' && file.webkitRelativePath ? file.webkitRelativePath : file.name;
        showProgress({ phase: 'upload', current: index + 1, total: supported.length, filename: file.name });
        const response = await fetch('/api/library/import-upload?' + new URLSearchParams({ batch, name }), {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Local-Client': '1' }, body: file, signal: controller.signal,
        });
        let data = null;
        try { data = await response.json(); } catch { data = null; }
        if (!response.ok) throw new Error(data?.error || '上传失败');
      }
      committing = true;
      el('import-progress').textContent = '正在加入书库…';
      const response = await fetch('/api/library/import-commit', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
        body: JSON.stringify({ batch, mode: 'copy' }), signal: controller.signal,
      });
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok || !data) throw new Error(data?.error || '导入失败');
      finishImport(data);
      await reload(1);
    } catch (error) {
      if (!committing) void discardBatch(batch);
      if (error?.name === 'AbortError' || controller.signal.aborted) report('已停止导入');
      else report(error?.message || '导入失败');
    } finally {
      endImport();
    }
  }

  async function importFromPath() {
    if (importing) return;
    const folder = importPathInput?.value.trim() || '';
    if (!folder) {
      report('请填写本机文件夹或书籍的绝对路径。');
      importPathInput?.focus();
      return;
    }
    const watch = importPathWatch?.checked === true;
    const mode = importDialog.querySelector('input[name="library-mode"]:checked')?.value === 'link' ? 'link' : 'copy';
    beginImport('正在读取本机路径…');
    try {
      const response = await fetch('/api/library/import-paths', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
        body: JSON.stringify({ roots: [folder], mode, watch }),
      });
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok || !data) throw new Error(data?.error || '导入失败');
      finishImport(data);
      await reload(1);
    } catch (error) {
      report(error?.message || '导入失败');
    } finally {
      endImport();
    }
  }

  el('import').onclick = () => importDialog.showModal();
  el('import-close').onclick = () => {
    if (!importing) return importDialog.close();
    void cancelImport();
  };
  importDialog.oncancel = event => { if (importing) event.preventDefault(); };
  bridge?.onLibraryImportProgress?.(update => { if (importing) showProgress(update); });
  window.addEventListener('library-import:progress', event => {
    if (importing && event.detail) showProgress(event.detail);
  });
  importFilesInput?.addEventListener('change', event => {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (files.length) void uploadAndImport(files, 'files');
  });
  importFolderInput?.addEventListener('change', event => {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (files.length) void uploadAndImport(files, 'folder');
  });
  el('import-path-go')?.addEventListener('click', () => { void importFromPath(); });
  importPathInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); void importFromPath(); }
  });

  for (const button of all('[data-import-kind]')) button.onclick = async () => {
    const kind = button.dataset.importKind;
    if (kind === 'webdav') { importDialog.close(); await openWebdavImport(); return; }
    if (importing) return;
    if (typeof bridge?.importLibraryBooks === 'function') {
      beginImport('等待选择…');
      try {
        const mode = importDialog.querySelector('input[name="library-mode"]:checked').value;
        const result = await bridge.importLibraryBooks(kind, mode);
        if (!result) { endImport(); return; }
        finishImport(result);
        await reload(1);
      } catch (error) { report(error.message); }
      finally { endImport(); }
      return;
    }
    const input = kind === 'folder' ? importFolderInput : importFilesInput;
    if (!input) { report('当前环境不支持选择本地文件。'); return; }
    input.value = '';
    input.click();
  };
}

export function installLibraryTools({ books, criteria, search, reload, render, closeDetails, reset }) {
  setupImport(reload);
  el('direction').onclick = () => {
    const button = el('direction');
    button.value = button.value === 'asc' ? 'desc' : 'asc';
    button.textContent = button.value === 'asc' ? '↑ 升序' : '↓ 降序';
    search();
  };
  for (const input of filters) input.onchange = search;
  el('filters-toggle').onclick = () => {
    el('filters').hidden = !el('filters').hidden;
    el('filters-toggle').setAttribute('aria-expanded', String(!el('filters').hidden));
  };
  el('reset').onclick = () => {
    for (const input of filters) if (input.dataset.libraryFilter !== 'sort') input.value = '';
    reset();
  };
  el('select').onclick = () => {
    closeDetails();
    batch.hidden = !batch.hidden;
    el('select').textContent = batch.hidden ? '多选' : '完成';
    el('select').setAttribute('aria-pressed', String(!batch.hidden));
    clearSelection();
    render();
  };
  el('action-back').onclick = () => { actionDialog.close(); actionItems = null; actionDone = null; };
  el('action-go').onclick = () => { actionDialog.close(); void run(action, true, actionItems); };
  batch.onclick = event => {
    const button = event.target.closest('[data-batch-book]');
    if (button) void run(button.dataset.batchBook);
  };

  async function run(kind, confirmed = false, overrideItems = null) {
    if (working) return;
    if (kind === 'tags') {
      const books = [...selected.values()];
      if (!books.length) return;
      openTagEditor(books, { batch: true, onDone: async message => { report(message); await reload(); } });
      return;
    }
    working = true;
    controls();
    const revision = selectionRevision;
    const items = overrideItems || [...selected.values()];
    const ids = items.map(item => item.id);
    const progress = (book, n) => report('正在发送 ' + n + ' / ' + items.length + ' · ' + book.title);
    try {
      if (kind === 'clear') return clearSelection();
      if (kind === 'page' || kind === 'all') {
        const sources = kind === 'page' ? books() : (await post('library/selection', criteria())).items;
        if (revision === selectionRevision) for (const book of sources) selected.set(book.id, book);
        return;
      }
      if (!items.length) return;
      if (['convert', 'export'].includes(kind) && items.length > 20) throw new Error('转换或导出每批最多选择 20 本。');
      if (kind === 'webdav' && items.length > 50) throw new Error('WebDAV 每批最多选择 50 本。');
      if (['convert', 'export', 'remove'].includes(kind) && !confirmed) return configureAction(kind);
      let results, description;
      if (kind === 'remove') {
        let message, kept = 0;
        if (el('trash').checked && bridge?.trashLibraryBooks) {
          const outcome = await bridge.trashLibraryBooks(ids);
          if (!outcome) return;
          for (const id of outcome.removed) selected.delete(id);
          kept = ids.length - outcome.removed.length;
          const parts = ['已移出书库 ' + outcome.removed.length + ' 本'];
          if (outcome.trashed) parts.push('磁盘文件移入回收站 ' + outcome.trashed + ' 本');
          if (outcome.missing) parts.push(outcome.missing + ' 本的原文件已不在原位置');
          if (kept) parts.push('保留 ' + kept + ' 本');
          message = parts.join(' · ');
        } else {
          const outcome = await post('library/remove', { ids });
          clearSelection();
          message = `已移出 ${outcome.removed} 本，磁盘文件仍保留。`;
        }
        await reload();
        report(message);
        const done = actionDone;
        actionDone = null;
        actionItems = null;
        done?.(message);
        return;
      }
      if (kind === 'webdav') {
        ({ results } = await uploadToWebdav(ids));
        window.dispatchEvent(new Event('library:update'));
        description = '已提交 WebDAV 上传';
      } else if (kind === 'calibreno') {
        results = await sendCalibreBatch(items, progress);
        if (!results) return;
        description = '已交给 CalibreNo';
      } else {
        const options = { ids, format: el('target').value };
        if (kind === 'export') {
          const exportFormats = all('#library-export-formats input:checked').map(input => input.value);
          if (!exportFormats.length) throw new Error('请至少选择一种导出格式。');
          const destination = await bridge.chooseExportDirectory();
          if (!destination) return;
          Object.assign(options, { format: 'EXPORT', destinationId: destination.selectionId, exportFormats });
        }
        ({ results } = await post('conversions/batch', options));
        description = kind === 'export' ? '已提交导出' : '已提交转换';
      }
      const errors = [];
      for (const row of results) {
        if (row.error) errors.push((items.find(item => item.id === row.id)?.title || '') + ' · ' + row.error);
        else selected.delete(row.id);
      }
      report(description + ' ' + (results.length - errors.length) + ' 本 · 未提交 ' + errors.length + ' 本', errors);
      if (results.some(row => row.jobId)) openConversion();
    } catch (error) { report(error.message); }
    finally { working = false; controls(); if (overrideItems) { actionItems = null; actionDone = null; } }
  }
  const available = () => {
    batch.querySelector('[data-batch-book="calibreno"]').hidden = !supportsCalibreNoHandoff('EPUB');
    batch.querySelector('[data-batch-book="export"]').hidden = !bridge?.chooseExportDirectory;
  };
  window.addEventListener('calibreno:availability', available);
  available();
}
