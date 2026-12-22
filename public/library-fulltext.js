// 书库全文检索：勾选「搜索全文」后按书库查询词检索 EPUB / TXT / FB2 正文，点击结果直接定位到阅读器对应章节。
const form = document.getElementById('local-library-search');
const queryInput = document.getElementById('local-library-query');
const toggle = document.getElementById('library-fulltext-toggle');
const panel = document.getElementById('library-fulltext-panel');
const titleEl = document.getElementById('library-fulltext-title');
const metaEl = document.getElementById('library-fulltext-meta');
const resultsEl = document.getElementById('library-fulltext-results');
const closeButton = document.getElementById('library-fulltext-close');

let controller = null;
let debounceTimer = 0;

function setMeta(message) {
  if (metaEl) metaEl.textContent = message || '';
}

function hidePanel() {
  if (controller) {
    try { controller.abort(); } catch { /* ignore */ }
    controller = null;
  }
  if (panel) panel.hidden = true;
  if (resultsEl) resultsEl.replaceChildren();
  setMeta('');
}

function renderHits(data) {
  if (!resultsEl) return;
  if (!data.hits?.length) {
    const empty = document.createElement('p');
    empty.className = 'library-fulltext-empty';
    empty.textContent = `没有在正文中找到「${data.query}」。PDF 保持原版式，暂不支持全文检索。`;
    resultsEl.replaceChildren(empty);
    return;
  }
  resultsEl.replaceChildren(...data.hits.map(hit => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'library-fulltext-hit';
    const head = document.createElement('strong');
    head.textContent = `《${hit.bookTitle}》 · 第 ${hit.chapter + 1} 章${hit.chapterTitle ? ' · ' + hit.chapterTitle : ''}`;
    const snippet = document.createElement('span');
    if (hit.before) snippet.append((hit.offset > 42 ? '…' : '') + hit.before);
    const mark = document.createElement('mark');
    mark.textContent = hit.match;
    snippet.append(mark);
    if (hit.after) snippet.append(hit.after + (hit.after.length >= 42 ? '…' : ''));
    button.append(head, snippet);
    button.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('booknest:open-reader', {
        detail: { bookId: hit.bookId, location: { chapter: hit.chapter, offset: hit.offset }, trigger: button },
      }));
    });
    return button;
  }));
}

async function runSearch(query) {
  const value = String(query || '').trim();
  if (!value) { hidePanel(); return; }
  if (controller) {
    try { controller.abort(); } catch { /* ignore */ }
  }
  controller = new AbortController();
  if (panel) panel.hidden = false;
  if (titleEl) titleEl.textContent = `全文搜索「${value}」`;
  setMeta('正在检索正文…');
  if (resultsEl) resultsEl.replaceChildren();
  try {
    const response = await fetch(`/api/library/fulltext?q=${encodeURIComponent(value)}&limit=60`, { signal: controller.signal });
    const data = await response.json().catch(() => null);
    if (controller.signal.aborted) return;
    if (!response.ok || !data) throw new Error(data?.error || '全文检索失败');
    setMeta(`找到 ${data.total} 处${data.truncated ? '（仅显示前 60 处）' : ''} · 已检索 ${data.scanned} 本`);
    renderHits(data);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setMeta('');
    const failed = document.createElement('p');
    failed.className = 'library-fulltext-empty';
    failed.textContent = error?.message || '全文检索失败，请稍后重试';
    resultsEl?.replaceChildren(failed);
  }
}

function scheduleSearch() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    if (toggle?.checked) void runSearch(queryInput?.value || '');
  }, 320);
}

toggle?.addEventListener('change', () => {
  if (toggle.checked) {
    if ((queryInput?.value || '').trim()) void runSearch(queryInput.value);
  } else {
    hidePanel();
  }
});
form?.addEventListener('submit', () => {
  if (!toggle?.checked) return;
  clearTimeout(debounceTimer);
  void runSearch(queryInput?.value || '');
});
queryInput?.addEventListener('input', () => {
  if (toggle?.checked) scheduleSearch();
});
closeButton?.addEventListener('click', hidePanel);
