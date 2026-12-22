// 阅读统计对话框：汇总今日 / 本周 / 累计阅读时长与连续天数、每日柱状图与书籍排行。
const dialog = document.getElementById('reading-stats-dialog');
const cardsEl = document.getElementById('reading-stats-cards');
const chartEl = document.getElementById('reading-stats-chart');
const chartMeta = document.getElementById('reading-stats-chart-meta');
const booksEl = document.getElementById('reading-stats-books');
const emptyEl = document.getElementById('reading-stats-empty');
const statusEl = document.getElementById('reading-stats-status');
const closeButton = document.getElementById('reading-stats-close');
const rangeButtons = [...document.querySelectorAll('[data-stats-days]')];

let days = 30;
let loading = false;
let lastData = null;
let lastTrigger = null;

function formatDuration(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (!value) return '0 分钟';
  if (value < 60) return '不到 1 分钟';
  const minutes = Math.round(value / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function dayLabel(date) {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(date || ''));
  return match ? `${Number(match[1])}/${Number(match[2])}` : String(date || '');
}

function setStatus(message, error = false) {
  if (!statusEl) return;
  statusEl.textContent = message || '';
  statusEl.hidden = !message;
  statusEl.classList.toggle('danger', error);
}

function card(label, value, sub) {
  const item = document.createElement('div');
  item.className = 'reading-stats-card';
  const em = document.createElement('em');
  em.textContent = label;
  const strong = document.createElement('b');
  strong.textContent = value;
  const span = document.createElement('span');
  span.textContent = sub || '';
  item.append(em, strong, span);
  return item;
}

function renderCards(data) {
  if (!cardsEl) return;
  const today = data.today || { seconds: 0, pages: 0 };
  const week = data.week || { seconds: 0, pages: 0, days: 0 };
  const total = data.total || { seconds: 0, pages: 0, days: 0, books: 0 };
  cardsEl.replaceChildren(
    card('今日', formatDuration(today.seconds), `${today.pages || 0} 页`),
    card('近 7 天', formatDuration(week.seconds), `${week.days || 0} 天有阅读 · ${week.pages || 0} 页`),
    card('累计', formatDuration(total.seconds), `${total.days || 0} 天 · ${total.books || 0} 本书`),
    card('连续阅读', data.streak ? `${data.streak} 天` : '0 天', data.streak ? '每天满 1 分钟计入' : '今天开始阅读吧'),
  );
}

function renderChart(data) {
  if (!chartEl) return;
  const daily = Array.isArray(data.daily) ? data.daily : [];
  const max = Math.max(1, ...daily.map(entry => entry.seconds || 0));
  const totalSeconds = daily.reduce((sum, entry) => sum + (entry.seconds || 0), 0);
  if (chartMeta) chartMeta.textContent = `合计 ${formatDuration(totalSeconds)} · 单日最高 ${formatDuration(max === 1 ? 0 : max)}`;
  chartEl.replaceChildren(...daily.map((entry, index) => {
    const bar = document.createElement('div');
    bar.className = 'reading-stats-bar' + (index === daily.length - 1 ? ' is-today' : '') + (entry.seconds ? '' : ' is-empty');
    bar.dataset.date = entry.date;
    bar.title = `${dayLabel(entry.date)} · ${formatDuration(entry.seconds)} · ${entry.pages || 0} 页`;
    const fill = document.createElement('i');
    const ratio = entry.seconds ? Math.max(0.04, entry.seconds / max) : 0;
    fill.style.height = `${Math.round(ratio * 100)}%`;
    bar.append(fill);
    if (daily.length <= 31 && (index === 0 || index === daily.length - 1 || index === Math.floor(daily.length / 2))) {
      const label = document.createElement('span');
      label.textContent = index === daily.length - 1 ? '今天' : dayLabel(entry.date);
      bar.append(label);
    }
    return bar;
  }));
}

function renderBooks(data) {
  if (!booksEl) return;
  const items = Array.isArray(data.topBooks) ? data.topBooks : [];
  const hasAny = (data.total?.seconds || 0) > 0 || items.length > 0;
  if (emptyEl) emptyEl.hidden = hasAny;
  booksEl.replaceChildren(...items.map(entry => {
    const item = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'reading-stats-book';
    const title = document.createElement('strong');
    title.textContent = `《${entry.book?.title || '未知书名'}》`;
    const meta = document.createElement('span');
    meta.textContent = `${formatDuration(entry.seconds)} · ${entry.pages || 0} 页${entry.book?.author ? ` · ${entry.book.author}` : ''}`;
    open.append(title, meta);
    open.addEventListener('click', () => {
      if (dialog?.open) dialog.close();
      window.dispatchEvent(new CustomEvent('booknest:open-reader', { detail: { bookId: entry.bookId, trigger: open } }));
    });
    item.append(open);
    return item;
  }));
}

function render(data) {
  renderCards(data);
  renderChart(data);
  renderBooks(data);
}

function renderLoading() {
  if (cardsEl) cardsEl.replaceChildren(...['今日', '近 7 天', '累计', '连续阅读'].map(label => card(label, '…', '')));
  if (chartEl) chartEl.replaceChildren();
  if (booksEl) booksEl.replaceChildren();
  if (emptyEl) emptyEl.hidden = true;
}

async function loadStats() {
  if (loading) return;
  loading = true;
  setStatus('');
  renderLoading();
  try {
    const response = await fetch(`/api/reader/stats?days=${days}`, { signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || '无法读取阅读统计');
    lastData = data;
    render(data);
  } catch (error) {
    if (lastData) render(lastData);
    setStatus(error.message || '无法读取阅读统计，请稍后重试', true);
  } finally {
    loading = false;
  }
}

function syncRangeButtons() {
  for (const button of rangeButtons) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.statsDays) === days));
  }
}

function openStats(trigger) {
  if (!dialog) return;
  lastTrigger = trigger || document.activeElement;
  syncRangeButtons();
  if (!dialog.open) dialog.showModal();
  void loadStats();
}

for (const trigger of document.querySelectorAll('[data-open-reading-stats]')) {
  trigger.addEventListener('click', () => openStats(trigger));
}
for (const button of rangeButtons) {
  button.addEventListener('click', () => {
    const next = Number(button.dataset.statsDays);
    if (!Number.isFinite(next) || next === days) return;
    days = next;
    syncRangeButtons();
    void loadStats();
  });
}
closeButton?.addEventListener('click', () => dialog?.close());
dialog?.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
});
dialog?.addEventListener('close', () => {
  if (lastTrigger?.isConnected) lastTrigger.focus({ preventScroll: true });
  lastTrigger = null;
});
window.addEventListener('booknest:reader-progress', () => {
  if (dialog?.open) void loadStats();
});
