import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { atomicJson } from './utils.js';

export const READER_THEMES = new Set(['paper', 'sepia', 'green', 'dark', 'black']);
export const READER_FONT_FAMILIES = new Set(['serif', 'sans', 'kai']);
export const READING_STATUSES = new Set(['unread', 'reading', 'done']);
export const NOTE_COLORS = new Set(['yellow', 'green', 'blue', 'pink']);
export const MAX_TAGS = 30;
export const MAX_TAG_LENGTH = 30;
export const READER_DEFAULTS = Object.freeze({ theme: 'paper', fontSize: 18, fontFamily: 'serif', lineHeight: 1.8, textIndent: 0 });

const MAX_BOOKMARKS = 200;
const MAX_NOTES = 600;
const MAX_REMOTE_BOOKS = 5000;
const BOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function isoOr(value, fallback = '') {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return fallback;
  return new Date(value).toISOString();
}

export function sanitizeReaderSettings(input = {}, base = READER_DEFAULTS) {
  const merged = { ...READER_DEFAULTS, ...base, ...(input && typeof input === 'object' ? input : {}) };
  const indent = Number(merged.textIndent);
  const baseIndent = Number(base.textIndent);
  return {
    theme: READER_THEMES.has(merged.theme) ? merged.theme : base.theme || 'paper',
    fontSize: Math.round(clampNumber(merged.fontSize, 13, 30, base.fontSize || 18)),
    fontFamily: READER_FONT_FAMILIES.has(merged.fontFamily) ? merged.fontFamily : base.fontFamily || 'serif',
    lineHeight: Math.round(clampNumber(merged.lineHeight, 1.5, 2.2, base.lineHeight || 1.8) * 10) / 10,
    textIndent: [0, 2, 4].includes(indent) ? indent : [0, 2, 4].includes(baseIndent) ? baseIndent : 0,
  };
}

function cleanOffset(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.min(10_000_000, Math.floor(number));
}

export function sanitizeProgress(input = {}, base = null) {
  const chapter = Math.max(0, Math.floor(clampNumber(input.chapter, 0, 100000, base?.chapter ?? 0)));
  const ratio = clampNumber(input.ratio, 0, 1, base?.ratio ?? 0);
  const percent = clampNumber(input.percent, 0, 1, base?.percent ?? 0);
  const sameChapter = Boolean(base) && base.chapter === chapter;
  const offset = cleanOffset(input.offset, sameChapter ? (base.offset ?? null) : null);
  const anchor = input.anchor === undefined ? (sameChapter ? (base.anchor || '') : '') : cleanText(input.anchor, 80);
  return {
    chapter,
    ratio: Math.round(ratio * 10000) / 10000,
    percent: Math.round(percent * 10000) / 10000,
    ...(offset !== null && { offset }),
    ...(anchor && { anchor }),
    updatedAt: isoOr(input.updatedAt, new Date().toISOString()),
  };
}

function cleanText(value, limit) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, limit) : '';
}

function cleanMultiline(value, limit) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit) : '';
}

export function sanitizeStatus(value) {
  // 旧版「想读」并入「未读」，其余非法值视为未设置
  if (value === 'want') return 'unread';
  return typeof value === 'string' && READING_STATUSES.has(value) ? value : '';
}

export function sanitizeTags(input, fallback = []) {
  if (!Array.isArray(input)) return fallback;
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const tag = raw.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '').replace(/\s+/gu, ' ').trim().slice(0, MAX_TAG_LENGTH);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function sanitizeBookmarks(input, fallback = []) {
  if (!Array.isArray(input)) return fallback;
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const id = cleanText(raw.id, 80) || `bm-${out.length + 1}`;
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const chapter = Math.max(0, Math.floor(clampNumber(raw.chapter, 0, 100000, 0)));
    const ratio = clampNumber(raw.ratio, 0, 1, 0);
    const percent = clampNumber(raw.percent, 0, 1, 0);
    const offset = cleanOffset(raw.offset, null);
    const anchor = cleanText(raw.anchor, 80);
    out.push({
      id,
      chapter,
      ratio: Math.round(ratio * 10000) / 10000,
      percent: Math.round(percent * 10000) / 10000,
      ...(offset !== null && { offset }),
      ...(anchor && { anchor }),
      label: cleanText(raw.label, 160),
      excerpt: cleanText(raw.excerpt, 200),
      createdAt: isoOr(raw.createdAt, new Date().toISOString()),
    });
    if (out.length >= MAX_BOOKMARKS) break;
  }
  return out;
}

