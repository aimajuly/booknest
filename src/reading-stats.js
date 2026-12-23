// 阅读统计：按本地日期累计阅读时长（秒）与翻页数，并记录每本书的贡献。
// 数据保存在 dataDir/reading-stats.json，仅保留最近 400 天；不随 WebDAV 同步。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

const BOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_DAYS = 400;
const MAX_DAY_SECONDS = 86400 * 2;
const MAX_DAY_PAGES = 100000;

export function dateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function shiftDateKey(key, offset) {
  const match = DAY_KEY.exec(String(key || ''));
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  date.setDate(date.getDate() + offset);
  return dateKey(date);
}

function cleanCount(value, max) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(max, number);
}

function cleanDay(raw) {
  const day = { seconds: cleanCount(raw?.seconds, MAX_DAY_SECONDS), pages: cleanCount(raw?.pages, MAX_DAY_PAGES), books: {} };
  if (raw?.books && typeof raw.books === 'object' && !Array.isArray(raw.books)) {
    for (const [bookId, entry] of Object.entries(raw.books)) {
      if (!BOOK_ID.test(bookId)) continue;
      const seconds = cleanCount(entry?.seconds, MAX_DAY_SECONDS);
      const pages = cleanCount(entry?.pages, MAX_DAY_PAGES);
      if (seconds || pages) day.books[bookId] = { seconds, pages };
    }
  }
  return day;
}

