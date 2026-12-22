// Z-Library 公开专栏（他人推荐的书单 / booklists）搜索与分页读取。
// 站点接口：
//   列表：GET  /papi/booklist/get-page/<page>?access=public&order=...&searchQuery=...&color=all&languages[]=...
//   分页：POST /papi/booklist/<id>/get-books/<page>?order=date_saved&searchQuery=&hash=<hash>  body: {}
// 页面内执行的函数必须自包含（会被 Playwright / Electron 序列化注入页面）。
import { validateBooklistUrl } from './booklist.js';
import { demoBooks } from './demo.js';

export const BOOKLIST_ORDERS = [
  { value: 'popular', label: '最受欢迎' },
  { value: 'date_created', label: '最新创建' },
  { value: 'date_updated', label: '最近更新' },
  { value: 'bestmatch', label: '最佳吻合' },
];

const ORDER_VALUES = new Set(BOOKLIST_ORDERS.map(item => item.value));
const LANGUAGE_PATTERN = /^[a-z][a-z_]{1,29}$/;
const BOOKLIST_PATH = /^\/booklist\/(\d+)\/([\w-]+)(?:\/|$)/;
const MAX_PAGE = 500;
const MAX_QUERY = 120;
const MAX_BOOKLISTS = 40;
const MAX_DESCRIPTION = 400;

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function count(value) {
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/);
    if (match) {
      const unit = match[2].toLowerCase();
      return Math.floor(Number(match[1]) * (unit === 'k' ? 1000 : unit === 'm' ? 1_000_000 : 1));
    }
  }
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
}

function safeHttps(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

function sitePath(value, site) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value, site);
    if (url.origin !== new URL(site).origin || url.username || url.password) return '';
    return url.pathname + url.search;
  } catch { return ''; }
}

export function booklistSearchQuery(input = {}) {
  const rawPage = Number(input.page ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= MAX_PAGE ? rawPage : 1;
  const query = text(input.query, MAX_QUERY);
  const order = ORDER_VALUES.has(input.order) ? input.order : 'popular';
  const language = typeof input.language === 'string' && LANGUAGE_PATTERN.test(input.language) ? input.language : '';
  return { page, query, order, language };
}

export function booklistSearchPath({ page = 1, query = '', order = 'popular', language = '' } = {}) {
  const params = new URLSearchParams();
  params.set('access', 'public');
  params.set('order', order);
  params.set('searchQuery', query);
  params.set('color', 'all');
  if (language) params.append('languages[]', language);
  return `/papi/booklist/get-page/${page}?${params.toString()}`;
}

// 校验并拆解书单链接：/booklist/<id>/<hash>/<slug>.html
export function parseBooklistUrl(value, site) {
  const href = validateBooklistUrl(value, site);
  const match = new URL(href).pathname.match(BOOKLIST_PATH);
  if (!match) throw new Error('请粘贴当前站点的完整书单链接，例如 /booklist/3803973/ddd1f7/ai8.html');
  return { url: href, id: match[1], hash: match[2] };
}

export function booklistBooksPath({ id, hash, page = 1 }) {
  const params = new URLSearchParams();
  params.set('order', 'date_saved');
  params.set('searchQuery', '');
  params.set('hash', hash);
  return `/papi/booklist/${id}/get-books/${page}?${params.toString()}`;
}

// ---- 页面内执行：必须自包含 ----
export async function fetchBooklistSearchPage({ path, timeoutMs = 30000 }) {
  if (typeof path !== 'string' || !/^\/papi\/booklist\/get-page\/\d+\?/.test(path)) throw new Error('无效的书单搜索请求');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal });
    const raw = await response.text();
    let payload = null;
    try { payload = JSON.parse(raw); } catch { /* 非 JSON 响应 */ }
    return { status: response.status, payload, snippet: payload ? '' : raw.slice(0, 200) };
  } finally { clearTimeout(timer); }
}

export async function fetchBooklistBooksPage({ path, timeoutMs = 30000 }) {
  if (typeof path !== 'string' || !/^\/papi\/booklist\/\d+\/get-books\/\d+\?/.test(path)) throw new Error('无效的书单分页请求');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body: '{}', signal: controller.signal,
    });
    const raw = await response.text();
    let payload = null;
    try { payload = JSON.parse(raw); } catch { /* 非 JSON 响应 */ }
    return { status: response.status, payload, snippet: payload ? '' : raw.slice(0, 200) };
  } finally { clearTimeout(timer); }
}