// 划线 / 想法：start/end 是章节纯文本内的字符偏移，用于在重新排版后精确还原高亮范围
export function sanitizeNotes(input, fallback = []) {
  if (!Array.isArray(input)) return fallback;
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const id = cleanText(raw.id, 80) || `nt-${out.length + 1}`;
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id) || seen.has(id)) continue;
    const chapter = Math.max(0, Math.floor(clampNumber(raw.chapter, 0, 100000, 0)));
    const start = Math.max(0, Math.floor(clampNumber(raw.start, 0, 10_000_000, -1)));
    const end = Math.max(0, Math.floor(clampNumber(raw.end, 0, 10_000_000, -1)));
    if (start < 0 || end <= start || end - start > 8000) continue;
    const text = cleanText(raw.text, 600);
    const note = cleanMultiline(raw.note, 1000);
    if (!text && !note) continue;
    seen.add(id);
    out.push({
      id,
      chapter,
      chapterTitle: cleanText(raw.chapterTitle, 160),
      start,
      end,
      ratio: Math.round(clampNumber(raw.ratio, 0, 1, 0) * 10000) / 10000,
      percent: Math.round(clampNumber(raw.percent, 0, 1, 0) * 10000) / 10000,
      text,
      note,
      color: NOTE_COLORS.has(raw.color) ? raw.color : 'yellow',
      createdAt: isoOr(raw.createdAt, new Date().toISOString()),
      updatedAt: isoOr(raw.updatedAt, isoOr(raw.createdAt, new Date().toISOString())),
    });
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

function emptyBook() {
  return {
    progress: null, bookmarks: [], notes: [], status: '', statusUpdatedAt: '',
    favorite: false, favoriteUpdatedAt: '', tags: [], tagsUpdatedAt: '', lastReadAt: '', updatedAt: '',
  };
}

function cleanBook(raw = {}) {
  const progress = raw.progress && typeof raw.progress === 'object' ? sanitizeProgress(raw.progress) : null;
  const stored = sanitizeStatus(raw.status);
  const updatedAt = isoOr(raw.updatedAt);
  const favorite = raw.favorite === true;
  const tags = sanitizeTags(raw.tags);
  return {
    progress,
    bookmarks: sanitizeBookmarks(raw.bookmarks),
    notes: sanitizeNotes(raw.notes),
    // 旧记录没有阅读状态：有进度即视为阅读中
    status: stored || (progress ? 'reading' : ''),
    statusUpdatedAt: isoOr(raw.statusUpdatedAt) || (stored ? updatedAt : ''),
    favorite,
    favoriteUpdatedAt: isoOr(raw.favoriteUpdatedAt) || (favorite ? updatedAt : ''),
    tags,
    tagsUpdatedAt: isoOr(raw.tagsUpdatedAt) || (tags.length ? updatedAt : ''),
    lastReadAt: isoOr(raw.lastReadAt) || progress?.updatedAt || '',
    updatedAt,
  };
}

function mergeList(left = [], right = [], keyOf, choose) {
  const map = new Map();
  for (const item of left) map.set(keyOf(item), item);
  for (const item of right) {
    const key = keyOf(item);
    map.set(key, map.has(key) ? choose(map.get(key), item) : item);
  }
  return [...map.values()];
}

function pickLater(left, right, stampOf) {
  if (!left) return right || null;
  if (!right) return left;
  return (stampOf(right) || '') > (stampOf(left) || '') ? right : left;
}

const laterIso = (left, right) => ((right || '') > (left || '') ? right || '' : left || '');

