// OPDS 1.2 只读目录：把书库以 Atom/OPDS 订阅源提供给支持 OPDS 的阅读软件浏览与下载。
// 默认关闭；启用后生成访问口令，可用 ?token= 或 HTTP Basic（任意用户名 + 口令）认证。
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

const MIME = {
  EPUB: 'application/epub+zip',
  PDF: 'application/pdf',
  TXT: 'text/plain; charset=utf-8',
  FB2: 'application/x-fictionbook+xml',
  MOBI: 'application/x-mobipocket-ebook',
  AZW3: 'application/vnd.amazon.mobi8-ebook',
  CBZ: 'application/vnd.comicbook+zip',
  CBR: 'application/vnd.comicbook-rar',
  DJVU: 'image/vnd.djvu',
  DEMO: 'text/plain; charset=utf-8',
};
const SORTS = new Set(['addedAt', 'downloadedAt', 'title', 'author', 'lastReadAt', 'series']);
const MAX_FACETS = 300;

function xml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function isoOrNow(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : new Date().toISOString();
}

function tokenFrom(req, url) {
  const query = url.searchParams.get('token');
  if (query) return query;
  const header = req.headers?.authorization || '';
  if (/^Basic /i.test(header)) {
    try {
      const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      const index = decoded.indexOf(':');
      return index >= 0 ? decoded.slice(index + 1) : '';
    } catch { return ''; }
  }
  if (/^Bearer /i.test(header)) return header.slice(7).trim();
  return '';
}

