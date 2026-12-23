import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, rename, unlink, lstat } from 'node:fs/promises';
import { SEARCH_FORMAT_VALUES, SEARCH_LANGUAGE_VALUES, SEARCH_TYPE_VALUES } from './search-options.js';

export async function atomicJson(file, value, { backup = false, mode } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    // Finish and flush the new file before touching either committed generation.
    await writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx', flush: true, mode });
    if (backup) {
      try {
        if (!(await lstat(file)).isFile()) throw Object.assign(new Error('JSON 数据路径不是普通文件'), { code: 'EISDIR' });
        await rename(file, file + '.bak');
      }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // A crash between the two renames leaves the previous generation in .bak.
    await rename(temp, file);
  } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

export function filenamePrefix(value, units) {
  return value.slice(0, units).replace(/[\uD800-\uDBFF]$/, '').replace(/[. ]+$/g, '');
}

export function safeFilename(value) {
  const clean = filenamePrefix(String(value).toWellFormed().normalize('NFKC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'), 180);
  return !clean || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `book_${clean || 'download'}` : clean;
}

export function downloadDirectoryPath(value) {
  const directory = String(value || '').trim();
  if (!directory || directory.includes('\0') || !path.isAbsolute(directory)) throw new Error('下载目录必须是完整的绝对路径，例如 D:\\Books');
  return path.normalize(directory);
}

export function downloadConcurrency(value, fallback = 2) {
  const concurrency = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error('同时下载数必须是 1–3');
  return concurrency;
}

export function browserMode(value = 'background') {
  if (!['background', 'visible'].includes(value)) throw new Error('浏览器运行方式必须是后台静默或显示窗口');
  return value;
}

export function siteUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) throw new Error('站点地址必须为 HTTPS 网站根地址，例如 https://zh.z-library.sk/');
  if (url.hostname === 'localhost' || !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname) || url.hostname.includes(':') || /\.(local|internal|localhost)$/.test(url.hostname)) throw new Error('请使用公开网站域名');
  return url.origin;
}

// 界面与提示里只展示打码后的账号：保留本地部分前 3 位与后 2 位，中间用 *** 代替。
export function maskEmail(value) {
  const text = String(value ?? '').trim();
  const at = text.lastIndexOf('@');
  if (at <= 0) return text ? '***' : '';
  const local = text.slice(0, at), domain = text.slice(at);
  const head = local.slice(0, Math.min(3, Math.max(1, local.length - 2)));
  const tail = local.length > 5 ? local.slice(-2) : '';
  return `${head}***${tail}${domain}`;
}

export function bookCoverUrl(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return '';
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname)
        || url.hostname.includes(':') || /\.(local|internal|localhost)\.?$/i.test(url.hostname)) return '';
    url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

export function validateBookUrl(value, base) {
  let url;
  if (typeof value === 'string') {
    try { url = new URL(value); } catch {}
  }
  if (!url || url.origin !== new URL(base).origin || !/^\/book\/[\w-]+(?:\/|$)/.test(url.pathname) || url.username || url.password) throw new Error('只能处理当前站点的书籍详情链接');
  return url;
}

export function validateBook(book, base) {
  if (!book || typeof book.title !== 'string' || !book.title.trim()) throw new Error('书籍缺少标题');
  const url = validateBookUrl(book.url, base);
  const cover = bookCoverUrl(book.cover, url);
  return { id: url.pathname, title: book.title.slice(0, 500), author: String(book.author || '').slice(0, 500), year: String(book.year || '').slice(0, 12), language: String(book.language || '').slice(0, 80), format: String(book.format || '').slice(0, 20), size: String(book.size || '').slice(0, 40), url: url.href, ...(cover ? { cover } : {}) };
}

export function parseBooklist(input) {
  const text = String(input).replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('书单内容为空');
  // RFC 4180 fields, including quoted commas and multiline cells.
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && quoted && text[i + 1] === '"') { field += '"'; i++; }
    else if (c === '"' && (quoted || field === '')) quoted = !quoted;
    else if (c === ',' && !quoted) { row.push(field.trim()); field = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim()); if (row.some(Boolean)) rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  row.push(field.trim()); if (row.some(Boolean)) rows.push(row);
  if (!rows.length) throw new Error('书单中没有有效书名或 ISBN');
  const aliases = { title: ['title', '书名', '名称'], author: ['author', '作者'], isbn: ['isbn', 'isbn13', 'isbn-13'] };
  const header = rows[0].map(x => x.toLowerCase());
  const columns = Object.fromEntries(Object.entries(aliases).map(([k, v]) => [k, header.findIndex(h => v.includes(h))]));
  const hasHeader = columns.title >= 0 || columns.isbn >= 0;
  if (hasHeader) rows.shift();
  const seen = new Set();
  const entries = rows.map((r) => {
    const title = r[hasHeader ? columns.title : 0] || '';
    const author = r[hasHeader ? columns.author : 1] || '';
    const isbn = (r[hasHeader ? columns.isbn : 2] || '').replace(/[\s-]/g, '');
    return { id: randomUUID(), title, author, isbn, query: isbn || [title, author].filter(Boolean).join(' ') };
  }).filter(e => { const key = e.query.toLowerCase(); if (!key || seen.has(key)) return false; seen.add(key); return true; });
  if (!entries.length) throw new Error('书单中没有有效书名或 ISBN');
  if (entries.length > 200) throw new Error('每次最多导入 200 本书，请分批处理');
  return entries;
}

export function filtersFrom(input = {}) {
  const yearFrom = String(input.yearFrom || ''), yearTo = String(input.yearTo || '');
  for (const year of [yearFrom, yearTo]) if (year && !/^\d{4}$/.test(year)) throw new Error('年份必须为四位数字');
  if (yearFrom && yearTo && +yearFrom > +yearTo) throw new Error('起始年份不能大于结束年份');
  const format = String(input.format || '').toUpperCase();
  if (format && !SEARCH_FORMAT_VALUES.has(format) && format !== 'KINDLE') throw new Error('不支持的文件格式');
  const language = String(input.language || '');
  if (language && !SEARCH_LANGUAGE_VALUES.has(language)) throw new Error('不支持的语言');
  const type = String(input.type || '');
  if (type && !SEARCH_TYPE_VALUES.has(type)) throw new Error('不支持的内容类型');
  let category = String(input.category || '').trim().replace(/\/+$/, '');
  if (category && !/^\/category\/\d{1,8}(?:\/[^/?#\s]{1,120})?$/.test(category)) throw new Error('无效的书籍分类');
  return { format: format === 'KINDLE' ? 'KINDLE-READY' : format, language, yearFrom, yearTo, ...(type ? { type } : {}), ...(category ? { category } : {}) };
}

export function buildSearchUrl(base, query, filters, page = 1) {
  let url;
  if (filters.category) {
    url = query
      ? new URL(`${filters.category}/s/`, base)
      : new URL(filters.category, base);
    if (query) url.searchParams.set('q', query);
  } else {
    url = new URL(`/s/${encodeURIComponent(query)}`, base);
  }
  if (filters.format) url.searchParams.set('extensions[]', filters.format.toLowerCase());
  if (filters.language) url.searchParams.set('languages[]', filters.language);
  if (filters.yearFrom) url.searchParams.set('yearFrom', filters.yearFrom);
  if (filters.yearTo) url.searchParams.set('yearTo', filters.yearTo);
  if (filters.type) url.searchParams.set('content_type', filters.type);
  url.searchParams.set('page', String(page));
  return url.href;
}