export function mergeBooks(a, b) {
  if (!a) return b;
  if (!b) return a;
  const progress = pickLater(a.progress, b.progress, item => item.updatedAt || '');
  const bookmarks = mergeList(a.bookmarks, b.bookmarks, item => item.id,
    (x, y) => ((y.createdAt || '') > (x.createdAt || '') ? y : x))
    .sort((x, y) => x.chapter - y.chapter || x.ratio - y.ratio || x.id.localeCompare(y.id));
  const notes = mergeList(a.notes, b.notes, item => item.id,
    (x, y) => ((y.updatedAt || y.createdAt || '') > (x.updatedAt || x.createdAt || '') ? y : x))
    .sort((x, y) => x.chapter - y.chapter || x.start - y.start || x.end - y.end || x.id.localeCompare(y.id));
  const leftStamp = a.statusUpdatedAt || '', rightStamp = b.statusUpdatedAt || '';
  const statusSide = rightStamp > leftStamp
    ? b
    : (leftStamp > rightStamp ? a : (a.status ? a : b));
  const favoriteLeftStamp = a.favoriteUpdatedAt || '', favoriteRightStamp = b.favoriteUpdatedAt || '';
  const favoriteSide = favoriteRightStamp > favoriteLeftStamp
    ? b
    : (favoriteLeftStamp > favoriteRightStamp ? a : (a.favorite ? a : b));
  const tagsLeftStamp = a.tagsUpdatedAt || '', tagsRightStamp = b.tagsUpdatedAt || '';
  const tagsSide = tagsRightStamp > tagsLeftStamp
    ? b
    : (tagsLeftStamp > tagsRightStamp ? a : (a.tags.length ? a : b));
  return {
    progress,
    bookmarks,
    notes,
    status: statusSide.status,
    statusUpdatedAt: statusSide.statusUpdatedAt || '',
    favorite: Boolean(favoriteSide.favorite),
    favoriteUpdatedAt: favoriteSide.favoriteUpdatedAt || '',
    tags: sanitizeTags(tagsSide.tags),
    tagsUpdatedAt: tagsSide.tagsUpdatedAt || '',
    lastReadAt: laterIso(a.lastReadAt, b.lastReadAt),
    updatedAt: laterIso(a.updatedAt, b.updatedAt),
  };
}

function canonical(settings, settingsUpdatedAt, books) {
  const sorted = {};
  for (const id of Object.keys(books).sort()) {
    const book = books[id];
    sorted[id] = {
      progress: book.progress ? [book.progress.chapter, book.progress.ratio, book.progress.percent, book.progress.offset ?? null, book.progress.anchor || '', book.progress.updatedAt] : null,
      bookmarks: book.bookmarks.map(item => [item.id, item.chapter, item.ratio, item.percent, item.offset ?? null, item.anchor || '', item.label, item.excerpt, item.createdAt]),
      notes: book.notes.map(item => [item.id, item.chapter, item.chapterTitle, item.start, item.end, item.ratio, item.percent, item.text, item.note, item.color, item.createdAt, item.updatedAt]),
      status: book.status,
      statusUpdatedAt: book.statusUpdatedAt,
      favorite: book.favorite,
      favoriteUpdatedAt: book.favoriteUpdatedAt,
      tags: book.tags,
      tagsUpdatedAt: book.tagsUpdatedAt,
      lastReadAt: book.lastReadAt,
      updatedAt: book.updatedAt,
    };
  }
  return JSON.stringify({ settings, settingsUpdatedAt, books: sorted });
}

function countsOf(books) {
  let bookmarks = 0, notes = 0, statuses = 0, read = 0, favorites = 0;
  for (const book of Object.values(books)) {
    bookmarks += book.bookmarks.length;
    notes += book.notes.length;
    if (book.status) statuses++;
    if (book.progress) read++;
    if (book.favorite) favorites++;
  }
  return { books: Object.keys(books).length, read, bookmarks, notes, statuses, favorites };
}

