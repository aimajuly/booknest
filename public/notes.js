// 全局笔记与划线：汇总所有书籍的划线/想法，支持搜索、按书/颜色/时间筛选、复制引用与跳回原文。
const view = document.querySelector('#view-notes');
const list = document.querySelector('#notes-list');
const empty = document.querySelector('#notes-empty');
const statusEl = document.querySelector('#notes-status');
const searchInput = document.querySelector('#notes-search');
const colorFilter = document.querySelector('#notes-color-filter');
const bookFilter = document.querySelector('#notes-book-filter');
const sortSelect = document.querySelector('#notes-sort');
const exportFormat = document.querySelector('#notes-export-format-all');
const exportLink = document.querySelector('#notes-export-all');

const COLOR_LABELS = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, mark => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[mark]);

let notes = [];
let books = [];
let loaded = false;
let loading = null;
let refreshTimer = 0;

function formatTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
  } catch { return ''; }
}

function setStatus(message, error = false) {
  statusEl.textContent = message || '';
  statusEl.hidden = !message;
  statusEl.classList.toggle('danger', error);
}

function chapterLabel(note) {
  const title = note.chapterTitle ? ` · ${note.chapterTitle}` : '';
  return `第 ${Number(note.chapter || 0) + 1} 章${title}`;
}

function updateBookFilter() {
  const current = bookFilter.value;
  const options = books.map(book => new Option(book.title + (book.author ? ` · ${book.author}` : ''), book.id));
  bookFilter.replaceChildren(new Option('全部书籍', ''), ...options);
  bookFilter.value = books.some(book => book.id === current) ? current : '';
}

function filteredNotes() {
  const query = (searchInput.value || '').trim().toLocaleLowerCase();
  const color = colorFilter.value;
  const bookId = bookFilter.value;
  const rows = notes.filter(note => {
    if (color && note.color !== color) return false;
    if (bookId && note.bookId !== bookId) return false;
    if (!query) return true;
    const haystack = [note.book?.title, note.book?.author, note.text, note.note, note.chapterTitle].join(' ').toLocaleLowerCase();
    return haystack.includes(query);
  });
  const sort = sortSelect.value;
  if (sort === 'oldest') rows.sort((a, b) => (a.updatedAt || a.createdAt || '').localeCompare(b.updatedAt || b.createdAt || ''));
  else if (sort === 'book') rows.sort((a, b) => (a.book?.title || '').localeCompare(b.book?.title || '', 'zh-CN') || a.chapter - b.chapter || a.start - b.start);
  else rows.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
  return rows;
}

function render() {
  const rows = filteredNotes();
  empty.hidden = rows.length > 0;
  if (!rows.length) {
    list.replaceChildren();
    empty.querySelector('h3').textContent = notes.length ? '没有符合条件的笔记' : '还没有笔记';
    empty.querySelector('p').textContent = notes.length
      ? '试试清除搜索词或筛选条件。'
      : '阅读时选中文字，就可以划线或写想法；这里会汇总所有书籍的笔记。';
    return;
  }
  list.replaceChildren(...rows.map(note => {
    const article = document.createElement('article');
    article.className = 'note-card';
    article.dataset.noteId = note.id;
    article.dataset.bookId = note.bookId;
    const header = document.createElement('header');
    header.className = 'note-card-head';
    const bookTitle = document.createElement('button');
    bookTitle.type = 'button';
    bookTitle.className = 'note-book-link';
    bookTitle.textContent = `《${note.book?.title || '未知书名'}》`;
    bookTitle.addEventListener('click', () => openOriginal(note, bookTitle));
    const author = document.createElement('span');
    author.className = 'note-author';
    author.textContent = note.book?.author || '';
    const time = document.createElement('time');
    time.className = 'note-time';
    time.textContent = formatTime(note.updatedAt || note.createdAt);
    header.append(bookTitle, author, time);

    const quote = document.createElement('blockquote');
    quote.className = 'note-quote';
    quote.textContent = note.text ? `“${note.text}”` : '';
    const thought = document.createElement('p');
    thought.className = 'note-thought';
    thought.textContent = note.note || '';
    thought.hidden = !note.note;

    const footer = document.createElement('footer');
    footer.className = 'note-card-foot';
    const swatch = document.createElement('span');
    swatch.className = 'note-swatch';
    swatch.dataset.color = note.color || 'yellow';
    swatch.textContent = COLOR_LABELS[note.color] || '划线';
    const meta = document.createElement('span');
    meta.className = 'note-meta';
    meta.textContent = [chapterLabel(note), `${Math.max(1, Math.round((note.percent || 0) * 100))}%`].filter(Boolean).join(' · ');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'text-button';
    copy.textContent = '复制引用';
    copy.addEventListener('click', () => copyQuote(note, copy));
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'button small';
    open.textContent = '打开原文';
    open.addEventListener('click', () => openOriginal(note, open));
    footer.append(swatch, meta, copy, open);
    article.append(header, quote, thought, footer);
    return article;
  }));
}

async function loadNotes({ force = false } = {}) {
  if (loading) return loading;
  if (loaded && !force) return;
  loading = (async () => {
    try {
      const response = await fetch('/api/reader/notes', { signal: AbortSignal.timeout(10000) });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.items)) throw new Error(data?.error || '无法读取笔记');
      notes = data.items;
      books = Array.isArray(data.books) ? data.books : [];
      loaded = true;
      updateBookFilter();
      render();
      setStatus('');
    } catch (error) {
      setStatus(error.message || '无法读取笔记，请稍后重试', true);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

async function copyQuote(note, button) {
  const quote = `“${note.text || ''}”\n——《${note.book?.title || '未知书名'}》${chapterLabel(note)}`;
  try {
    await navigator.clipboard.writeText(quote);
    setStatus('已复制引用');
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制引用'; }, 1600);
  } catch {
    setStatus('复制失败，请检查剪贴板权限', true);
  }
}

function openOriginal(note, trigger) {
  window.dispatchEvent(new CustomEvent('booknest:open-reader', { detail: { bookId: note.bookId, noteId: note.id, trigger } }));
}

function scheduleRefresh() {
  if (view.hidden) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { void loadNotes({ force: true }); }, 200);
}

function updateExportLink() {
  const format = exportFormat.value || 'md';
  exportLink.href = `/api/reader/export?scope=all&format=${encodeURIComponent(format)}`;
}

for (const input of [searchInput, colorFilter, bookFilter, sortSelect]) {
  input.addEventListener(input === searchInput ? 'input' : 'change', render);
}
exportFormat.addEventListener('change', updateExportLink);
exportLink.addEventListener('click', () => {
  if (!notes.length) setStatus('还没有可导出的笔记');
});
window.addEventListener('booknest:reader-progress', scheduleRefresh);
window.addEventListener('library:update', scheduleRefresh);
window.addEventListener('reader-sync', scheduleRefresh);

new MutationObserver(() => {
  if (view.hidden) return;
  void loadNotes({ force: loaded });
}).observe(view, { attributes: true, attributeFilter: ['hidden'] });

updateExportLink();
if (!view.hidden) void loadNotes();
