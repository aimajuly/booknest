// 设置 → 诊断与本地数据：书库自动入库目录管理（监视文件夹，新电子书自动入库）
const bridge = window.desktopLibrary;
const settingsView = document.getElementById('view-settings');
const section = document.getElementById('group-diagnostics-title');
const el = id => document.getElementById('library-watch-' + id);
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
let state = null, busy = false;

const visible = () => Boolean(section && settingsView && !section.hidden && !settingsView.hidden);

async function api(body) {
  const options = body ? {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(body),
  } : { signal: AbortSignal.timeout(15_000) };
  const response = await fetch('/api/library/watch', options);
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data) throw new Error(data?.error || '无法读取自动入库设置。');
  return data;
}

function note(message, error = false) {
  const node = el('notice');
  if (!node) return;
  node.textContent = message || '';
  node.hidden = !message;
  node.classList.toggle('danger', error);
}

function syncControls() {
  const disabled = busy || !state?.available;
  for (const id of ['choose', 'scan', 'add', 'mode', 'path']) {
    const node = el(id);
    if (node) node.disabled = disabled;
  }
  for (const button of el('list')?.querySelectorAll('button[data-watch-remove]') || []) button.disabled = busy;
  if (el('choose')) el('choose').hidden = !state?.available;
  if (el('scan')) el('scan').hidden = !state?.available || !(state?.folders?.length);
  if (el('manual-row')) el('manual-row').hidden = Boolean(bridge?.chooseWatchDirectory) || !state?.available;
}

function renderList() {
  const list = el('list');
  if (!list) return;
  const folders = state?.folders || [];
  list.replaceChildren(...folders.map(folder => {
    const li = document.createElement('li');
    li.className = 'library-watch-item';
    const main = document.createElement('div');
    main.className = 'library-watch-item-main';
    const pathNode = document.createElement('strong');
    pathNode.className = 'setting-monospace';
    pathNode.textContent = folder.path;
    const meta = document.createElement('span');
    meta.className = 'setting-description';
    const parts = [folder.mode === 'link' ? '关联原文件' : '复制到书库目录'];
    if (folder.lastScanAt) parts.push('上次扫描 ' + dates.format(new Date(folder.lastScanAt)));
    else parts.push('等待首次扫描');
    if (folder.lastResult) {
      parts.push(`新增 ${folder.lastResult.added} · 跳过重复 ${folder.lastResult.duplicate}${folder.lastResult.failed ? ' · 失败 ' + folder.lastResult.failed : ''}`);
    }
    meta.textContent = parts.join(' · ');
    main.append(pathNode, meta);
    if (folder.lastError) {
      const error = document.createElement('span');
      error.className = 'setting-description danger';
      error.textContent = '上次扫描出错：' + folder.lastError;
      main.append(error);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button';
    remove.dataset.watchRemove = folder.id;
    remove.textContent = '移除';
    li.append(main, remove);
    return li;
  }));
}

function render(next) {
  state = next;
  const available = Boolean(state?.available);
  const folders = state?.folders || [];
  const status = el('status');
  if (status) {
    if (!available) status.textContent = '演示模式不扫描本地目录；真实书库可监视文件夹并自动入库。';
    else if (!folders.length) status.textContent = '尚未添加监视目录。目录内新出现的电子书会自动加入书库，重复内容将跳过。';
    else status.textContent = state.scanning ? '正在扫描监视目录…' : `正在监视 ${folders.length} 个目录，每 6 秒检查一次。`;
  }
  renderList();
  syncControls();
}

async function refresh() {
  if (!visible()) return;
  try { render(await api()); }
  catch (error) { note(error.message, true); }
}

async function run(work) {
  if (busy) return;
  busy = true;
  syncControls();
  note('');
  try {
    render(await work());
  } catch (error) {
    note(error.message || '操作失败', true);
  } finally {
    busy = false;
    syncControls();
  }
}

async function addFolder(folderPath) {
  const mode = el('mode')?.value === 'link' ? 'link' : 'copy';
  await run(() => api({ action: 'add', path: folderPath, mode }));
}

el('choose')?.addEventListener('click', async () => {
  if (controlsDisabled()) return;
  if (typeof bridge?.chooseWatchDirectory === 'function') {
    let folder = '';
    try { folder = await bridge.chooseWatchDirectory(); }
    catch (error) { note(error.message || '无法打开目录选择器', true); return; }
    if (folder) await addFolder(folder);
    return;
  }
  if (el('manual-row')) el('manual-row').hidden = false;
  el('path')?.focus();
});

function controlsDisabled() {
  return busy || !state?.available;
}

el('add')?.addEventListener('click', async () => {
  if (busy || !state?.available) return;
  const folder = el('path')?.value.trim() || '';
  if (!folder) { note('请填写要监视的本机文件夹绝对路径。', true); return; }
  await addFolder(folder);
});

el('scan')?.addEventListener('click', () => { if (!busy && state?.available) void run(() => api({ action: 'scan' })); });

el('list')?.addEventListener('click', event => {
  const button = event.target.closest('[data-watch-remove]');
  if (!button || busy) return;
  void run(() => api({ action: 'remove', id: button.dataset.watchRemove }));
});

window.addEventListener('library-watch:update', event => {
  if (visible() && event.detail) render(event.detail);
});
window.addEventListener('library:update', () => { if (visible() && state) void refresh(); });

if (section && settingsView) {
  const observer = new MutationObserver(() => {
    if (visible()) void refresh();
  });
  for (const node of [settingsView, section]) observer.observe(node, { attributes: true, attributeFilter: ['hidden'] });
  if (visible()) void refresh();
}