// ---- Node 侧归一化 ----
function normalizePreviewBook(raw, site) {
  if (!raw || typeof raw !== 'object') return null;
  const href = text(raw.link ?? raw.href ?? raw.url, 2048);
  if (!href) return null;
  let url;
  try { url = new URL(href, site); } catch { return null; }
  if (url.origin !== new URL(site).origin || url.username || url.password || !/^\/book\//.test(url.pathname)) return null;
  const title = text(raw.title, 300);
  if (!title) return null;
  return {
    id: url.pathname,
    url: url.href,
    title,
    author: text(raw.author, 200),
    cover: safeHttps(raw.coverUrl ?? raw.cover),
  };
}

export function normalizeBooklistSearch(payload, site, page = 1) {
  if (!payload || typeof payload !== 'object') throw new Error('书单搜索返回了无法识别的内容');
  if (payload.success === false || payload.success === 0) {
    throw new Error(text(payload.error, 200) || '站点没有返回书单搜索结果');
  }
  const rawList = Array.isArray(payload.readlists) ? payload.readlists : [];
  const origin = new URL(site).origin;
  const booklists = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const href = text(raw.href, 2048);
    let url;
    try { url = new URL(href, site); } catch { continue; }
    if (url.origin !== origin || url.username || url.password || !BOOKLIST_PATH.test(url.pathname)) continue;
    const id = text(String(raw.id ?? url.pathname.match(BOOKLIST_PATH)?.[1] ?? ''), 32);
    const title = text(raw.title, 200) || '未命名书单';
    booklists.push({
      id: /^\d+$/.test(id) ? id : url.pathname.match(BOOKLIST_PATH)?.[1] || '',
      url: url.href,
      title,
      author: text(raw.author, 120),
      authorUrl: sitePath(raw.authorProfile, site),
      avatar: safeHttps(raw.authorAvatar),
      quantity: count(raw.quantity),
      views: text(String(raw.views ?? ''), 32),
      comments: text(String(raw.comments ?? ''), 32),
      description: text(raw.description, MAX_DESCRIPTION),
      editorsChoice: Boolean(raw.editorsChoice),
      preview: (Array.isArray(raw.books) ? raw.books : []).slice(0, 16).map(book => normalizePreviewBook(book, site)).filter(Boolean),
    });
    if (booklists.length >= MAX_BOOKLISTS) break;
  }
  const rawNext = payload.nextPage;
  let nextPage = null;
  if (Number.isInteger(rawNext) && rawNext > page) nextPage = rawNext;
  else if (rawNext === true) nextPage = page + 1;
  return { page, booklists, hasMore: nextPage !== null, nextPage };
}

function normalizeBook(raw, site) {
  if (!raw || typeof raw !== 'object') return null;
  const href = text(raw.href ?? raw.url, 2048);
  if (!href) return null;
  let url;
  try { url = new URL(href, site); } catch { return null; }
  return url;
}

export function normalizeBooklistBooksPage(payload, site, page = 1) {
  if (!payload || typeof payload !== 'object') throw new Error('书单分页返回了无法识别的内容');
  if (payload.success === false || payload.success === 0) {
    throw new Error(`书单分页返回错误：${text(payload.error, 160) || '站点拒绝了请求'}`);
  }
  if (!Array.isArray(payload.books)) throw new Error('书单分页未返回书籍数组');
  const origin = new URL(site).origin;
  const books = [];
  for (const entry of payload.books) {
    const raw = entry && typeof entry === 'object' && entry.book && typeof entry.book === 'object' ? entry.book : entry;
    const url = normalizeBook(raw, site);
    if (!url || url.origin !== origin || url.username || url.password || !/^\/book\//.test(url.pathname)) {
      throw new Error('书单分页返回了无效的书籍链接');
    }
    const title = text(raw.title, 300);
    if (!title) throw new Error('书单分页返回了缺少书名的书籍');
    const format = text(raw.extension ?? raw.format, 20).toUpperCase().replace(/^DJV$/, 'DJVU');
    const cover = safeHttps(raw.cover ?? raw.coverUrl ?? raw.cover_url);
    books.push({
      id: url.pathname,
      url: url.href,
      title,
      author: text(raw.author, 200),
      year: text(String(raw.year ?? ''), 8),
      language: text(raw.language, 40),
      format,
      size: text(String(raw.filesizeString ?? raw.filesize ?? raw.size ?? ''), 40),
      ...(raw.publisher ? { publisher: text(raw.publisher, 160) } : {}),
      ...(cover ? { cover } : {}),
      ...(typeof raw.identifier === 'string' && raw.identifier ? { isbn: text(raw.identifier, 40) } : {}),
    });
  }
  const pagination = payload.pagination && typeof payload.pagination === 'object' ? payload.pagination : null;
  const current = Number.isInteger(pagination?.current) && pagination.current > 0 ? pagination.current : page;
  const totalPages = Number.isInteger(pagination?.total_pages) && pagination.total_pages >= current ? pagination.total_pages : null;
  const totalItems = Number.isInteger(pagination?.total_items) && pagination.total_items >= 0 ? pagination.total_items : null;
  const next = Number.isInteger(pagination?.next) && pagination.next > current && (!totalPages || pagination.next <= totalPages)
    ? pagination.next : null;
  return { books, pagination: { current, totalPages, totalItems, next } };
}

// 演示模式：提供两张可搜索的假书单，便于离线验证界面与流程。
export function demoBooklistSearch(site, input = {}) {
  const params = booklistSearchQuery(input);
  const base = String(site).replace(/\/+$/, '');
  const books = demoBooks(base);
  const seed = [
    { id: '90001', hash: 'demo01', title: '世界文学经典 · 演示书单', author: '书巢演示', description: '从古典到现代的小说与散文精选，用来体验主题书单的搜索、读取与一键下载。', quantity: 6 },
    { id: '90002', hash: 'demo02', title: '科学、自然与思考 · 演示书单', author: '书巢演示', description: '科学随笔、自然观察与思维方法。', quantity: 3 },
  ];
  const needle = params.query.toLowerCase();
  const booklists = seed
    .filter(item => !needle || `${item.title} ${item.description} ${item.author}`.toLowerCase().includes(needle))
    .map((item, index) => {
      const slice = books.slice(index === 0 ? 0 : 6);
      return {
        id: item.id, url: `${base}/booklist/${item.id}/${item.hash}/${encodeURIComponent(item.title)}.html`, title: item.title, author: item.author,
        authorUrl: '', avatar: '', quantity: slice.length, views: '1.2K', comments: '3', description: item.description,
        editorsChoice: index === 0, preview: slice.slice(0, 6).map(book => ({ id: book.id, url: book.url, title: book.title, author: book.author, cover: '' })),
      };
    });
  return { page: params.page, booklists: params.page === 1 ? booklists : [], hasMore: false, nextPage: null, demo: true };
}