export async function createReadingStats({ dataDir, now = () => new Date() } = {}) {
  const file = path.join(dataDir, 'reading-stats.json');
  let state = { days: {}, updatedAt: '' };
  let writes = Promise.resolve();
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved && typeof saved === 'object' && saved.version === 1 && saved.days && typeof saved.days === 'object' && !Array.isArray(saved.days)) {
      for (const [key, value] of Object.entries(saved.days)) {
        if (!DAY_KEY.test(key) || !value || typeof value !== 'object') continue;
        state.days[key] = cleanDay(value);
      }
      state.updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : '';
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  function prune() {
    const keys = Object.keys(state.days).sort();
    while (keys.length > MAX_DAYS) {
      const oldest = keys.shift();
      delete state.days[oldest];
    }
  }

  function persist() {
    const snapshot = { version: 1, updatedAt: state.updatedAt, days: structuredClone(state.days) };
    const task = writes.then(() => atomicJson(file, snapshot));
    writes = task.catch(() => {});
    return task;
  }

  async function add(input = {}) {
    const bookId = typeof input.bookId === 'string' && BOOK_ID.test(input.bookId) ? input.bookId : '';
    if (!bookId) throw new Error('缺少书籍编号');
    const seconds = cleanCount(input.seconds, 3600);
    const pages = cleanCount(input.pages, 500);
    if (!seconds && !pages) return { added: false };
    const stamp = now();
    const key = dateKey(stamp);
    const day = state.days[key] || (state.days[key] = { seconds: 0, pages: 0, books: {} });
    day.seconds = Math.min(MAX_DAY_SECONDS, day.seconds + seconds);
    day.pages = Math.min(MAX_DAY_PAGES, day.pages + pages);
    const book = day.books[bookId] || (day.books[bookId] = { seconds: 0, pages: 0 });
    book.seconds = Math.min(MAX_DAY_SECONDS, book.seconds + seconds);
    book.pages = Math.min(MAX_DAY_PAGES, book.pages + pages);
    state.updatedAt = stamp.toISOString();
    prune();
    await persist();
    return { added: true, date: key, today: { seconds: day.seconds, pages: day.pages } };
  }

  function summary({ days = 30 } = {}) {
    const span = Math.min(365, Math.max(1, Math.trunc(Number(days)) || 30));
    const todayKey = dateKey(now());
    const daily = [];
    for (let offset = span - 1; offset >= 0; offset--) {
      const key = shiftDateKey(todayKey, -offset);
      const day = state.days[key];
      daily.push({ date: key, seconds: day?.seconds || 0, pages: day?.pages || 0 });
    }
    const sumRange = (count) => {
      let seconds = 0, pages = 0, activeDays = 0;
      for (let offset = 0; offset < count; offset++) {
        const day = state.days[shiftDateKey(todayKey, -offset)];
        if (!day) continue;
        seconds += day.seconds;
        pages += day.pages;
        if (day.seconds > 0) activeDays++;
      }
      return { seconds, pages, days: activeDays };
    };
    const today = state.days[todayKey] || { seconds: 0, pages: 0, books: {} };
    const total = { seconds: 0, pages: 0, days: 0, books: new Set() };
    for (const day of Object.values(state.days)) {
      total.seconds += day.seconds;
      total.pages += day.pages;
      if (day.seconds > 0) total.days++;
      for (const bookId of Object.keys(day.books)) total.books.add(bookId);
    }
    // 连续阅读天数：当天不足 1 分钟时从昨天开始往前数，避免当天刚开始阅读就显示中断
    let streak = 0;
    let cursor = (today.seconds >= 60) ? 0 : -1;
    for (let guard = 0; guard < MAX_DAYS; guard++) {
      const day = state.days[shiftDateKey(todayKey, cursor)];
      if (!day || day.seconds < 60) break;
      streak++;
      cursor--;
    }
    const bookTotals = new Map();
    for (const entry of daily) {
      const day = state.days[entry.date];
      if (!day) continue;
      for (const [bookId, value] of Object.entries(day.books)) {
        const current = bookTotals.get(bookId) || { bookId, seconds: 0, pages: 0 };
        current.seconds += value.seconds;
        current.pages += value.pages;
        bookTotals.set(bookId, current);
      }
    }
    const topBooks = [...bookTotals.values()]
      .filter(entry => entry.seconds > 0 || entry.pages > 0)
      .sort((a, b) => b.seconds - a.seconds || b.pages - a.pages || a.bookId.localeCompare(b.bookId))
      .slice(0, 8);
    return {
      days: span,
      updatedAt: state.updatedAt,
      today: { date: todayKey, seconds: today.seconds, pages: today.pages },
      week: sumRange(7),
      month: sumRange(30),
      total: { seconds: total.seconds, pages: total.pages, days: total.days, books: total.books.size },
      streak,
      daily,
      topBooks,
    };
  }

  function exportData() {
    return { version: 1, updatedAt: state.updatedAt, days: structuredClone(state.days) };
  }

  // 从备份恢复统计：合并模式按日期与书籍逐项取较大值（重复恢复同一份备份不会翻倍），覆盖模式整体替换。
  async function importData(input, { replace = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || input.version !== 1
      || !input.days || typeof input.days !== 'object' || Array.isArray(input.days)) {
      throw new Error('阅读统计数据格式无效');
    }
    const incoming = {};
    for (const [key, value] of Object.entries(input.days)) {
      if (!DAY_KEY.test(key) || !value || typeof value !== 'object') continue;
      incoming[key] = cleanDay(value);
    }
    const nextDays = replace ? incoming : structuredClone(state.days);
    let merged = 0;
    for (const [key, day] of Object.entries(incoming)) {
      const current = nextDays[key];
      if (!current) { nextDays[key] = day; merged++; continue; }
      const seconds = Math.max(current.seconds, day.seconds);
      const pages = Math.max(current.pages, day.pages);
      if (seconds !== current.seconds || pages !== current.pages) merged++;
      current.seconds = seconds;
      current.pages = pages;
      for (const [bookId, entry] of Object.entries(day.books)) {
        const existing = current.books[bookId];
        if (!existing) { current.books[bookId] = { ...entry }; continue; }
        existing.seconds = Math.max(existing.seconds, entry.seconds);
        existing.pages = Math.max(existing.pages, entry.pages);
      }
    }
    state.days = nextDays;
    state.updatedAt = now().toISOString();
    prune();
    await persist();
    return { days: Object.keys(state.days).length, merged };
  }

  return { add, summary, exportData, importData };
}