export async function createOpds({ dataDir, demo = false, library, appId = 'booknest', version = '' }) {
  const file = path.join(dataDir, 'opds.json');
  let state = { enabled: false, token: '' };
  let writes = Promise.resolve();
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved?.version === 1) {
      state = {
        enabled: saved.enabled === true,
        token: typeof saved.token === 'string' && /^[a-f0-9]{16,64}$/i.test(saved.token) ? saved.token : '',
      };
      if (state.enabled && !state.token) state.enabled = false;
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  function snapshot() {
    return { available: !demo, enabled: state.enabled, token: state.token };
  }

  function save(input = {}) {
    const task = writes.then(async () => {
      if (demo) throw new Error('演示模式下不支持 OPDS 目录，请使用真实书库。');
      const next = { ...state };
      if (typeof input.enabled === 'boolean') next.enabled = input.enabled;
      if (input.rotate === true || (next.enabled && !next.token)) next.token = randomBytes(18).toString('hex');
      if (!next.enabled) next.token = '';
      if (next.enabled === state.enabled && next.token === state.token) return snapshot();
      await atomicJson(file, { version: 1, enabled: next.enabled, token: next.token });
      state = next;
      return snapshot();
    });
    writes = task.catch(() => {});
    return task;
  }

  function allowed(req, url) {
    if (!state.enabled || !state.token) return false;
    const provided = tokenFrom(req, url);
    if (!provided) return false;
    const left = Buffer.from(provided);
    const right = Buffer.from(state.token);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  async function handle(req, res, url) {
    const send = (status, type, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };
    if (!state.enabled || !state.token) return send(404, 'text/plain; charset=utf-8', 'OPDS 目录未启用');
    if (!allowed(req, url)) {
      return send(401, 'text/plain; charset=utf-8', '需要 OPDS 访问口令', { 'WWW-Authenticate': 'Basic realm="BookNest OPDS"' });
    }
    const base = `http://${req.headers?.host || '127.0.0.1'}`;
    const makeUrl = (href, extra = {}) => {
      const [pathname, query = ''] = String(href).split('?');
      const params = new URLSearchParams(query);
      for (const [key, value] of Object.entries(extra)) if (value !== '' && value !== undefined && value !== null) params.set(key, String(value));
      params.set('token', state.token);
      return `${base}${pathname}?${params.toString()}`;
    };
    const atomType = kind => `application/atom+xml;profile=opds-catalog;kind=${kind}; charset=utf-8`;
    const now = new Date().toISOString();
    const searchLink = `  <link rel="search" href="${xml(`${base}/opds/search?q={searchTerms}&token=${state.token}`)}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`;

    const feed = ({ id, title, selfPath, kind, entries, extraLinks = [] }) => {
      const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:dc="http://purl.org/dc/terms/">',
        `  <id>${xml(id)}</id>`,
        `  <title>${xml(title)}</title>`,
        `  <updated>${xml(now)}</updated>`,
        '  <author><name>BookNest</name></author>',
        `  <link rel="self" href="${xml(makeUrl(selfPath))}" type="application/atom+xml;profile=opds-catalog;kind=${kind}"/>`,
        `  <link rel="start" href="${xml(makeUrl('/opds'))}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>`,
        searchLink,
        ...extraLinks,
        ...entries,
        '</feed>',
      ];
      return lines.join('\n');
    };
    const navEntry = (title, href, content, updated = now) => [
      '  <entry>',
      `    <id>urn:booknest:nav:${xml(href)}</id>`,
      `    <title>${xml(title)}</title>`,
      `    <updated>${xml(updated)}</updated>`,
      `    <content type="text">${xml(content || '')}</content>`,
      `    <link rel="subsection" href="${xml(makeUrl(href))}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`,
      '  </entry>',
    ].join('\n');
    const bookEntry = item => {
      const mime = MIME[item.format] || 'application/octet-stream';
      const links = [];
      if (item.availability === 'available') {
        links.push(`    <link rel="http://opds-spec.org/acquisition/open-access" href="${xml(makeUrl(`/api/library/files/${encodeURIComponent(item.id)}`))}" type="${xml(mime)}"/>`);
      }
      if (item.cover) {
        const coverUrl = `${base}${item.cover}`;
        links.push(`    <link rel="http://opds-spec.org/image" href="${xml(coverUrl)}" type="image/jpeg"/>`);
        links.push(`    <link rel="http://opds-spec.org/image/thumbnail" href="${xml(coverUrl)}" type="image/jpeg"/>`);
      }
      return [
        '  <entry>',
        `    <id>urn:booknest:book:${xml(item.id)}</id>`,
        `    <title>${xml(item.title)}</title>`,
        ...(item.author ? [`    <author><name>${xml(item.author)}</name></author>`] : []),
        `    <updated>${xml(isoOrNow(item.addedAt || item.downloadedAt))}</updated>`,
        `    <dc:language>${xml(item.language || 'zh')}</dc:language>`,
        `    <category term="${xml(item.format || '')}" label="${xml(item.format || '')}"/>`,
        ...(item.series ? [`    <category term="${xml(item.series)}" label="${xml(item.series)}"/>`] : []),
        ...links,
        '  </entry>',
      ].join('\n');
    };

    const pathname = url.pathname;
    if (pathname === '/opds' || pathname === '/opds/') {
      const entries = [
        navEntry('全部书籍', '/opds/all', '浏览书库中的全部书籍'),
        navEntry('最近添加', '/opds/all?sort=addedAt&direction=desc', '按添加时间从新到旧'),
        navEntry('按作者', '/opds/authors', '按作者浏览书库'),
        navEntry('按系列', '/opds/series', '按系列浏览书库'),
      ];
      return send(200, atomType('navigation'), feed({
        id: `urn:booknest:${appId}:root`, title: `BookNest 书库${version ? ` · ${version}` : ''}`, selfPath: '/opds', kind: 'navigation', entries,
      }));
    }

    if (pathname === '/opds/all' || pathname === '/opds/search') {
      const page = Math.max(1, Math.trunc(Number(url.searchParams.get('page'))) || 1);
      const filters = { page };
      const query = (url.searchParams.get('q') || '').trim().slice(0, 200);
      const author = (url.searchParams.get('author') || '').trim().slice(0, 200);
      const series = (url.searchParams.get('series') || '').trim().slice(0, 200);
      const format = (url.searchParams.get('format') || '').trim().slice(0, 20);
      const sort = SORTS.has(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'addedAt';
      const direction = url.searchParams.get('direction') === 'asc' ? 'asc' : 'desc';
      if (query) filters.query = query;
      if (author) filters.author = author;
      if (series) filters.series = series;
      if (format) filters.format = format;
      filters.sort = sort;
      filters.direction = direction;
      const listed = await library.list(filters, new Map(), false, () => null);
      const keep = { q: query, author, series, format, sort, direction };
      const extraLinks = [];
      if (listed.page < listed.pages) {
        extraLinks.push(`  <link rel="next" href="${xml(makeUrl('/opds/all', { ...keep, page: listed.page + 1 }))}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`);
      }
      if (listed.page > 1) {
        extraLinks.push(`  <link rel="previous" href="${xml(makeUrl('/opds/all', { ...keep, page: listed.page - 1 }))}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`);
      }
      const title = query ? `搜索：${query}` : author ? `作者：${author}` : series ? `系列：${series}` : '全部书籍';
      return send(200, atomType('acquisition'), feed({
        id: `urn:booknest:${appId}:all:${listed.page}:${query}:${author}:${series}`,
        title: `${title}（第 ${listed.page} / ${listed.pages} 页 · 共 ${listed.total} 本）`,
        selfPath: `/opds/all?page=${listed.page}`, kind: 'acquisition', entries: listed.items.map(bookEntry), extraLinks,
      }));
    }

    if (pathname === '/opds/authors' || pathname === '/opds/series') {
      const listed = await library.list({ page: 1 }, new Map(), false, () => null);
      const names = (pathname === '/opds/authors' ? listed.authors : listed.series) || [];
      const entries = names.slice(0, MAX_FACETS).map(name => navEntry(
        name, pathname === '/opds/authors' ? `/opds/all?author=${encodeURIComponent(name)}` : `/opds/all?series=${encodeURIComponent(name)}`,
        pathname === '/opds/authors' ? `作者 ${name} 的作品` : `系列 ${name}`,
      ));
      return send(200, atomType('navigation'), feed({
        id: `urn:booknest:${appId}:${pathname === '/opds/authors' ? 'authors' : 'series'}`,
        title: pathname === '/opds/authors' ? '按作者浏览' : '按系列浏览',
        selfPath: pathname, kind: 'navigation', entries,
      }));
    }

    return send(404, 'text/plain; charset=utf-8', '未找到该 OPDS 页面');
  }

  return { snapshot, save, handle };
}