export async function createReaderStore({ dataDir }) {
  const file = path.join(dataDir, 'reader-state.json');
  let state = { settings: { ...READER_DEFAULTS }, settingsUpdatedAt: '', books: {} };
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved && typeof saved === 'object') {
      state.settings = sanitizeReaderSettings(saved.settings);
      state.settingsUpdatedAt = isoOr(saved.settingsUpdatedAt);
      if (saved.books && typeof saved.books === 'object') {
        for (const [bookId, book] of Object.entries(saved.books)) {
          if (!BOOK_ID.test(bookId) || !book || typeof book !== 'object') continue;
          state.books[bookId] = cleanBook(book);
        }
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  function snapshot(bookId) {
    const id = typeof bookId === 'string' && BOOK_ID.test(bookId) ? bookId : '';
    return { settings: { ...state.settings }, book: id ? state.books[id] || null : null };
  }

  // 书库列表用的阅读摘要：未手动标记的书归为「未读」，历史记录在载入时已迁移为阅读中
  function summary(bookId) {
    const book = state.books[bookId];
    if (!book) return { status: 'unread', storedStatus: '', favorite: false, tags: [], exists: false, percent: 0, hasProgress: false, lastReadAt: '', bookmarks: 0, notes: 0, chapter: 0 };
    const progress = book.progress;
    return {
      status: book.status || 'unread',
      storedStatus: book.status || '',
      favorite: book.favorite === true,
      tags: [...book.tags],
      exists: true,
      percent: progress?.percent || 0,
      chapter: progress?.chapter || 0,
      hasProgress: Boolean(progress),
      lastReadAt: book.lastReadAt || '',
      bookmarks: book.bookmarks.length,
      notes: book.notes.length,
    };
  }

  function recent({ limit = 5 } = {}) {
    const out = [];
    for (const [bookId, book] of Object.entries(state.books)) {
      const info = summary(bookId);
      if (!info.exists || !info.hasProgress || !info.lastReadAt) continue;
      out.push({ bookId, ...info });
    }
    out.sort((a, b) => b.lastReadAt.localeCompare(a.lastReadAt) || a.bookId.localeCompare(b.bookId));
    return out.slice(0, Math.max(1, Math.min(50, limit)));
  }

  function exportState() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: { ...state.settings },
      settingsUpdatedAt: state.settingsUpdatedAt,
      books: structuredClone(state.books),
    };
  }

  // 与远端阅读数据合并：进度取更新时间较新者，书签/笔记按 id 取并集（同 id 取较新版本），
  // 阅读状态取最近一次状态变更，阅读设置取较新保存；本地有变化时立即落盘。
  async function mergeRemote(remoteInput) {
    let remote;
    if (remoteInput === null || remoteInput === undefined) {
      remote = { settings: null, settingsUpdatedAt: '', books: {} };
    } else {
      if (typeof remoteInput !== 'object' || Array.isArray(remoteInput) || remoteInput.version !== 1) return { invalid: true };
      if (remoteInput.books !== undefined && (!remoteInput.books || typeof remoteInput.books !== 'object' || Array.isArray(remoteInput.books))) {
        return { invalid: true };
      }
      const ids = Object.keys(remoteInput.books || {});
      if (ids.length > MAX_REMOTE_BOOKS) return { invalid: true };
      const books = {};
      for (const id of ids) {
        if (!BOOK_ID.test(id)) continue;
        const raw = remoteInput.books[id];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        books[id] = cleanBook(raw);
      }
      remote = {
        settings: remoteInput.settings && typeof remoteInput.settings === 'object' ? sanitizeReaderSettings(remoteInput.settings) : null,
        settingsUpdatedAt: isoOr(remoteInput.settingsUpdatedAt),
        books,
      };
    }

    let settings = state.settings;
    let settingsUpdatedAt = state.settingsUpdatedAt;
    if (remote.settings && remote.settingsUpdatedAt && (!settingsUpdatedAt || remote.settingsUpdatedAt > settingsUpdatedAt)) {
      settings = remote.settings;
      settingsUpdatedAt = remote.settingsUpdatedAt;
    }
    const books = {};
    for (const id of new Set([...Object.keys(state.books), ...Object.keys(remote.books)])) {
      books[id] = mergeBooks(state.books[id] || null, remote.books[id] || null);
    }

    const localCanonical = canonical(state.settings, state.settingsUpdatedAt, state.books);
    const remoteCanonical = remoteInput === null || remoteInput === undefined
      ? '' : canonical(remote.settings, remote.settingsUpdatedAt, remote.books);
    const mergedCanonical = canonical(settings, settingsUpdatedAt, books);
    const localChanged = mergedCanonical !== localCanonical;
    const remoteChanged = mergedCanonical !== remoteCanonical;
    if (localChanged) {
      const next = { settings, settingsUpdatedAt, books };
      await atomicJson(file, next);
      state = next;
    }
    return {
      invalid: false,
      localChanged,
      remoteChanged,
      counts: countsOf(books),
      payload: {
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
        settingsUpdatedAt,
        books,
      },
    };
  }

  async function save(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('阅读状态格式无效');
    const now = new Date().toISOString();
    const next = {
      settings: input.settings ? sanitizeReaderSettings(input.settings, state.settings) : state.settings,
      settingsUpdatedAt: input.settings ? now : state.settingsUpdatedAt,
      books: { ...state.books },
    };
    if (input.bookId !== undefined && input.bookId !== '') {
      if (typeof input.bookId !== 'string' || !BOOK_ID.test(input.bookId)) throw new Error('书籍编号无效');
      const previous = state.books[input.bookId] || emptyBook();
      const has = key => Object.hasOwn(input, key);
      const progress = has('progress') && input.progress ? sanitizeProgress(input.progress, previous.progress) : previous.progress;
      const bookmarks = has('bookmarks') ? sanitizeBookmarks(input.bookmarks, previous.bookmarks) : previous.bookmarks;
      const notes = has('notes') ? sanitizeNotes(input.notes, previous.notes) : previous.notes;
      const status = has('status') ? sanitizeStatus(input.status) : previous.status;
      const statusUpdatedAt = has('status')
        ? (status === previous.status ? (previous.statusUpdatedAt || '') : now)
        : (previous.statusUpdatedAt || '');
      const favorite = has('favorite') ? input.favorite === true : previous.favorite === true;
      const favoriteUpdatedAt = has('favorite')
        ? (favorite === (previous.favorite === true) ? (previous.favoriteUpdatedAt || '') : now)
        : (previous.favoriteUpdatedAt || '');
      const tags = has('tags') ? sanitizeTags(input.tags) : previous.tags;
      const tagsUpdatedAt = has('tags')
        ? (tags.join('\n') === (previous.tags || []).join('\n') ? (previous.tagsUpdatedAt || '') : now)
        : (previous.tagsUpdatedAt || '');
      const lastReadAt = has('progress') && input.progress
        ? now
        : (has('lastReadAt') ? (isoOr(input.lastReadAt) || previous.lastReadAt) : previous.lastReadAt);
      next.books[input.bookId] = {
        progress, bookmarks, notes, status, statusUpdatedAt,
        favorite, favoriteUpdatedAt, tags, tagsUpdatedAt, lastReadAt, updatedAt: now,
      };
    }
    await atomicJson(file, next);
    state = next;
    return snapshot(typeof input.bookId === 'string' ? input.bookId : '');
  }

  async function updateTags(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('标签格式无效');
    const ids = Array.isArray(input.ids) ? input.ids.filter(id => typeof id === 'string' && BOOK_ID.test(id)) : [];
    if (!ids.length || ids.length > 200) throw new Error('请选择 1–200 本书');
    if (new Set(ids).size !== ids.length) throw new Error('书籍列表中有重复项');
    const replace = Object.hasOwn(input, 'tags');
    const add = Array.isArray(input.add) ? sanitizeTags(input.add) : [];
    const remove = Array.isArray(input.remove) ? sanitizeTags(input.remove) : [];
    if (!replace && !add.length && !remove.length) throw new Error('请填写要添加或移除的标签');
    const now = new Date().toISOString();
    const next = { ...state, books: { ...state.books } };
    let updated = 0;
    for (const id of ids) {
      const previous = state.books[id] || emptyBook();
      let tags;
      if (replace) tags = sanitizeTags(input.tags);
      else {
        const removeKeys = new Set(remove.map(tag => tag.toLocaleLowerCase()));
        tags = sanitizeTags([...previous.tags.filter(tag => !removeKeys.has(tag.toLocaleLowerCase())), ...add]);
      }
      const changed = tags.join('\n') !== (previous.tags || []).join('\n');
      if (!changed && state.books[id]) continue;
      next.books[id] = {
        ...previous,
        tags,
        tagsUpdatedAt: changed ? now : (previous.tagsUpdatedAt || ''),
        updatedAt: now,
      };
      updated++;
    }
    if (updated) {
      await atomicJson(file, next);
      state = next;
    }
    return { updated, tags: Object.fromEntries(ids.map(id => [id, [...(state.books[id]?.tags || [])]])) };
  }

  // 从备份恢复阅读数据：合并模式复用 mergeRemote（按时间取新 / 并集），
  // 覆盖模式先完整校验再替换全部书籍与阅读设置。
  async function importState(remoteInput, { replace = false } = {}) {
    if (!replace) return mergeRemote(remoteInput);
    if (!remoteInput || typeof remoteInput !== 'object' || Array.isArray(remoteInput) || remoteInput.version !== 1) return { invalid: true };
    if (remoteInput.books !== undefined && (!remoteInput.books || typeof remoteInput.books !== 'object' || Array.isArray(remoteInput.books))) {
      return { invalid: true };
    }
    const ids = Object.keys(remoteInput.books || {});
    if (ids.length > MAX_REMOTE_BOOKS) return { invalid: true };
    const books = {};
    for (const id of ids) {
      if (!BOOK_ID.test(id)) continue;
      const raw = remoteInput.books[id];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      books[id] = cleanBook(raw);
    }
    const next = {
      settings: sanitizeReaderSettings(remoteInput.settings),
      settingsUpdatedAt: isoOr(remoteInput.settingsUpdatedAt),
      books,
    };
    await atomicJson(file, next);
    state = next;
    return { invalid: false, localChanged: true, counts: countsOf(books) };
  }

  return { snapshot, save, updateTags, summary, recent, exportState, mergeRemote, importState };
}
